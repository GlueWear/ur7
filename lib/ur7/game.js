// OU7 -- the game: the Embassy map, movement, match rules, netcode and renderer.
//
// One browser runs the match (the "server": whoever pressed Start). It steps the
// rules 30 times a second and sends every player a snapshot each step. Players
// send their inputs; their own movement is predicted locally and corrected by the
// snapshots, other players are drawn a few steps in the past and interpolated.
// Shots are checked on the server against where the shooter saw their targets
// (lag compensation). The page (index.html) carries the messages over WebRTC.
//
// Everything here is original: map, models, textures (drawn in code) and sounds
// (synthesized). Only three.js (MIT) is used from outside.

import * as THREE from './three.js?v=170';

export const PROTO = 1;
export const HZ = 30, DT = 1 / HZ;
const EYE = 1.6, TALL = 1.8, RAD = 0.3, STEP = 0.55, GRAV = 22, WALK = 5.0, AIMWALK = 2.4;
const INTERP = 3;                  // clients draw others this many steps back
const REWIND = 18;                 // the server rewinds at most this many steps for hits
const RESPAWN_S = 3, PROTECT_S = 1.5;

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
function lerpAngle(a, b, t) { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return a + d * t }
function mulberry(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const dirOf = (yaw, pitch) => [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
const r2 = v => Math.round(v * 100), r3 = v => Math.round(v * 1000) / 1000;

// ---------- weapons ----------
// clip: rounds in the weapon, ammo: rounds carried. Mines have no clip.
export const W = [
  { key: 'pistol', name: 'SILENCED PISTOL', short: 'PISTOL', dmg: 28, rof: 0.32, mag: 8, max: Infinity, pick: 0, spread: 0.7, reload: 1.2, snd: 'pistol', zoom: 1.6 },
  { key: 'smg', name: 'SMG', short: 'SMG', dmg: 14, rof: 0.085, mag: 30, max: 150, pick: 60, spread: 2.4, auto: true, reload: 1.6, snd: 'smg', zoom: 1.6 },
  { key: 'shotgun', name: 'SHOTGUN', short: 'SHOTGUN', dmg: 12, pellets: 8, rof: 0.85, mag: 6, max: 30, pick: 12, spread: 5.5, reload: 2.0, snd: 'shotgun', zoom: 1.4 },
  { key: 'rifle', name: 'SCOPED RIFLE', short: 'RIFLE', dmg: 70, rof: 1.05, mag: 5, max: 20, pick: 10, spread: 0.12, reload: 2.2, snd: 'rifle', zoom: 4 },
  { key: 'launcher', name: 'GRENADE LAUNCHER', short: 'LAUNCHER', proj: 0, rof: 1.0, mag: 4, max: 12, pick: 4, reload: 2.4, snd: 'launch', zoom: 1.3 },
  { key: 'mines', name: 'PROXIMITY MINES', short: 'MINES', proj: 1, rof: 0.8, mag: 0, max: 8, pick: 4, snd: 'throw', zoom: 1.2 },
];
const PART = { head: 2, body: 1, legs: 0.75 };

// ---------- the map: the Embassy ----------
// Axis-aligned boxes. y is up; ground floor 0, upper floor 4, basement -4, roof 8.3.
// The building is 36 x 36 m around an open courtyard. Every box is solid unless
// marked deco. A material is a name, or an object naming one per face.
export function buildMap() {
  const boxes = [];
  const B = (x0, y0, z0, x1, y1, z1, m, o) => {
    boxes.push({ min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)], m, solid: !(o && o.deco) });
  };
  const sub = (ys, a, b) => { const out = []; for (const [p, q] of ys) { if (b <= p || a >= q) { out.push([p, q]); continue } if (a > p) out.push([p, a]); if (b < q) out.push([b, q]) } return out };
  // a wall from s0 to s1 with openings [from, to, bottom, top]
  const cut = (s0, s1, open, y0, y1, emit) => {
    const ops = open.filter(o => o[1] > s0 && o[0] < s1), cs = [s0, s1];
    for (const o of ops) cs.push(clamp(o[0], s0, s1), clamp(o[1], s0, s1));
    const xs = [...new Set(cs)].sort((a, b) => a - b);
    for (let i = 0; i < xs.length - 1; i++) {
      const a = xs[i], b = xs[i + 1]; if (b - a < 1e-4) continue;
      const mid = (a + b) / 2; let ys = [[y0, y1]];
      for (const o of ops) if (mid > o[0] && mid < o[1]) ys = sub(ys, o[2], o[3]);
      for (const [p, q] of ys) if (q - p > 1e-4) emit(a, b, p, q);
    }
  };
  // walls along x (at z) and along z (at x); neg/pos are the faces toward -z/+z (or -x/+x)
  const wallX = (z, x0, x1, y0, y1, neg, pos, open = [], th = 0.4, edge = 'trim') => cut(x0, x1, open, y0, y1, (a, b, p, q) => B(a, p, z - th / 2, b, q, z + th / 2, { nz: neg, pz: pos, d: edge }));
  const wallZ = (x, z0, z1, y0, y1, neg, pos, open = [], th = 0.4, edge = 'trim') => cut(z0, z1, open, y0, y1, (a, b, p, q) => B(x - th / 2, p, a, x + th / 2, q, b, { nx: neg, px: pos, d: edge }));
  // a floor slab with rectangular holes [x0, z0, x1, z1]
  const slab = (x0, z0, x1, z1, y0, y1, top, bottom, holes = []) => {
    const xs = new Set([x0, x1]), zs = new Set([z0, z1]);
    for (const h of holes) { xs.add(clamp(h[0], x0, x1)); xs.add(clamp(h[2], x0, x1)); zs.add(clamp(h[1], z0, z1)); zs.add(clamp(h[3], z0, z1)) }
    const X = [...xs].sort((a, b) => a - b), Z = [...zs].sort((a, b) => a - b);
    for (let j = 0; j < Z.length - 1; j++) {
      let run = null;
      const emit = r => B(r[0], y0, Z[j], r[1], y1, Z[j + 1], { top, bottom, d: 'trim' });
      for (let i = 0; i < X.length - 1; i++) {
        const cx = (X[i] + X[i + 1]) / 2, cz = (Z[j] + Z[j + 1]) / 2;
        if (holes.some(h => cx > h[0] && cx < h[2] && cz > h[1] && cz < h[3])) { if (run) { emit(run); run = null } continue }
        if (run) run[1] = X[i + 1]; else run = [X[i], X[i + 1]];
      }
      if (run) emit(run);
    }
  };
  // 16 steps over a footprint, climbing from ya to yb in direction dir
  const stairs = (x0, z0, x1, z1, dir, ya, yb, top, side) => {
    const n = 16, base = Math.min(ya, yb) - 0.3, m = { top, d: side };
    for (let i = 1; i <= n; i++) {
      const f0 = (i - 1) / n, f1 = i / n, y = ya + (yb - ya) * i / n;
      if (dir === '+x') B(x0 + (x1 - x0) * f0, base, z0, x0 + (x1 - x0) * f1, y, z1, m);
      else if (dir === '-x') B(x1 - (x1 - x0) * f1, base, z0, x1 - (x1 - x0) * f0, y, z1, m);
      else if (dir === '+z') B(x0, base, z0 + (z1 - z0) * f0, x1, y, z0 + (z1 - z0) * f1, m);
      else B(x0, base, z1 - (z1 - z0) * f1, x1, y, z1 - (z1 - z0) * f0, m);
    }
  };
  const rail = (x0, z0, x1, z1, y, m = 'brass', h = 1.0) => B(x0, y, z0, x1, y + h, z1, m);
  const desk = (x0, y, z0, x1, z1, h = 0.85) => B(x0, y, z0, x1, y + h, z1, { top: 'trim', d: 'wood' });
  const dG = (a, b) => [a, b, 0, 2.4], dU = (a, b) => [a, b, 4, 6.4], win = (a, b) => [a, b, 5, 6.6];

  // outer shell: the lower part shows the rooms inside, the top is plain stone
  wallZ(-18.3, -18.6, -8, -0.3, 8, 'stone', 'wallpaper', [], 0.6, 'stone');
  wallZ(-18.3, -8, 8, -0.3, 8, 'stone', 'plaster', [], 0.6, 'stone');
  wallZ(-18.3, 8, 18.6, -0.3, 8, 'stone', 'panel', [], 0.6, 'stone');
  wallZ(18.3, -18.6, -8, -0.3, 8, 'wallpaper', 'stone', [], 0.6, 'stone');
  wallZ(18.3, -8, 8, -0.3, 8, 'plaster', 'stone', [], 0.6, 'stone');
  wallZ(18.3, 8, 18.6, -0.3, 8, 'panel', 'stone', [], 0.6, 'stone');
  wallX(-18.3, -18, 18, -0.3, 8, 'stone', 'wallpaper', [], 0.6, 'stone');
  wallX(18.3, -18, 18, -0.3, 8, 'panel', 'stone', [], 0.6, 'stone');
  for (const x of [-18.3, 18.3]) wallZ(x, -18.6, 18.6, 8, 9.3, 'stone', 'stone', [], 0.6, 'stone');
  for (const z of [-18.3, 18.3]) wallX(z, -18, 18, 8, 9.3, 'stone', 'stone', [], 0.6, 'stone');

  // the ballroom's south wall (z = -8) and the lobby's north wall (z = 8)
  const nOpen = [dG(-17.4, -15.6), dG(-6, -4.4), dG(-1.5, 1.5), dG(4.4, 6), dG(15.6, 17.4), dU(-17.4, -15.6), dU(15.6, 17.4)];
  wallX(-8, -18, -8, 0, 8, 'wallpaper', 'plaster', nOpen);
  wallX(-8, -8, 8, 0, 8.3, 'wallpaper', 'stone', nOpen);
  wallX(-8, 8, 18, 0, 8, 'wallpaper', 'plaster', nOpen);
  const sOpen = [dG(-17.4, -15.6), dG(-6, -4.4), dG(-1.5, 1.5), dG(4.4, 6), dG(15.6, 17.4), dU(-17.4, -15.6), dU(15.6, 17.4), win(-6, -3), win(3, 6)];
  wallX(8, -18, -8, 0, 8, 'plaster', 'panel', sOpen);
  wallX(8, -8, 8, 0, 8, 'stone', 'panel', sOpen);
  wallX(8, 8, 18, 0, 8, 'plaster', 'panel', sOpen);
  wallX(8, -18, 18, 8, 9.3, 'stone', 'stone');                 // roof parapet over the courtyard
  // the courtyard's west and east walls, with balcony doors upstairs
  wallZ(-8, -7.8, 7.8, 0, 8.3, 'plaster', 'stone', [dG(-1.9, -0.4), dG(3.5, 5), dU(-5, -3.6), dU(3.6, 5)]);
  wallZ(8, -7.8, 7.8, 0, 8.3, 'stone', 'plaster', [dG(-5, -3.5), dG(0.4, 1.9), dU(-5, -3.6), dU(3.6, 5)]);
  // corridor walls in the wings, and the walls between their rooms
  const cOpen = [dG(-4.5, -3), dG(3, 4.5), dU(-4.5, -3), dU(3, 4.5)];
  wallZ(-14.4, -7.8, 7.8, 0, 8, 'plaster2', 'plaster', cOpen);
  wallZ(14.4, -7.8, 7.8, 0, 8, 'plaster', 'plaster2', cOpen);
  wallX(0, -14.2, -8.2, 0, 8, 'plaster', 'plaster');
  wallX(0, 8.2, 14.2, 0, 8, 'plaster', 'plaster');
  // basement walls under the courtyard
  wallX(-8, -8.2, 8.2, -4.3, -0.3, 'concrete', 'concrete');
  wallX(8, -8.2, 8.2, -4.3, -0.3, 'concrete', 'concrete');
  wallZ(-8, -7.8, 7.8, -4.3, -0.3, 'concrete', 'concrete');
  wallZ(8, -7.8, 7.8, -4.3, -0.3, 'concrete', 'concrete');

  // floors
  slab(-18, -18, 18, -8, -0.3, 0, 'marble', 'concrete');                       // ballroom
  slab(-18, -8, -14.4, 8, -0.3, 0, 'carpetblue', 'concrete');                  // west corridor
  slab(-14.4, -8, -8, 8, -0.3, 0, 'parquet', 'concrete');                      // registry, archive
  slab(8, -8, 14.4, 0, -0.3, 0, 'lino', 'concrete');                           // security
  slab(8, 0, 14.4, 8, -0.3, 0, 'tile', 'concrete');                            // kitchen
  slab(14.4, -8, 18, 8, -0.3, 0, 'carpetblue', 'concrete');                    // east corridor
  slab(-8, -8, 8, 8, -0.3, 0, 'flag', 'concrete', [[-8, -6.12, -6, -1], [6, 1, 8, 6.12]]);   // courtyard
  slab(-18, 8, 18, 18, -0.3, 0, 'marble', 'concrete');                         // lobby
  slab(-8, -8, 8, 8, -4.3, -4, 'concrete', 'concrete');                        // basement
  slab(-18, -8, -14.4, 8, 3.7, 4, 'carpetblue', 'ceiling', [[-18, -2.6, -16.4, 1.12]]);
  slab(-14.4, -8, -8, 8, 3.7, 4, 'parquet', 'ceiling');
  slab(8, -8, 14.4, 8, 3.7, 4, 'carpet', 'ceiling');
  slab(14.4, -8, 18, 8, 3.7, 4, 'carpetblue', 'ceiling', [[16.4, -1.12, 18, 2.6]]);
  slab(-18, 8, 18, 18, 3.7, 4, 'carpet', 'ceiling', [[-1.5, 11.8, 1.5, 15.62]]);   // library
  slab(-18, -18, 18, -15.12, 3.7, 4, 'carpet', 'ceiling');                     // ballroom gallery
  slab(-18, -15.12, -15.1, -8, 3.7, 4, 'carpet', 'ceiling');
  slab(15.1, -15.12, 18, -8, 3.7, 4, 'carpet', 'ceiling');
  slab(-7.8, -7.8, -6.2, 7.8, 3.7, 4, 'flag', 'stone');                        // balconies
  slab(6.2, -7.8, 7.8, 7.8, 3.7, 4, 'flag', 'stone');
  slab(-18, -18, 18, -8, 8, 8.3, 'roof', 'coffer');                            // roofs and ceilings
  slab(-18, -8, -8, 8, 8, 8.3, 'roof', 'ceiling');
  slab(8, -8, 18, 8, 8, 8.3, 'roof', 'ceiling');
  slab(-18, 8, 18, 18, 8, 8.3, 'roof', 'ceiling', [[5, 16.2, 10.12, 18]]);

  // stairs
  stairs(-1.5, -15.12, 1.5, -10, '-z', 0, 4, 'carpet', 'marble');             // ballroom to gallery
  stairs(-1.5, 10.5, 1.5, 15.62, '+z', 0, 4, 'carpet', 'marble');             // lobby to library
  stairs(-18, -4, -16.4, 1.12, '+z', 0, 4, 'carpetblue', 'plaster2');          // west corridor
  stairs(16.4, -1.12, 18, 4, '-z', 0, 4, 'carpetblue', 'plaster2');            // east corridor
  stairs(-7.8, -6.12, -6, -1, '-z', 0, -4, 'stone', 'stone');                  // courtyard to basement
  stairs(6, 1, 7.8, 6.12, '+z', 0, -4, 'stone', 'stone');
  stairs(5, 16.2, 10.12, 18, '+x', 4, 8.3, 'carpet', 'panel');                 // library to roof
  B(4.75, 8.3, 15.95, 10.12, 10.8, 16.2, 'stone');                            // stair hut on the roof
  B(4.75, 8.3, 16.2, 5, 10.8, 18, 'stone');
  B(4.75, 10.8, 15.95, 10.12, 11, 18, 'roof');

  // railings round every drop
  rail(-15.1, -15.24, -1.5, -15.12, 4); rail(1.5, -15.24, 15.1, -15.12, 4);
  rail(-15.22, -15.24, -15.1, -8.2, 4); rail(15.1, -15.24, 15.22, -8.2, 4);
  rail(-16.4, -2.72, -16.28, 1.12, 4); rail(-18, -2.72, -16.28, -2.6, 4);
  rail(16.28, -1.12, 16.4, 2.72, 4); rail(16.28, 2.6, 18, 2.72, 4);
  rail(-1.62, 11.68, -1.5, 15.62, 4); rail(1.5, 11.68, 1.62, 15.62, 4); rail(-1.62, 11.68, 1.62, 11.8, 4);
  rail(-6, -6.24, -5.88, -1, 0, 'iron'); rail(-7.8, -6.24, -5.88, -6.12, 0, 'iron');
  rail(5.88, 1, 6, 6.24, 0, 'iron'); rail(5.88, 6.12, 7.8, 6.24, 0, 'iron');
  rail(-6.38, -7.8, -6.2, 7.8, 4, 'stone'); rail(6.2, -7.8, 6.38, 7.8, 4, 'stone');
  for (const z of [1.8, 4.6, 7.3]) B(-6.5, 0, z - 0.15, -6.2, 3.7, z + 0.15, 'column');
  for (const z of [-1.8, -4.6, -7.3]) B(6.2, 0, z - 0.15, 6.5, 3.7, z + 0.15, 'column');

  // ballroom
  for (const x of [-11, -6, 6, 11]) B(x - 0.4, 0, -12.4, x + 0.4, 8, -11.6, 'column');
  B(-10, 0, -10.2, -7, 0.85, -9.4, 'cloth'); B(7, 0, -10.2, 10, 0.85, -9.4, 'cloth');
  B(11.5, 0, -17.4, 14.5, 1.15, -16.4, { top: 'trim', d: 'wood' });          // bar
  B(-14.5, 0, -17.8, -11, 0.5, -15.5, 'wood');                                // band stage
  B(-0.8, 6, -13.3, 0.8, 6.5, -11.7, 'gold', { deco: 1 });                    // chandelier
  B(-0.5, 5.7, -13, 0.5, 6, -12, 'lamp', { deco: 1 });
  B(-0.05, 6.5, -12.55, 0.05, 8, -12.45, 'iron', { deco: 1 });
  // courtyard: fountain, statue, hedges
  B(-2, 0, -2, 2, 0.7, -1.7, 'stone'); B(-2, 0, 1.7, 2, 0.7, 2, 'stone');
  B(-2, 0, -1.7, -1.7, 0.7, 1.7, 'stone'); B(1.7, 0, -1.7, 2, 0.7, 1.7, 'stone');
  B(-1.7, 0, -1.7, 1.7, 0.35, 1.7, 'water');
  B(-0.45, 0, -0.45, 0.45, 1.5, 0.45, 'stone'); B(-0.3, 1.5, -0.3, 0.3, 2.3, 0.3, 'bronze'); B(-0.15, 2.3, -0.5, 0.15, 2.6, 0.5, 'bronze');
  for (const [x0, x1] of [[-5, -2.6], [2.6, 5]]) for (const [z0, z1] of [[-5.4, -4.6], [4.6, 5.4]]) B(x0, 0, z0, x1, 1.15, z1, 'hedge');
  // lobby
  desk(-9, 0, 14.6, -5, 15.4, 1.1);                                           // reception
  B(5, 0, 11, 8, 0.75, 11.8, 'sofa'); B(5, 0, 14.2, 8, 0.75, 15, 'sofa');
  for (const x of [-12, 12]) for (const z of [11.5, 15]) B(x - 0.4, 0, z - 0.4, x + 0.4, 3.7, z + 0.4, 'column');
  B(-17.6, 0, 16.8, -16.8, 1.2, 17.6, 'hedge'); B(16.8, 0, 16.8, 17.6, 1.2, 17.6, 'hedge');
  // library
  for (const x of [-13, -9.5, -6, 6, 9.5, 13]) B(x - 0.3, 4, 10, x + 0.3, 6.4, 14.6, 'shelf');
  desk(-4.8, 4, 16, -3, 17); desk(2.4, 4, 9.4, 4.2, 10.4);
  // registry and archive (west, ground)
  desk(-13.4, 0, -6.6, -11.6, -5.8); desk(-11, 0, -6.6, -9.2, -5.8);
  B(-13.6, 0, -0.8, -11.6, 1.4, -0.2, 'steel');
  B(-13.4, 0, 0.6, -12.8, 2.4, 2.6, 'shelf'); B(-13.4, 0, 5, -12.8, 2.4, 7.4, 'shelf');
  B(-11.2, 0, 0.6, -10.6, 2.4, 2.6, 'shelf'); B(-11.2, 0, 5, -10.6, 2.4, 7.4, 'shelf');
  // security and kitchen (east, ground)
  B(9, 0, -7.6, 12, 1, -6.8, 'steel'); B(13.6, 0, -6.6, 14.2, 2, -5.2, 'steel');
  B(9, 0, 6.8, 13.4, 0.95, 7.6, 'tile'); B(10, 0, 4.4, 12.4, 0.95, 5.4, 'tile');
  // offices upstairs
  desk(-12.5, 4, -5.5, -10.5, -4.7); B(-14.1, 4, -7.6, -13.5, 5.8, -6, 'steel');
  desk(-12.5, 4, 4.7, -10.5, 5.5); B(-13.9, 4, 1, -13.2, 4.75, 3, 'sofa');
  desk(10, 4, -4.6, 13, -3.6, 0.9); B(13.6, 4, -7.6, 14.1, 6.2, -5, 'shelf');
  desk(9.5, 4, 3, 13, 5);
  // basement: pillars, the cage, crates
  for (const x of [-4, 4]) for (const z of [-4, 4]) B(x - 0.35, -4, z - 0.35, x + 0.35, -0.3, z + 0.35, 'concrete');
  const cg = [[-0.8, 0.8, -4, -1.9]];
  wallZ(-2.4, -2.4, 2.4, -4, -1.5, 'cage', 'cage', cg, 0.15, 'steel');
  wallZ(2.4, -2.4, 2.4, -4, -1.5, 'cage', 'cage', cg, 0.15, 'steel');
  wallX(-2.4, -2.475, 2.475, -4, -1.5, 'cage', 'cage', [], 0.15, 'steel');
  wallX(2.4, -2.475, 2.475, -4, -1.5, 'cage', 'cage', [], 0.15, 'steel');
  B(-1.2, -4, -1.5, -0.3, -3.6, -0.8, 'gold'); B(0.3, -4, 0.8, 1.3, -3.7, 1.4, 'gold');
  for (const [x, z, two] of [[-6.2, 5.8, 1], [5, -6.2, 0], [0, 6.4, 0], [1, -6.8, 1], [4.2, 2.2, 0]]) {
    B(x - 0.6, -4, z - 0.6, x + 0.6, -2.8, z + 0.6, 'crate');
    if (two) B(x - 0.5, -2.8, z - 0.5, x + 0.5, -1.8, z + 0.5, 'crate');
  }
  for (const [x, z] of [[-4, 0], [4, 0], [0, -5], [0, 5]]) { B(x - 0.02, -1.0, z - 0.02, x + 0.02, -0.3, z + 0.02, 'iron', { deco: 1 }); B(x - 0.12, -1.25, z - 0.12, x + 0.12, -1.0, z + 0.12, 'lamp', { deco: 1 }) }
  // roof
  B(-11, 8.3, 11.2, -9, 9.6, 12.8, 'steel'); B(-4, 8.3, 14.4, -2, 9.5, 15.6, 'steel');
  B(13, 8.3, 10, 16, 10.8, 13, 'steel');
  // wall lamps (deco)
  for (const x of [-15, -9, 9, 15]) B(x - 0.2, 5.6, -17.98, x + 0.2, 6.1, -17.8, 'lamp', { deco: 1 });
  for (const z of [-5, 5]) { B(-17.98, 2.2, z - 0.2, -17.8, 2.6, z + 0.2, 'lamp', { deco: 1 }); B(17.8, 2.2, z - 0.2, 17.98, 2.6, z + 0.2, 'lamp', { deco: 1 }) }
  for (const x of [-10, 10]) B(x - 0.2, 2.5, 17.8, x + 0.2, 2.9, 17.98, 'lamp', { deco: 1 });

  const spawns = [[-13, 0, -10], [13, 0, -10], [-8, 0, -16.5], [-10, 4, -16.6], [10, 4, -16.6], [-11, 0, -7.2], [-11, 4, 6.5], [-15.5, 0, 6],
    [11.5, 0, 2], [11, 4, -6.5], [-13, 0, 13.5], [13, 0, 16.6], [-11, 4, 16.8], [11, 4, 9.4], [-5, -4, 0], [4.5, -4, 6.8], [-14, 8.3, 12],
    [0, 0, 6.6], [0, 0, -6.6], [15.5, 4, -5]];
  const pickups = [['smg', -11.9, 0, 3.8], ['smg', 11, 0, -3.5], ['smg', -7.75, 4, 12.3], ['shotgun', 0, 0, -9.1], ['shotgun', -3, -4, -7],
    ['rifle', 16.5, 8.3, 16.8], ['rifle', 16.5, 4, -12], ['launcher', 0, -4, -0.2], ['mines', 10, 0, 16.5], ['mines', -15.5, 4, -6],
    ['armor', 0, 0, 6], ['armor', -9.4, 4, -7.2]];
  return indexMap({ boxes, spawns, pickups });
}

// A grid over the floor plan so collision only looks at nearby boxes.
const CELL = 2, GMIN = -20, GN = 20;
function indexMap(M) {
  M.solid = M.boxes.filter(b => b.solid);
  M.grid = Array.from({ length: GN * GN }, () => []);
  M.solid.forEach((b, i) => {
    b.i = i;
    const x0 = clamp(Math.floor((b.min[0] - GMIN) / CELL), 0, GN - 1), x1 = clamp(Math.floor((b.max[0] - GMIN) / CELL), 0, GN - 1);
    const z0 = clamp(Math.floor((b.min[2] - GMIN) / CELL), 0, GN - 1), z1 = clamp(Math.floor((b.max[2] - GMIN) / CELL), 0, GN - 1);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) M.grid[x * GN + z].push(b);
  });
  M.stamp = new Uint32Array(M.solid.length); M.mark = 0;
  return M;
}
function near(M, x0, z0, x1, z1) {
  const out = [], mk = ++M.mark;
  const a0 = clamp(Math.floor((x0 - GMIN) / CELL), 0, GN - 1), a1 = clamp(Math.floor((x1 - GMIN) / CELL), 0, GN - 1);
  const c0 = clamp(Math.floor((z0 - GMIN) / CELL), 0, GN - 1), c1 = clamp(Math.floor((z1 - GMIN) / CELL), 0, GN - 1);
  for (let x = a0; x <= a1; x++) for (let z = c0; z <= c1; z++) for (const b of M.grid[x * GN + z]) if (M.stamp[b.i] !== mk) { M.stamp[b.i] = mk; out.push(b) }
  return out;
}

// ---------- movement ----------
// A player is an upright box RAD wide each side and TALL high, standing at (x, y, z).
function blocked(M, x, y, z) {
  for (const b of near(M, x - RAD, z - RAD, x + RAD, z + RAD))
    if (b.max[0] > x - RAD && b.min[0] < x + RAD && b.max[1] > y + 1e-3 && b.min[1] < y + TALL && b.max[2] > z - RAD && b.min[2] < z + RAD) return true;
  return false;
}
function blockers(M, x, y, z) {
  const out = [];
  for (const b of near(M, x - RAD, z - RAD, x + RAD, z + RAD))
    if (b.max[0] > x - RAD && b.min[0] < x + RAD && b.max[1] > y + 1e-3 && b.min[1] < y + TALL && b.max[2] > z - RAD && b.min[2] < z + RAD) out.push(b);
  return out;
}
// highest floor under the footprint between y - below and y
function floorUnder(M, x, y, z, below) {
  let best = null;
  for (const b of near(M, x - RAD, z - RAD, x + RAD, z + RAD))
    if (b.max[0] > x - RAD && b.min[0] < x + RAD && b.max[2] > z - RAD && b.min[2] < z + RAD && b.max[1] <= y + 1e-3 && b.max[1] >= y - below)
      if (best === null || b.max[1] > best) best = b.max[1];
  return best;
}
function slide(M, p, ax, d) {
  if (!d) return;
  const nx = ax === 0 ? p.x + d : p.x, nz = ax === 2 ? p.z + d : p.z;
  const hits = blockers(M, nx, p.y, nz);
  if (!hits.length) { p.x = nx; p.z = nz; return }
  if (p.g) {                                    // step up onto anything low enough
    let top = -Infinity; for (const b of hits) top = Math.max(top, b.max[1]);
    if (top - p.y <= STEP && !blocked(M, nx, top, nz)) { p.y = top; p.x = nx; p.z = nz; return }
  }
  const o = ax === 0 ? p.x : p.z; let v = o + d;
  for (const b of hits) v = d > 0 ? Math.min(v, b.min[ax] - RAD - 1e-4) : Math.max(v, b.max[ax] + RAD + 1e-4);
  v = d > 0 ? Math.max(o, v) : Math.min(o, v);
  if (ax === 0) p.x = v; else p.z = v;
}
export function moveStep(M, p, inp, dt) {
  const sp = (inp.b & 2) ? AIMWALK : WALK;
  let mx = inp.mx, mz = inp.mz; const l = Math.hypot(mx, mz); if (l > 1) { mx /= l; mz /= l }
  const s = Math.sin(inp.yaw), c = Math.cos(inp.yaw);
  const dx = (-s * mz + c * mx) * sp * dt, dz = (-c * mz - s * mx) * sp * dt;
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / 0.1));
  for (let i = 0; i < n; i++) { slide(M, p, 0, dx / n); slide(M, p, 2, dz / n) }
  const floor = p.g ? floorUnder(M, p.x, p.y, p.z, STEP) : null;
  if (floor !== null) { p.y = floor; p.vy = 0; p.g = true; return }   // on the ground, or down a step
  p.vy = Math.max(p.vy - GRAV * dt, -40);
  const ny = p.y + p.vy * dt, land = floorUnder(M, p.x, p.y, p.z, p.y - ny);
  if (land !== null && land >= ny) { p.y = land; p.vy = 0; p.g = true } else { p.y = ny; p.g = false }
}

// ---------- rays ----------
// returns {t, n}: distance and the face hit as a signed axis (1 = +x ... -3 = -z)
function rayBox(o, d, mn, mx, max) {
  let t0 = 0, t1 = max, n = 0;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-9) { if (o[a] < mn[a] || o[a] > mx[a]) return null; continue }
    const inv = 1 / d[a]; let ta = (mn[a] - o[a]) * inv, tb = (mx[a] - o[a]) * inv, na = -(a + 1);
    if (ta > tb) { const t = ta; ta = tb; tb = t; na = a + 1 }
    if (ta > t0) { t0 = ta; n = na }
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }
  return n ? { t: t0, n } : null;
}
export function rayWorld(M, o, d, max) {
  let best = max, n = 0;
  for (const b of M.solid) { const h = rayBox(o, d, b.min, b.max, best); if (h && h.t < best) { best = h.t; n = h.n } }
  return { t: best, n };
}
function hitParts(x, y, z) {
  return [['head', [x - 0.17, y + 1.5, z - 0.17], [x + 0.17, y + 1.84, z + 0.17]],
    ['body', [x - 0.3, y + 0.85, z - 0.3], [x + 0.3, y + 1.5, z + 0.3]],
    ['legs', [x - 0.25, y, z - 0.25], [x + 0.25, y + 0.85, z + 0.25]]];
}
function rayPlayer(o, d, x, y, z, max) {
  let best = null;
  for (const [part, mn, mx] of hitParts(x, y, z)) { const h = rayBox(o, d, mn, mx, max); if (h && (!best || h.t < best.t)) best = { t: h.t, part } }
  return best;
}
function spread(yaw, pitch, deg, rnd) {
  const r = deg * Math.PI / 180 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  return dirOf(yaw + Math.cos(a) * r, clamp(pitch + Math.sin(a) * r, -1.55, 1.55));
}

// ---------- the match (runs in the server's browser) ----------
export class Sim {
  constructor(M, opts) {
    this.M = M; this.tick = 0; this.opts = Object.assign({ goal: 15, time: 10, oneShot: false, weapons: 'all' }, opts || {});
    this.players = new Map(); this.nextId = 0; this.objs = []; this.nextObj = 1; this.fx = []; this.events = []; this.hist = []; this.over = null;
    this.rnd = Math.random;
    this.pickups = M.pickups.map(([w, x, y, z], i) => ({ i, w, x, y, z, up: this.opts.weapons === 'all' || w === 'armor', back: 0 }));
  }
  get t() { return this.tick * DT }
  add(ship) {
    for (const P of this.players.values()) if (P.ship === ship) { P.conn = true; P.gone = 0; return P }
    const P = { id: this.nextId++, ship, conn: true, gone: 0, x: 0, y: 0, z: 0, vy: 0, g: true, yaw: 0, pitch: 0, alive: false, hp: 0, ar: 0, cur: 0,
      own: [1, 0, 0, 0, 0, 0], clip: [8, 0, 0, 0, 0, 0], ammo: [Infinity, 0, 0, 0, 0, 0], next: 0, rel: 0, sw: 0, prevFire: false,
      kills: 0, deaths: 0, respawn: this.t + 0.5, prot: 0, q: [], last: null, ack: 0, aim: false, fired: -99, hurt: -99, joined: this.tick };
    this.players.set(P.id, P);
    return P;
  }
  remove(id) { this.players.delete(id); this.objs = this.objs.filter(o => o.owner !== id) }
  byShip(ship) { for (const P of this.players.values()) if (P.ship === ship) return P; return null }
  input(P, list) {
    for (const i of list) if (i.seq > P.ack && !P.q.some(x => x.seq === i.seq)) P.q.push(i);
    P.q.sort((a, b) => a.seq - b.seq);
    if (P.q.length > 8) P.q.splice(0, P.q.length - 8);
  }
  spawn(P) {
    const others = [...this.players.values()].filter(o => o !== P && o.alive);
    const scored = this.M.spawns.map(s => ({ s, d: others.length ? Math.min(...others.map(o => Math.hypot(o.x - s[0], (o.y - s[1]) * 2, o.z - s[2]))) : this.rnd() * 10 }));
    scored.sort((a, b) => b.d - a.d);
    const s = scored[Math.floor(this.rnd() * Math.min(3, scored.length))].s;
    Object.assign(P, { x: s[0], y: s[1], z: s[2], vy: 0, g: true, yaw: Math.atan2(s[0], s[2]), pitch: 0, alive: true, hp: 100, ar: 0, cur: 0,
      own: [1, 0, 0, 0, 0, 0], clip: [8, 0, 0, 0, 0, 0], ammo: [Infinity, 0, 0, 0, 0, 0], next: 0, rel: 0, sw: 0, prot: this.t + PROTECT_S });
    P.q.length = 0; P.spawned = this.tick;
  }
  step() {
    this.tick++;
    if (this.over) return;
    const t = this.t;
    for (const P of this.players.values()) {
      if (!P.alive) { if (P.conn && t >= P.respawn) this.spawn(P); }
      const n = P.q.length > 2 ? 2 : 1;               // catch up when inputs pile up
      for (let k = 0; k < n; k++) {
        let inp = P.q.shift();
        if (inp) P.ack = inp.seq;
        else if (P.last) inp = Object.assign({}, P.last, { b: P.last.b & 3 }); else break;
        this.apply(P, inp, t);
        P.last = inp;
        if (!P.q.length) break;
      }
    }
    for (const o of this.objs.slice()) this.stepObj(o, t);
    this.objs = this.objs.filter(o => !o.dead);
    for (const k of this.pickups) {
      if (!k.up) { if (k.back && t >= k.back) k.up = true; continue }
      for (const P of this.players.values()) if (P.alive && Math.hypot(P.x - k.x, P.z - k.z) < 1.0 && Math.abs(P.y - k.y) < 1.2 && this.take(P, k, t)) break;
    }
    const pos = new Map(); for (const P of this.players.values()) pos.set(P.id, [P.x, P.y, P.z, P.alive]);
    this.hist.push({ k: this.tick, pos }); if (this.hist.length > REWIND + 2) this.hist.shift();
    const lead = Math.max(0, ...[...this.players.values()].map(P => P.kills));
    if (this.opts.goal > 0 && lead >= this.opts.goal) this.finish('goal');
    else if (this.opts.time > 0 && t >= this.opts.time * 60) this.finish('time');
  }
  apply(P, inp, t) {
    P.yaw = inp.yaw; P.pitch = clamp(inp.pitch, -1.45, 1.45); P.aim = !!(inp.b & 2);
    if (!P.alive) return;
    moveStep(this.M, P, inp, DT);
    if (P.y < -12) { this.die(P, null, -1, false); return }
    const w = inp.w | 0;
    if (w !== P.cur && w >= 0 && w < W.length && P.own[w] && this.hasAmmo(P, w)) { P.cur = w; P.sw = t + 0.35; P.rel = 0 }
    const wp = W[P.cur];
    if ((inp.b & 4) && !P.rel && wp.mag && P.clip[P.cur] < wp.mag && P.ammo[P.cur] > 0) P.rel = t + wp.reload;
    if (P.rel && t >= P.rel) { this.reload(P); P.rel = 0 }
    const fire = !!(inp.b & 1);
    if (fire && (wp.auto || !P.prevFire) && t >= P.next && t >= P.sw && !P.rel) {
      if (wp.mag ? P.clip[P.cur] > 0 : P.ammo[P.cur] > 0) {
        this.shoot(P, inp, t); P.next = t + wp.rof; P.prot = 0;
        if (wp.mag && !P.clip[P.cur] && P.ammo[P.cur] > 0) P.rel = t + wp.reload;
        if (!wp.mag && !P.ammo[P.cur]) this.bestWeapon(P, t);
      }
      else if (wp.mag && P.ammo[P.cur] > 0) P.rel = t + wp.reload;
      else { P.next = t + 0.3; this.bestWeapon(P, t) }
    }
    P.prevFire = fire;
  }
  hasAmmo(P, w) { return W[w].mag ? P.clip[w] + P.ammo[w] > 0 : P.ammo[w] > 0 }
  bestWeapon(P, t) {
    for (const w of [3, 1, 2, 4, 0]) if (P.own[w] && this.hasAmmo(P, w)) { if (w !== P.cur) { P.cur = w; P.sw = t + 0.35 } return }
  }
  reload(P) { const wp = W[P.cur], need = wp.mag - P.clip[P.cur], got = Math.min(need, P.ammo[P.cur]); P.clip[P.cur] += got; P.ammo[P.cur] -= got }
  take(P, k, t) {
    if (k.w === 'armor') { if (P.ar >= 100) return false; P.ar = 100; k.up = false; k.back = t + 30; this.fx.push(['p', P.id, k.i]); return true }
    const w = W.findIndex(x => x.key === k.w); if (w < 0) return false;
    const wp = W[w], fresh = !P.own[w];
    if (!fresh && P.ammo[w] >= wp.max) return false;
    P.own[w] = 1;
    if (fresh && wp.mag) P.clip[w] = wp.mag;
    P.ammo[w] = Math.min(wp.max, P.ammo[w] + wp.pick);
    if (fresh && wp.mag && w !== P.cur && !P.rel) { P.cur = w; P.sw = t + 0.35 }
    k.up = false; k.back = t + 20; this.fx.push(['p', P.id, k.i]);
    return true;
  }
  shoot(P, inp, t) {
    const wp = W[P.cur];
    if (wp.mag) P.clip[P.cur]--; else P.ammo[P.cur]--;
    let fy = Number.isFinite(inp.fy) ? inp.fy : P.yaw, fp = Number.isFinite(inp.fp) ? inp.fp : P.pitch;
    const dv = dirOf(P.yaw, P.pitch), df = dirOf(fy, fp);
    if (dv[0] * df[0] + dv[1] * df[1] + dv[2] * df[2] < 0.7) { fy = P.yaw; fp = P.pitch }
    const o = [P.x, P.y + EYE, P.z];
    P.fired = this.tick;
    if (wp.proj != null) {
      const d = dirOf(fy, fp + (wp.proj === 0 ? 0.05 : 0.12)), v = wp.proj === 0 ? 19 : 9;
      const s = [o[0] + d[0] * 0.5, o[1] + d[1] * 0.5 - 0.1, o[2] + d[2] * 0.5];
      if (rayWorld(this.M, o, d, 0.6).t < 0.6) { s[0] = o[0]; s[1] = o[1] - 0.1; s[2] = o[2] }
      const obj = { id: this.nextObj++, kind: wp.proj, owner: P.id, x: s[0], y: s[1], z: s[2], vx: d[0] * v, vy: d[1] * v, vz: d[2] * v, born: t, stuck: false, arm: 0 };
      if (wp.proj === 1) { const mine = this.objs.filter(x => x.kind === 1 && x.owner === P.id); if (mine.length >= 4) mine[0].dead = true }
      this.objs.push(obj);
      this.fx.push(['l', P.id, wp.proj]);
      return;
    }
    const view = clamp(inp.view | 0, this.tick - REWIND, this.tick), h = this.hist.find(x => x.k === view) || this.hist[this.hist.length - 1];
    for (let i = 0; i < (wp.pellets || 1); i++) {
      const d = spread(fy, fp, wp.spread * (P.aim ? 0.4 : 1), this.rnd);
      const wall = rayWorld(this.M, o, d, 150);
      let best = null;
      for (const V of this.players.values()) {
        if (V === P || !V.alive) continue;
        const at = h && h.pos.get(V.id); const [x, y, z, alive] = at || [V.x, V.y, V.z, true];
        if (!alive) continue;
        const hit = rayPlayer(o, d, x, y, z, wall.t);
        if (hit && (!best || hit.t < best.t)) best = { t: hit.t, part: hit.part, V };
      }
      for (const m of this.objs) {
        if (m.kind !== 1) continue;
        const hm = rayBox(o, d, [m.x - 0.18, m.y - 0.18, m.z - 0.18], [m.x + 0.18, m.y + 0.18, m.z + 0.18], best ? best.t : wall.t);
        if (hm) { best = { t: hm.t, mine: m } }
      }
      const end = best ? best.t : wall.t, e = [o[0] + d[0] * end, o[1] + d[1] * end, o[2] + d[2] * end];
      this.fx.push(['t', P.id, r2(o[0]), r2(o[1]), r2(o[2]), r2(e[0]), r2(e[1]), r2(e[2]), best ? (best.V ? 1 : 2) : (wall.t < 150 ? wall.n : 0), P.cur]);
      if (best && best.V) this.damage(P, best.V, wp.dmg * PART[best.part], P.cur, best.part === 'head');
      if (best && best.mine && !best.mine.dead) this.explode(best.mine, P.id);
    }
  }
  stepObj(o, t) {
    if (o.dead) return;
    if (o.kind === 1 && o.stuck) {
      if (t >= o.arm) {
        for (const P of this.players.values())
          if (P.alive && P.id !== o.owner && Math.hypot(P.x - o.x, P.y + 0.9 - o.y, P.z - o.z) < 1.9) { this.explode(o, o.owner); return }
      }
      return;
    }
    const sub = 4, h = DT / sub, r = 0.08;
    for (let i = 0; i < sub && !o.dead; i++) {
      o.vy -= (o.kind === 0 ? 14 : 18) * h;
      for (const ax of [0, 1, 2]) {
        const v = ax === 0 ? o.vx : ax === 1 ? o.vy : o.vz, np = [o.x, o.y, o.z]; np[ax] += v * h;
        const hit = this.M.solid.some(b => b.max[0] > np[0] - r && b.min[0] < np[0] + r && b.max[1] > np[1] - r && b.min[1] < np[1] + r && b.max[2] > np[2] - r && b.min[2] < np[2] + r);
        if (!hit) { o.x = np[0]; o.y = np[1]; o.z = np[2]; continue }
        if (o.kind === 1) { o.stuck = true; o.arm = t + 1.2; o.vx = o.vy = o.vz = 0; o.n = ax; this.fx.push(['m', o.id]); return }
        if (ax === 0) o.vx *= -0.45; else if (ax === 1) o.vy *= -0.4; else o.vz *= -0.45;
        if (ax === 1) { o.vx *= 0.7; o.vz *= 0.7 }
      }
      if (o.kind === 0) for (const P of this.players.values())
        if (P.alive && (P.id !== o.owner || t - o.born > 0.3) && Math.abs(P.x - o.x) < 0.4 && Math.abs(P.z - o.z) < 0.4 && o.y > P.y && o.y < P.y + TALL) { this.explode(o, o.owner); return }
    }
    if (o.kind === 0 && t - o.born >= 2.2) this.explode(o, o.owner);
    if (o.y < -20) o.dead = true;
  }
  explode(o, ownerId) {
    if (o.dead) return; o.dead = true;
    this.fx.push(['b', r2(o.x), r2(o.y), r2(o.z)]);
    const A = this.players.get(ownerId) || null;
    for (const P of this.players.values()) {
      if (!P.alive) continue;
      const c = [P.x, P.y + 1.0, P.z], dx = c[0] - o.x, dy = c[1] - o.y, dz = c[2] - o.z, d = Math.hypot(dx, dy, dz);
      if (d > 4.5) continue;
      const from = [o.x - dx / (d || 1) * 0.05, o.y + 0.05, o.z - dz / (d || 1) * 0.05];
      const dir = d > 0.01 ? [dx / d, dy / d, dz / d] : [0, 1, 0];
      if (d > 0.3 && rayWorld(this.M, from, dir, d).t < d - 0.35) continue;
      this.damage(A, P, Math.max(12, 125 * (1 - d / 4.5)), o.kind === 0 ? 4 : 5, false);
    }
    for (const m of this.objs) if (!m.dead && m.kind === 1 && m !== o && Math.hypot(m.x - o.x, m.y - o.y, m.z - o.z) < 2.2) m.arm = Math.min(m.arm || 0, this.t) , m.chain = true;
    for (const m of this.objs) if (m.chain && !m.dead) { m.chain = false; this.explode(m, m.owner) }
  }
  damage(A, V, dmg, w, head) {
    if (!V.alive || this.over) return;
    if (A && A !== V && V.prot > this.t) return;
    if (this.opts.oneShot && A && A !== V) dmg = 1000;
    let d = dmg; if (V.ar > 0) { const ab = Math.min(V.ar, d); V.ar -= ab; d -= ab }
    V.hp -= d; V.hurt = this.tick;
    this.fx.push(['h', V.id, A ? A.id : -1, head ? 1 : 0]);
    if (V.hp <= 0) this.die(V, A, w, head);
  }
  die(V, A, w, head) {
    V.alive = false; V.hp = 0; V.respawn = this.t + RESPAWN_S; V.deaths++; V.rel = 0;
    if (A && A !== V) A.kills++; else V.kills--;
    this.events.push(['kill', A ? A.id : -1, V.id, w, head ? 1 : 0]);
  }
  finish(why) {
    if (this.over) return;
    this.over = { why, at: this.tick, standings: this.standings() };
    this.events.push(['over', why, this.over.standings]);
  }
  standings() { return [...this.players.values()].map(P => [P.id, P.ship, P.kills, P.deaths]).sort((a, b) => b[2] - a[2] || a[3] - b[3]) }
  // what every player sees this step, and what only that player sees
  snapshot() {
    const P = [], O = [];
    for (const p of this.players.values())
      P.push([p.id, r2(p.x), r2(p.y), r2(p.z), Math.round(p.yaw * 1000), Math.round(p.pitch * 1000),
        (p.alive ? 1 : 0) | (p.aim ? 2 : 0) | (this.tick - p.fired < 3 ? 4 : 0) | (this.tick - p.hurt < 6 ? 8 : 0) | (p.conn ? 16 : 0), p.cur]);
    for (const o of this.objs) O.push([o.id, o.kind, r2(o.x), r2(o.y), r2(o.z), o.stuck && this.t >= o.arm ? 1 : 0, o.owner]);
    let up = 0; this.pickups.forEach((k, i) => { if (k.up) up |= 1 << i });
    const left = this.opts.time > 0 ? Math.max(0, Math.ceil(this.opts.time * 60 - this.t)) : -1;
    const sc = [...this.players.values()].map(p => [p.id, p.kills, p.deaths]);
    return { k: this.tick, P, O, up, left, sc };
  }
  mine(p) {
    return [p.ack, r3(p.x), r3(p.y), r3(p.z), r3(p.vy), p.g ? 1 : 0, Math.max(0, Math.ceil(p.hp)), Math.ceil(p.ar), p.cur,
      p.clip[p.cur], Number.isFinite(p.ammo[p.cur]) ? p.ammo[p.cur] : -1, p.own.reduce((m, o, i) => m | (o ? 1 << i : 0), 0),
      (p.rel ? 1 : 0) | (this.t < p.sw ? 2 : 0) | (p.prot > this.t ? 4 : 0), p.alive ? 0 : Math.max(0, Math.ceil(p.respawn - this.t)), p.alive ? 1 : 0, p.id];
  }
}

// ---------- textures, drawn in code ----------
const TEXDEF = {
  marble: [32, 2, (x, y, n) => { const t = ((x >> 4) + (y >> 4)) & 1, v = Math.sin((x + y * 0.7) * 0.45 + Math.sin(y * 0.35) * 2.2); let c = t ? [214, 206, 190] : [150, 160, 150]; if (Math.abs(v) < 0.09) c = c.map(k => k - 40); if (x % 16 === 0 || y % 16 === 0) c = [90, 90, 85]; return c.map(k => k + n * 8) }],
  parquet: [32, 1.6, (x, y, n, h) => { const row = y >> 2, off = (row & 1) * 8, plank = ((x + off) >> 4) + row * 7, c = 120 + h(plank) * 50; if (y % 4 === 0 || (x + off) % 16 === 0) return [60, 38, 22]; return [c, c * 0.62, c * 0.36].map(k => k + n * 10) }],
  carpet: [32, 1.6, (x, y, n) => { const d = Math.abs(x - 16) + Math.abs(y - 16); if (d === 10 || d === 11) return [196, 150, 60]; if ((x + y) % 8 === 0 && (x - y) % 8 === 0) return [170, 120, 50]; return [118 + n * 10, 26 + n * 4, 34 + n * 4] }],
  carpetblue: [32, 1.6, (x, y, n) => { if (x < 2 || x > 29) return [170, 140, 70]; if ((x >> 2) % 2 === (y >> 2) % 2) return [32 + n * 6, 44 + n * 6, 88 + n * 8]; return [38 + n * 6, 52 + n * 6, 100 + n * 8] }],
  wallpaper: [32, 2, (x, y, n) => { const sx = x % 16, sy = y % 16; if (sx < 2) return [176, 142, 70]; if (Math.abs(sx - 8) + Math.abs(sy - 8) < 4) return [52, 96, 68]; return [26 + n * 6, 64 + n * 8, 44 + n * 6] }],
  plaster: [32, 2, (x, y, n) => [200 + n * 10, 186 + n * 10, 160 + n * 8]],
  plaster2: [32, 2, (x, y, n) => y > 26 ? [92, 70, 48] : [168 + n * 8, 180 + n * 8, 162 + n * 8]],
  panel: [32, 2, (x, y, n, h) => { if (x % 8 === 0) return [52, 30, 18]; if (y % 32 < 2) return [80, 50, 28]; const c = 120 + h(x >> 3) * 30; return [c + n * 10, c * 0.62 + n * 6, c * 0.38] }],
  stone: [32, 2, (x, y, n, h) => { const row = y >> 3, off = (row & 1) * 8; if (y % 8 === 0 || (x + off) % 16 === 0) return [96, 92, 86]; const c = 150 + h(((x + off) >> 4) + row * 5) * 30; return [c + n * 12, c - 4 + n * 12, c - 12 + n * 10] }],
  flag: [32, 2.4, (x, y, n, h) => { const cx = (x + ((y >> 4) & 1) * 6) >> 4, cy = y >> 4; if (y % 16 === 0 || (x + ((y >> 4) & 1) * 6) % 16 === 0) return [70, 66, 60]; const c = 120 + h(cx + cy * 9) * 40; return [c + n * 14, c - 8 + n * 14, c - 18 + n * 12] }],
  hedge: [32, 1.5, (x, y, n, h, r) => { const v = r(); return v < 0.2 ? [26, 60, 26] : v > 0.85 ? [90, 140, 70] : [44 + n * 14, 92 + n * 18, 40 + n * 12] }],
  concrete: [32, 2.5, (x, y, n, h, r) => { const s = r() < 0.03 ? -30 : 0; return [118 + n * 14 + s, 118 + n * 14 + s, 112 + n * 12 + s] }],
  steel: [32, 1.5, (x, y, n) => { if (x % 16 === 0 || y % 16 === 0) return [52, 58, 66]; if ((x % 16 === 2 || x % 16 === 13) && (y % 16 === 2 || y % 16 === 13)) return [170, 176, 184]; return [96 + n * 8, 106 + n * 8, 118 + n * 8] }],
  cage: [16, 1, (x, y, n) => (x % 4 === 0 || y % 8 === 0) ? [150, 156, 160] : [58 + n * 4, 64 + n * 4, 70 + n * 4]],
  roof: [32, 2, (x, y, n, h, r) => { const v = r(); return [64 + v * 40, 62 + v * 38, 60 + v * 34] }],
  wood: [32, 1.5, (x, y, n) => { const g = Math.sin(y * 0.9 + Math.sin(x * 0.2) * 1.5) * 12; return [112 + g + n * 6, 70 + g * 0.6 + n * 4, 40 + g * 0.3] }],
  trim: [16, 1, (x, y, n) => [70 + n * 8, 42 + n * 5, 24 + n * 3]],
  gold: [16, 0.6, (x, y, n, h, r) => r() < 0.12 ? [255, 240, 170] : [200 + n * 20, 160 + n * 16, 60 + n * 10]],
  bronze: [16, 0.8, (x, y, n) => [120 + n * 16, 86 + n * 12, 50 + n * 8]],
  water: [32, 2, (x, y, n) => { const v = Math.sin(x * 0.6 + Math.sin(y * 0.4) * 2) > 0.85; return v ? [150, 200, 230] : [40 + n * 8, 90 + n * 10, 140 + n * 10] }],
  crate: [32, 1.2, (x, y, n) => { if (x < 3 || x > 28 || y < 3 || y > 28 || Math.abs(x - y) < 2) return [104, 72, 36]; if (y % 7 === 0) return [96, 66, 34]; return [160 + n * 14, 118 + n * 10, 64 + n * 6] }],
  shelf: [32, 2.4, (x, y, n, h) => { const row = y >> 4, yy = y % 16; if (yy > 13 || x < 1 || x > 30) return [70, 42, 24]; const book = (x + row * 3) >> 2, c = h(book * 3 + row), hh = 4 + Math.floor(h(book + 50) * 5); if (yy < hh) return [40, 26, 16]; const pal = [[150, 40, 40], [40, 70, 130], [60, 110, 60], [170, 140, 80], [110, 60, 110], [190, 180, 160]]; return pal[Math.floor(c * pal.length)].map(k => k + n * 8 - (x % 4 === 0 ? 30 : 0)) }],
  brass: [16, 1, (x, y, n) => [176 + n * 14, 140 + n * 12, 60 + n * 8]],
  iron: [16, 1, (x, y, n) => [44 + n * 6, 46 + n * 6, 50 + n * 6]],
  tile: [32, 1.2, (x, y, n) => (x % 8 === 0 || y % 8 === 0) ? [150, 150, 144] : [220 + n * 6, 222 + n * 6, 214 + n * 6]],
  lino: [32, 1.5, (x, y, n) => ((x >> 3) + (y >> 3)) & 1 ? [160 + n * 6, 150 + n * 6, 120 + n * 6] : [100 + n * 6, 96 + n * 6, 84 + n * 6]],
  sofa: [16, 0.8, (x, y, n) => [128 + n * 12, 34 + n * 6, 38 + n * 6]],
  cloth: [16, 1, (x, y, n) => [226 + n * 6, 224 + n * 6, 214 + n * 6]],
  column: [32, 1, (x, y, n) => x % 4 === 0 ? [168, 160, 140] : [214 + n * 8, 206 + n * 8, 184 + n * 6]],
  ceiling: [32, 2, (x, y, n) => (x % 16 < 1 || y % 16 < 1) ? [170, 166, 154] : [210 + n * 6, 206 + n * 6, 194 + n * 6]],
  coffer: [32, 2, (x, y, n) => { const a = x % 16, b = y % 16; if (a < 2 || b < 2) return [176, 140, 64]; if (a < 4 || b < 4 || a > 13 || b > 13) return [150, 140, 120]; return [200 + n * 6, 190 + n * 6, 170 + n * 6] }],
  lamp: [8, 1, () => [255, 236, 180]],
};
function makeTexture(name) {
  const [size, , fn] = TEXDEF[name], cv = document.createElement('canvas'); cv.width = cv.height = size;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(size, size), r = mulberry(name.length * 977 + name.charCodeAt(0) * 31);
  const hs = {}; const h = k => hs[k] != null ? hs[k] : (hs[k] = mulberry(k * 7919 + 13)());
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = fn(x, y, r() * 2 - 1, h, r), o = (y * size + x) * 4;
    img.data[o] = clamp(c[0], 0, 255); img.data[o + 1] = clamp(c[1], 0, 255); img.data[o + 2] = clamp(c[2], 0, 255); img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestMipmapLinearFilter; t.colorSpace = THREE.NoColorSpace;
  return t;
}

// light levels by place: the basement is dim, the courtyard and roof open to the dusk
function zoneLight(x, y, z) {
  if (y < -0.25) return 0.64;
  if (y >= 8.25) return 1.0;
  if (Math.abs(x) < 7.8 && Math.abs(z) < 7.8) return (Math.abs(x) > 6.2 && y < 3.7) ? 0.8 : 1.0;
  return 0.82;
}
const FACES = [
  ['px', 0, 1, [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], 0.78], ['nx', 0, -1, [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], 0.66],
  ['py', 1, 1, [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], 1.0], ['ny', 1, -1, [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]], 0.48],
  ['pz', 2, 1, [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], 0.88], ['nz', 2, -1, [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], 0.6],
];
function faceMat(m, f) {
  if (typeof m === 'string') return m;
  return m[f] || (f === 'py' && m.top) || (f === 'ny' && m.bottom) || m.d;
}
function floorBelow(y) { return y < -0.2 ? -4 : y < 3.95 ? 0 : y < 8.25 ? 4 : 8.3 }
function buildWorldMeshes(M) {
  const per = {};
  for (const b of M.boxes) {
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    for (const [f, ax, sign, corners, shade] of FACES) {
      const name = faceMat(b.m, f); if (!name || !TEXDEF[name]) continue;
      const g = per[name] || (per[name] = { p: [], uv: [], c: [] }), s = TEXDEF[name][1];
      const cx = (b.min[0] + b.max[0]) / 2 + (ax === 0 ? sign * size[0] / 2 : 0), cy = (b.min[1] + b.max[1]) / 2 + (ax === 1 ? sign * size[1] / 2 : 0), cz = (b.min[2] + b.max[2]) / 2 + (ax === 2 ? sign * size[2] / 2 : 0);
      const lit = name === 'lamp' ? 1 : zoneLight(cx, cy, cz) * shade, fl = floorBelow(cy - 0.01);
      const vs = corners.map(k => [b.min[0] + k[0] * size[0], b.min[1] + k[1] * size[1], b.min[2] + k[2] * size[2]]);
      const uvOf = v => ax === 0 ? [v[2] / s, v[1] / s] : ax === 1 ? [v[0] / s, v[2] / s] : [v[0] / s, v[1] / s];
      const colOf = v => { const ao = ax === 1 || name === 'lamp' ? 1 : 0.72 + 0.28 * clamp((v[1] - fl) / 2.2, 0, 1); const k = lit * ao; return [k, k, k] };
      for (const i of [0, 1, 2, 0, 2, 3]) { const v = vs[i]; g.p.push(v[0], v[1], v[2]); g.uv.push(...uvOf(v)); g.c.push(...colOf(v)) }
    }
  }
  const group = new THREE.Group();
  for (const [name, g] of Object.entries(per)) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(g.c, 3));
    geo.computeBoundingSphere();
    group.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: makeTexture(name), vertexColors: true })));
  }
  return group;
}

// ---------- models ----------
const SHADE6 = [0.8, 0.66, 1, 0.5, 0.9, 0.6];
function cbox(w, h, d, color, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(), c = new THREE.Color(color), arr = [];
  for (let f = 0; f < 6; f++) for (let v = 0; v < 6; v++) arr.push(c.r * SHADE6[f], c.g * SHADE6[f], c.b * SHADE6[f]);
  g.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3)); g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g.translate(x, y, z); return g;
}
function merge(list) {
  const p = [], c = [];
  for (const g of list) { p.push(...g.attributes.position.array); c.push(...g.attributes.color.array) }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  geo.computeBoundingSphere(); return geo;
}
const ACCENT = ['#d8343c', '#2f6fd6', '#2fa85a', '#e0b62c', '#9a46cf', '#ea7a24', '#25b8c4', '#e45aa8'];
const SUIT = ['#2b2d33', '#23252b', '#33302b', '#2a2f2a', '#2c2a33', '#332c27', '#262d31', '#30282e'];
const SKIN = ['#e3b78e', '#c48d62', '#8e5a3b', '#f0c9a6', '#a96c46', '#61402a'];
const HAIR = ['#2a1d14', '#6b4423', '#121212', '#c9a15b', '#7a2e1a', '#4a4a4a'];
// a gun in someone's hand, or held in front of the camera
function gunGeo(w, big) {
  const k = big ? 1 : 0.55, m = '#2a2c30', l = '#55585e', wd = '#5a3a22', parts = [];
  const B = (a, b, c, col, x, y, z) => parts.push(cbox(a * k, b * k, c * k, col, x * k, y * k, z * k));
  if (w === 0) { B(0.06, 0.14, 0.08, m, 0, -0.08, 0.02); B(0.07, 0.07, 0.24, l, 0, 0.02, -0.06); B(0.05, 0.05, 0.16, m, 0, 0.02, -0.26) }
  else if (w === 1) { B(0.07, 0.1, 0.36, m, 0, 0, -0.1); B(0.05, 0.18, 0.06, l, 0, -0.12, -0.12); B(0.05, 0.12, 0.06, m, 0, -0.1, 0.05); B(0.04, 0.04, 0.12, l, 0, 0.02, -0.34) }
  else if (w === 2) { B(0.07, 0.08, 0.6, m, 0, 0.02, -0.22); B(0.08, 0.06, 0.18, wd, 0, -0.04, -0.3); B(0.07, 0.12, 0.24, wd, 0, -0.04, 0.14) }
  else if (w === 3) { B(0.06, 0.08, 0.72, m, 0, 0, -0.26); B(0.05, 0.05, 0.24, l, 0, 0.08, -0.12); B(0.07, 0.12, 0.26, wd, 0, -0.04, 0.16) }
  else if (w === 4) { B(0.13, 0.13, 0.5, '#3c4a38', 0, 0.02, -0.16); B(0.05, 0.14, 0.06, m, 0, -0.1, 0.0); B(0.07, 0.07, 0.12, l, 0, 0.1, -0.1) }
  else { B(0.16, 0.05, 0.16, '#3a3d36', 0, 0, -0.06); B(0.04, 0.02, 0.04, '#e03030', 0, 0.035, -0.06) }
  return merge(parts);
}
class Figure {
  constructor(id) {
    const acc = ACCENT[id % 8], suit = SUIT[id % 8], skin = SKIN[(id * 5 + 1) % SKIN.length], hair = HAIR[(id * 3 + 2) % HAIR.length];
    this.mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.root = new THREE.Group(); this.body = new THREE.Group(); this.root.add(this.body);
    const mesh = g => new THREE.Mesh(g, this.mat);
    const torso = merge([cbox(0.56, 0.68, 0.3, suit, 0, 1.18, 0), cbox(0.14, 0.4, 0.02, '#eeeeee', 0, 1.3, -0.155), cbox(0.06, 0.34, 0.025, acc, 0, 1.26, -0.165),
      cbox(0.58, 0.08, 0.32, acc, 0, 0.88, 0)]);
    this.body.add(mesh(torso));
    this.head = new THREE.Group(); this.head.position.set(0, 1.52, 0);
    this.head.add(mesh(merge([cbox(0.28, 0.3, 0.28, skin, 0, 0.17, 0), cbox(0.3, 0.08, 0.3, hair, 0, 0.34, 0.01), cbox(0.3, 0.16, 0.06, hair, 0, 0.25, 0.13),
      cbox(0.05, 0.03, 0.02, '#1a1a1a', -0.07, 0.2, -0.145), cbox(0.05, 0.03, 0.02, '#1a1a1a', 0.07, 0.2, -0.145)])));
    this.body.add(this.head);
    this.legs = [-0.13, 0.13].map(x => { const g = new THREE.Group(); g.position.set(x, 0.86, 0); g.add(mesh(merge([cbox(0.22, 0.8, 0.24, suit, 0, -0.42, 0), cbox(0.23, 0.08, 0.32, '#141414', 0, -0.83, -0.04)]))); this.body.add(g); return g });
    this.arms = [-0.37, 0.37].map(x => { const g = new THREE.Group(); g.position.set(x, 1.46, 0); g.add(mesh(merge([cbox(0.16, 0.62, 0.18, suit, 0, -0.3, 0), cbox(0.12, 0.1, 0.12, skin, 0, -0.64, 0)]))); this.body.add(g); return g });
    this.gun = new THREE.Mesh(gunGeo(0, false), this.mat); this.gun.position.set(0, -0.66, -0.06); this.gun.rotation.x = -Math.PI / 2; this.arms[1].add(this.gun);
    this.gunW = 0;
    this.shadow = new THREE.Mesh(new THREE.CircleGeometry(0.42, 12), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.position.y = 0.02; this.root.add(this.shadow);
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffd27a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.flash.scale.set(0.35, 0.35, 1); this.flash.visible = false; this.root.add(this.flash);
    this.phase = 0; this.dead = 0; this.px = null;
  }
  setGun(w) { if (w === this.gunW) return; this.gunW = w; this.gun.geometry.dispose(); this.gun.geometry = gunGeo(w, false) }
  update(dt, s) {
    // s: {x,y,z,yaw,pitch,alive,aim,firing,hurt,cur}
    this.root.position.set(s.x, s.y, s.z); this.root.rotation.y = s.yaw;
    const sp = this.px ? Math.hypot(s.x - this.px[0], s.z - this.px[1]) / Math.max(dt, 1e-3) : 0; this.px = [s.x, s.z];
    this.setGun(s.cur);
    if (!s.alive) {
      this.dead = Math.min(1, this.dead + dt * 2.5);
      this.body.rotation.x = this.dead * Math.PI / 2 * 0.95; this.body.position.y = -this.dead * 0.05; this.flash.visible = false; return;
    }
    this.dead = 0; this.body.rotation.x = 0; this.body.position.y = 0;
    this.phase += dt * Math.min(sp, 6) * 2.2;
    const sw = Math.sin(this.phase) * Math.min(1, sp / 3) * 0.7;
    this.legs[0].rotation.x = sw; this.legs[1].rotation.x = -sw;
    const aimX = Math.PI / 2 + s.pitch;
    this.arms[1].rotation.x = aimX; this.arms[0].rotation.x = s.aim || s.cur >= 1 ? aimX - 0.25 : 0.15 - sw * 0.5;
    this.arms[0].rotation.z = s.aim || s.cur >= 1 ? -0.45 : 0.05;
    this.head.rotation.x = s.pitch * 0.6;
    this.flash.visible = !!s.firing && Math.random() < 0.7;
    if (this.flash.visible) { const d = dirOf(0, s.pitch); this.flash.position.set(0.37 - d[0] * 0.0, 1.46 + d[1] * 0.75, d[2] * 0.75) }
    const k = s.hurt ? 1.6 : 1; this.mat.color.setRGB(s.light * k, s.light, s.light);
  }
  dispose() { this.root.traverse(o => { if (o.geometry) o.geometry.dispose() }); this.mat.dispose() }
}
function pickupMesh(kind) {
  const g = new THREE.Group();
  if (kind === 'armor') g.add(new THREE.Mesh(merge([cbox(0.5, 0.55, 0.16, '#4b6b3a', 0, 0.45, 0), cbox(0.52, 0.08, 0.18, '#2c3a24', 0, 0.62, 0), cbox(0.16, 0.16, 0.18, '#d8d2b0', 0, 0.45, -0.01)]), new THREE.MeshBasicMaterial({ vertexColors: true })));
  else { const w = W.findIndex(x => x.key === kind); const m = new THREE.Mesh(gunGeo(w, true), new THREE.MeshBasicMaterial({ vertexColors: true })); m.scale.setScalar(1.3); m.position.y = 0.45; g.add(m) }
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.52, 16), new THREE.MeshBasicMaterial({ color: kind === 'armor' ? 0x6fe07a : 0xffc860, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; g.add(ring);
  return g;
}

// ---------- sound, synthesized ----------
const AU = { ctx: null, buf: {}, vol: 0.7 };
function audioInit() {
  if (AU.ctx) { if (AU.ctx.state === 'suspended') AU.ctx.resume().catch(() => { }); return }
  try { AU.ctx = new (window.AudioContext || window.webkitAudioContext)() } catch (e) { return }
  const sr = AU.ctx.sampleRate, r = mulberry(7);
  const make = (dur, fn) => { const b = AU.ctx.createBuffer(1, Math.ceil(sr * dur), sr), d = b.getChannelData(0); let lp = 0; for (let i = 0; i < d.length; i++) { const t = i / sr; d[i] = fn(t, r() * 2 - 1, v => (lp += (v - lp) * 0.25)) } return b };
  const lpf = k => { let s = 0; return v => (s += (v - s) * k) };
  const f1 = lpf(0.3), f2 = lpf(0.5), f3 = lpf(0.12), f4 = lpf(0.6), f5 = lpf(0.06);
  AU.buf.pistol = make(0.2, (t, n) => f1(n) * Math.exp(-t * 32) * 0.7 + Math.sin(t * 2 * Math.PI * 110) * Math.exp(-t * 30) * 0.4);
  AU.buf.smg = make(0.12, (t, n) => f2(n) * Math.exp(-t * 40) * 0.8 + Math.sin(t * 2 * Math.PI * 140) * Math.exp(-t * 40) * 0.3);
  AU.buf.shotgun = make(0.5, (t, n) => f3(n) * Math.exp(-t * 8) * 1.2 + Math.sin(t * 2 * Math.PI * 62) * Math.exp(-t * 12) * 0.6);
  AU.buf.rifle = make(0.7, (t, n) => f4(n) * Math.exp(-t * 18) * 1.0 + f5(n) * Math.exp(-t * 4) * 0.5);
  AU.buf.launch = make(0.3, t => Math.sin(2 * Math.PI * (180 * t - 110 * t * t * 3)) * Math.exp(-t * 10) * 0.8);
  AU.buf.throw = make(0.15, (t, n) => f2(n) * Math.exp(-t * 30) * 0.3);
  const fb = lpf(0.04);
  AU.buf.boom = make(1.3, (t, n) => fb(n) * Math.exp(-t * 3.2) * 2.4 + Math.sin(2 * Math.PI * 42 * t) * Math.exp(-t * 4) * 0.7);
  AU.buf.beep = make(0.09, t => Math.sin(2 * Math.PI * 1500 * t) * 0.3 * (t < 0.08 ? 1 : 0));
  AU.buf.pick = make(0.3, t => Math.sin(2 * Math.PI * (t < 0.12 ? 660 : 990) * t) * 0.3 * Math.exp(-t * 6));
  AU.buf.hit = make(0.05, t => Math.sin(2 * Math.PI * 2400 * t) * 0.25 * Math.exp(-t * 60));
  AU.buf.hurt = make(0.25, (t, n) => Math.sin(2 * Math.PI * 70 * t) * Math.exp(-t * 14) * 0.7 + n * 0.1 * Math.exp(-t * 30));
  AU.buf.empty = make(0.05, (t, n) => n * Math.exp(-t * 120) * 0.4);
  AU.buf.reload = make(0.4, (t, n) => n * (Math.exp(-t * 90) + (t > 0.25 ? Math.exp(-(t - 0.25) * 90) : 0)) * 0.4);
  AU.buf.die = make(0.6, t => (Math.sin(2 * Math.PI * (300 - 260 * t) * t) > 0 ? 0.2 : -0.2) * Math.exp(-t * 4));
}
function play(name, pos, listener) {
  if (!AU.ctx || !AU.buf[name] || AU.vol <= 0) return;
  try {
    const src = AU.ctx.createBufferSource(); src.buffer = AU.buf[name];
    const g = AU.ctx.createGain(); let vol = AU.vol, pan = 0;
    if (pos && listener) {
      const dx = pos[0] - listener.x, dy = pos[1] - listener.y, dz = pos[2] - listener.z, d = Math.hypot(dx, dy, dz);
      vol *= 1 / (1 + d / 7); if (vol < 0.01) return;
      const s = Math.sin(listener.yaw), c = Math.cos(listener.yaw); pan = clamp((dx * c - dz * s) / Math.max(d, 1), -0.8, 0.8);
    }
    g.gain.value = vol; src.connect(g);
    if (AU.ctx.createStereoPanner) { const p = AU.ctx.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(AU.ctx.destination) } else g.connect(AU.ctx.destination);
    src.start();
  } catch (e) { }
}

// ---------- settings ----------
const DEFAULTS = { sens: 1, invert: false, autoAim: true, retro: true, vol: 0.7, touch: null };
function loadSettings() { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('ur7-settings') || '{}')) } catch (e) { return Object.assign({}, DEFAULTS) } }
function saveSettings(s) { try { localStorage.setItem('ur7-settings', JSON.stringify(s)) } catch (e) { } }

// ---------- HUD ----------
const CSS = `
.o7{position:absolute;inset:0;overflow:hidden;background:#000;user-select:none;-webkit-user-select:none;font:700 13px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#f4ecd8;letter-spacing:.08em;text-transform:uppercase;touch-action:none}
.o7 canvas{position:absolute;inset:0;width:100%;height:100%;display:block;outline:none}
.o7.retro canvas{image-rendering:pixelated}
.o7 .t{text-shadow:0 0 2px #000,1px 1px 0 #000,-1px -1px 0 #000}
.o7 .xh{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;pointer-events:none}
.o7 .xh i{position:absolute;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.55)}
.o7 .xh i:nth-child(1){left:10px;top:0;width:2px;height:7px}.o7 .xh i:nth-child(2){left:10px;bottom:0;width:2px;height:7px}
.o7 .xh i:nth-child(3){top:10px;left:0;height:2px;width:7px}.o7 .xh i:nth-child(4){top:10px;right:0;height:2px;width:7px}
.o7 .xh.on i{background:#ff5a4a}
.o7 .box{position:absolute;border:1px dashed rgba(255,255,255,.35);pointer-events:none}
.o7 .hm{position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;pointer-events:none;opacity:0}
.o7 .hm:before,.o7 .hm:after{content:'';position:absolute;left:12px;top:0;width:2px;height:26px;background:#fff}
.o7 .hm:before{transform:rotate(45deg)}.o7 .hm:after{transform:rotate(-45deg)}
.o7 .hm.head:before,.o7 .hm.head:after{background:#ff5a4a}
.o7 .vit{position:absolute;left:14px;bottom:14px;display:flex;flex-direction:column;gap:5px;min-width:150px}
.o7 .bar{height:9px;background:rgba(0,0,0,.55);border:1px solid rgba(255,255,255,.5)}
.o7 .bar i{display:block;height:100%;background:#7fdc6a}
.o7 .bar.ar i{background:#5ab4ff}
.o7 .lbl{display:flex;justify-content:space-between;font-size:11px}
.o7 .amm{position:absolute;right:14px;bottom:14px;text-align:right}
.o7 .amm b{display:block;font-size:22px;letter-spacing:.04em}
.o7 .amm span{font-size:11px;opacity:.85}
.o7 .feed{position:absolute;left:12px;top:10px;display:flex;flex-direction:column;gap:3px;font-size:11px;max-width:60%}
.o7 .feed div{background:rgba(0,0,0,.45);padding:2px 6px;align-self:flex-start}
.o7 .feed .me{color:#ffd27a}
.o7 .top{position:absolute;right:12px;top:10px;text-align:right;font-size:12px}
.o7 .top b{font-size:16px}
.o7 .mid{position:absolute;left:50%;top:34%;transform:translate(-50%,-50%);text-align:center;font-size:18px;pointer-events:none;max-width:90%}
.o7 .mid small{display:block;font-size:12px;opacity:.85;margin-top:6px}
.o7 .name{position:absolute;left:50%;top:calc(50% + 18px);transform:translateX(-50%);font-size:11px;color:#ffd27a;pointer-events:none}
.o7 .toast{position:absolute;left:50%;bottom:22%;transform:translateX(-50%);font-size:13px;color:#bff0a8;pointer-events:none}
.o7 .vig{position:absolute;inset:0;pointer-events:none;opacity:0;background:radial-gradient(ellipse at center,rgba(0,0,0,0) 45%,rgba(200,0,0,.6) 100%)}
.o7 .scope{position:absolute;inset:0;pointer-events:none;display:none;background:radial-gradient(circle at center,rgba(0,0,0,0) 0,rgba(0,0,0,0) calc(min(40vw,40vh)),#000 calc(min(40vw,40vh) + 2px))}
.o7 .scope:before{content:'';position:absolute;left:0;right:0;top:50%;height:1px;background:rgba(0,0,0,.9)}
.o7 .scope:after{content:'';position:absolute;top:0;bottom:0;left:50%;width:1px;background:rgba(0,0,0,.9)}
.o7 .board{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:rgba(8,10,14,.86);border:1px solid rgba(255,255,255,.35);padding:14px 18px;min-width:280px;max-width:92%;display:none}
.o7 .board.on{display:block}
.o7 .board h3{margin:0 0 8px;font-size:13px;letter-spacing:.3em;color:#ffd27a}
.o7 .board table{border-collapse:collapse;width:100%;font-size:12px}
.o7 .board td{padding:3px 6px}.o7 .board td.n{text-align:right}
.o7 .board tr.me td{color:#ffd27a}
.o7 .cover{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);cursor:pointer}
.o7 .cover[hidden]{display:none}
.o7 .menu{background:rgba(8,10,14,.92);border:1px solid rgba(255,255,255,.35);padding:16px 18px;display:flex;flex-direction:column;gap:9px;min-width:260px;max-width:92%;cursor:default;text-transform:none;letter-spacing:.02em;font-weight:400}
.o7 .menu h3{margin:0;font-size:14px;letter-spacing:.3em;color:#ffd27a;text-transform:uppercase;font-weight:700}
.o7 .menu .row{display:flex;align-items:center;justify-content:space-between;gap:12px}
.o7 .menu button{font:inherit;color:#f4ecd8;background:none;border:1px solid #f4ecd8;padding:6px 12px;cursor:pointer;text-transform:uppercase;letter-spacing:.12em;font-weight:700}
.o7 .menu button.go{background:#f4ecd8;color:#111}
.o7 .menu .keys{font-size:11px;opacity:.75;line-height:1.5}
.o7 .menu{width:min(360px,92%)}
.o7 .menu input[type=range]{flex:none;width:140px;padding:0;border:0;background:none;accent-color:#e0b45a}
.o7 .menu button:hover{background:#f4ecd8;color:#111}
.o7 .tc{position:absolute;inset:0;pointer-events:none}
.o7 .tc[hidden]{display:none}
.o7 .tz{position:absolute;top:0;bottom:0;pointer-events:auto;touch-action:none}
.o7 .tz.l{left:0;width:42%}.o7 .tz.r{right:0;width:58%}
.o7 .stick{position:absolute;width:110px;height:110px;margin:-55px 0 0 -55px;border-radius:50%;border:2px solid rgba(255,255,255,.35);background:rgba(255,255,255,.06);pointer-events:none}
.o7 .stick i{position:absolute;left:31px;top:31px;width:48px;height:48px;border-radius:50%;background:rgba(255,255,255,.35)}
.o7 .tb{position:absolute;pointer-events:auto;touch-action:none;border-radius:50%;border:2px solid rgba(255,255,255,.45);background:rgba(0,0,0,.3);color:#fff;font-size:10px;display:flex;align-items:center;justify-content:center}
.o7 .tb.on{background:rgba(255,255,255,.35)}
.o7 .tb.fire{width:82px;height:82px;right:20px;bottom:24px;border-color:rgba(255,110,90,.8)}
.o7 .tb.aim{width:56px;height:56px;right:116px;bottom:30px}
.o7 .tb.rel{width:50px;height:50px;right:32px;bottom:122px}
.o7 .tb.wpn{width:50px;height:50px;right:96px;bottom:104px}
.o7 .tb.tmenu{width:40px;height:40px;left:14px;top:52px;font-size:14px}
.o7.touch .vit{bottom:auto;top:96px}
`;
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }

// ---------- the game, as one object the page drives ----------
// o: {box, role: 'server'|'client', me: ship, server: ship, opts, send(ship, ch, msg),
//     names(ship) -> display name, onOver(standings), onLeave()}
export function start(o) {
  THREE.ColorManagement.enabled = false;
  const M = buildMap();
  const settings = loadSettings(); AU.vol = settings.vol;
  const touchy = settings.touch != null ? settings.touch : (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
  const isServer = o.role === 'server';
  const sim = isServer ? new Sim(M, o.opts) : null;

  // ---- DOM ----
  if (!document.getElementById('o7css')) { const s = el('style'); s.id = 'o7css'; s.textContent = CSS; document.head.append(s) }
  const root = el('div', 'o7' + (settings.retro ? ' retro' : '') + (touchy ? ' touch' : '')); o.box.append(root);
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace; renderer.autoClear = false;
  const canvas = renderer.domElement; canvas.tabIndex = 0; root.append(canvas);
  const H = {};
  for (const [k, cls] of [['box', 'box'], ['xh', 'xh'], ['hm', 'hm'], ['vig', 'vig'], ['scope', 'scope'], ['name', 'name t'], ['toast', 'toast t'], ['mid', 'mid t'], ['feed', 'feed t'], ['top', 'top t'], ['board', 'board']]) { H[k] = el('div', cls); root.append(H[k]) }
  for (let i = 0; i < 4; i++) H.xh.append(el('i'));
  H.vit = el('div', 'vit t'); H.vit.innerHTML = '<div class="lbl"><span>HEALTH</span><span class="hpn"></span></div><div class="bar hp"><i></i></div><div class="lbl"><span>ARMOUR</span><span class="arn"></span></div><div class="bar ar"><i></i></div>'; root.append(H.vit);
  H.amm = el('div', 'amm t'); root.append(H.amm);
  H.cover = el('div', 'cover'); root.append(H.cover);
  H.box.style.display = 'none'; H.name.style.display = 'none';

  // ---- three.js scene ----
  const scene = new THREE.Scene(); scene.fog = new THREE.Fog(0x2a2738, 16, 70);
  const cam = new THREE.PerspectiveCamera(70, 4 / 3, 0.05, 400); cam.rotation.order = 'YXZ';
  scene.add(buildWorldMeshes(M));
  { // dusk sky
    const g = new THREE.SphereGeometry(300, 16, 12), cols = [], top = new THREE.Color('#141a36'), mid = new THREE.Color('#5a3a5a'), hor = new THREE.Color('#d98a5e');
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) { const y = pos.getY(i) / 300, c = y > 0.25 ? mid.clone().lerp(top, Math.min(1, (y - 0.25) / 0.6)) : hor.clone().lerp(mid, clamp(y / 0.25, 0, 1)); cols.push(c.r, c.g, c.b) }
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false })); sky.renderOrder = -1; scene.add(sky);
    const sp = [], r = mulberry(3); for (let i = 0; i < 160; i++) { const a = r() * Math.PI * 2, e = 0.35 + r() * 1.1; sp.push(Math.cos(a) * Math.cos(e) * 280, Math.sin(e) * 280, Math.sin(a) * Math.cos(e) * 280) }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xdedcff, size: 1.6, sizeAttenuation: false, fog: false })));
    const moon = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xfff1d0, fog: false })); moon.position.set(-140, 150, -180); moon.scale.set(14, 14, 1); scene.add(moon);
  }
  // first-person gun: its own scene and camera, drawn on top
  const vscene = new THREE.Scene(), vcam = new THREE.PerspectiveCamera(55, 4 / 3, 0.01, 10);
  const vmat = new THREE.MeshBasicMaterial({ vertexColors: true }), vgroup = new THREE.Group(); vscene.add(vgroup);
  const vhand = new THREE.Mesh(merge([cbox(0.07, 0.07, 0.16, '#2b2d33', 0.015, -0.11, 0.13), cbox(0.065, 0.07, 0.07, SKIN[0], 0, -0.085, 0.03)]), vmat);
  const vgun = new THREE.Mesh(gunGeo(0, true), vmat); vgroup.add(vgun, vhand);
  const vflash = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0xffd27a, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); vflash.visible = false; vgroup.add(vflash);
  let vW = -1;

  // effects
  const fxg = new THREE.Group(); scene.add(fxg);
  const tracers = [], puffs = [], decals = [], booms = [];
  const decalGeo = new THREE.PlaneGeometry(0.14, 0.14), decalMat = new THREE.MeshBasicMaterial({ color: 0x15120f, transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  function tracer(a, b, col) {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b], 3));
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: col || 0xffe2a0, transparent: true, opacity: 0.85 })); fxg.add(l); tracers.push({ l, life: 0.07 });
  }
  function puff(p, col, size) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ color: col, transparent: true, opacity: 0.9, depthWrite: false })); s.position.set(p[0], p[1], p[2]); s.scale.setScalar(size || 0.25); fxg.add(s); puffs.push({ s, life: 0.35, max: 0.35, grow: size ? 1.5 : 0.6 });
  }
  function decal(p, n) {
    const m = new THREE.Mesh(decalGeo, decalMat), ax = Math.abs(n) - 1, sg = Math.sign(n);
    m.position.set(p[0], p[1], p[2]);
    if (ax === 0) m.rotation.y = sg * Math.PI / 2; else if (ax === 1) m.rotation.x = -sg * Math.PI / 2; else if (sg < 0) m.rotation.y = Math.PI;
    m.position.x += ax === 0 ? sg * 0.01 : 0; m.position.y += ax === 1 ? sg * 0.01 : 0; m.position.z += ax === 2 ? sg * 0.01 : 0;
    fxg.add(m); decals.push(m); if (decals.length > 80) { const d = decals.shift(); fxg.remove(d) }
  }
  function boom(p) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.position.set(p[0], p[1], p[2]); fxg.add(s); booms.push({ s, life: 0.55 });
    for (let i = 0; i < 6; i++) puff([p[0] + (Math.random() - 0.5) * 1.4, p[1] + Math.random() * 1.2, p[2] + (Math.random() - 0.5) * 1.4], 0x4a4440, 0.9);
    const d = Math.hypot(p[0] - view.x, p[1] - view.y - EYE, p[2] - view.z); if (d < 12) shake = Math.max(shake, (12 - d) / 12 * 0.5);
  }

  // ---- state ----
  const view = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, ax: 0, ay: 0 };       // where we look from; ax/ay: crosshair offset in aim mode
  const me = { id: isServer ? null : -1, alive: false, hp: 0, ar: 0, cur: 0, clip: 0, ammo: 0, own: 1, busy: 0, respawn: 0, ack: 0 };
  const pred = { x: 0, y: 0, z: 0, vy: 0, g: true }, prevPred = { x: 0, y: 0, z: 0 }, smooth = { x: 0, y: 0, z: 0 };
  let pending = [], seq = 0, want = 0, wantAt = 0, localNext = 0, lastTickAt = performance.now(), shake = 0, recoil = 0, bob = 0, raise = 0, zoomNow = 1;
  const roster = new Map();         // id -> ship
  const figures = new Map(), objMeshes = new Map(), pickupMeshes = M.pickups.map(([k, x, y, z]) => { const g = pickupMesh(k); g.position.set(x, y, z); scene.add(g); return g });
  let pickUp = 0, scores = [], timeLeft = -1, overInfo = null, welcome = isServer, connected = isServer, lastSnapAt = 0;
  const snaps = []; let off = null;   // client: snapshots, and server tick ~= now*HZ/1000 + off
  const feed = [];
  let board = false, stopped = false, aimHeld = false, aimToggle = false;
  const keys = new Set(); let fireLatch = false, fireHeld = false, reloadLatch = false;
  let lockedMode = false;
  if (isServer) { const P = sim.add(o.me); me.id = P.id; roster.set(P.id, o.me) }

  // ---- input ----
  const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyR', 'KeyQ', 'KeyE', 'Tab', 'ShiftLeft', 'ShiftRight', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'];
  const active = () => !stopped && root.isConnected;
  function onKey(e, down) {
    if (!active()) return;
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (!KEYS.includes(e.code)) { if (down && e.code === 'Escape' && !lockedMode) showMenu(true); return }
    e.preventDefault(); audioInit();
    if (down) {
      if (keys.has(e.code)) return; keys.add(e.code);
      if (e.code === 'Space') { fireLatch = true; fireHeld = true }
      if (e.code === 'KeyR') reloadLatch = true;
      if (e.code === 'KeyQ' || e.code === 'KeyE') cycle(e.code === 'KeyQ' ? 1 : -1);
      if (/^Digit[1-6]$/.test(e.code)) pick(+e.code.slice(5) - 1);
      if (e.code === 'Tab') board = true;
    } else {
      keys.delete(e.code);
      if (e.code === 'Space') fireHeld = false;
      if (e.code === 'Tab') board = false;
    }
  }
  const kd = e => onKey(e, true), ku = e => onKey(e, false);
  addEventListener('keydown', kd); addEventListener('keyup', ku);
  const blur = () => { keys.clear(); fireHeld = false; aimHeld = false; rightDown = false; board = false; releaseTouch() };
  addEventListener('blur', blur);
  function owned(w) { return !!(me.own & (1 << w)) }
  function pick(w) { if (owned(w) && w !== want) { want = w; wantAt = performance.now(); raise = 1 } }
  function cycle(d) { for (let i = 1; i <= W.length; i++) { const w = (want + d * i + W.length * 4) % W.length; if (owned(w)) { pick(w); return } } }
  function lookBy(dx, dy) {
    const k = 0.0022 * settings.sens / zoomNow, inv = settings.invert ? -1 : 1;
    const aiming = aimHeld || aimToggle;
    if (aiming && W[want].zoom >= 3) {
      // through a scope there's no box: the view turns, slowed by the zoom
      view.ax = view.ay = 0; view.yaw -= dx * k; view.pitch -= dy * k * inv;
    } else if (aiming) {
      // the crosshair moves inside the aim box; at its edge the view turns
      const bw = 0.55, bh = 0.45;
      view.ax += dx * k * 1.4; view.ay -= dy * k * 1.4 * inv;
      if (view.ax > bw) { view.yaw -= (view.ax - bw); view.ax = bw } else if (view.ax < -bw) { view.yaw -= (view.ax + bw); view.ax = -bw }
      if (view.ay > bh) { view.pitch += (view.ay - bh); view.ay = bh } else if (view.ay < -bh) { view.pitch += (view.ay + bh); view.ay = -bh }
    } else { view.yaw -= dx * k; view.pitch -= dy * k * inv }
    view.pitch = clamp(view.pitch, -1.45, 1.45);
  }
  let dragging = false, dragX = 0, dragY = 0, rightDown = false;
  canvas.addEventListener('mousedown', e => {
    if (!active() || touchy) return; audioInit(); canvas.focus();
    if (!lockedMode) { tryLock(); dragging = true; dragX = e.clientX; dragY = e.clientY }
    if (e.button === 0) { fireLatch = true; fireHeld = true }
    if (e.button === 2) rightDown = true;
    e.preventDefault();
  });
  const mu = e => { if (e.button === 0) fireHeld = false; if (e.button === 2) rightDown = false; dragging = false };
  addEventListener('mouseup', mu);
  const mm = e => { if (!active()) return; if (lockedMode) lookBy(e.movementX || 0, e.movementY || 0); else if (dragging) { lookBy(e.clientX - dragX, e.clientY - dragY); dragX = e.clientX; dragY = e.clientY } };
  addEventListener('mousemove', mm);
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => { if (!active()) return; e.preventDefault(); cycle(e.deltaY > 0 ? 1 : -1) }, { passive: false });
  function tryLock() { try { const p = canvas.requestPointerLock && canvas.requestPointerLock(); if (p && p.catch) p.catch(() => { }) } catch (e) { } }
  const plc = () => { lockedMode = document.pointerLockElement === canvas; if (lockedMode) showMenu(false); else if (active() && !touchy && !overInfo) showMenu(true) };
  document.addEventListener('pointerlockchange', plc);

  // touch: stick on the left, look on the right, buttons
  const T = { on: touchy, move: { id: null, x: 0, y: 0, mx: 0, mz: 0 }, look: { id: null, x: 0, y: 0 }, fire: false };
  const tc = el('div', 'tc'); tc.hidden = !T.on; root.append(tc);
  const zl = el('div', 'tz l'), zr = el('div', 'tz r'), stick = el('div', 'stick'); stick.append(el('i')); stick.hidden = true; zl.append(stick);
  tc.append(zl, zr);
  zl.addEventListener('pointerdown', e => { audioInit(); const m = T.move; if (m.id != null) return; m.id = e.pointerId; m.x = e.clientX; m.y = e.clientY; try { zl.setPointerCapture(e.pointerId) } catch (x) { } const r = zl.getBoundingClientRect(); stick.style.left = (e.clientX - r.left) + 'px'; stick.style.top = (e.clientY - r.top) + 'px'; stick.firstChild.style.transform = ''; stick.hidden = false; e.preventDefault() });
  zl.addEventListener('pointermove', e => { const m = T.move; if (e.pointerId !== m.id) return; const dx = e.clientX - m.x, dy = e.clientY - m.y, d = Math.hypot(dx, dy), k = d > 48 ? 48 / d : 1; stick.firstChild.style.transform = `translate(${dx * k}px,${dy * k}px)`; m.mx = clamp(dx / 48, -1, 1); m.mz = clamp(-dy / 48, -1, 1); e.preventDefault() });
  const mEnd = e => { const m = T.move; if (e.pointerId !== m.id) return; m.id = null; m.mx = m.mz = 0; stick.hidden = true };
  zl.addEventListener('pointerup', mEnd); zl.addEventListener('pointercancel', mEnd);
  zr.addEventListener('pointerdown', e => { audioInit(); const l = T.look; if (l.id != null) return; l.id = e.pointerId; l.x = e.clientX; l.y = e.clientY; try { zr.setPointerCapture(e.pointerId) } catch (x) { } e.preventDefault() });
  zr.addEventListener('pointermove', e => { const l = T.look; if (e.pointerId !== l.id) return; lookBy((e.clientX - l.x) * 1.6, (e.clientY - l.y) * 1.6); l.x = e.clientX; l.y = e.clientY; e.preventDefault() });
  const lEnd = e => { if (e.pointerId === T.look.id) T.look.id = null };
  zr.addEventListener('pointerup', lEnd); zr.addEventListener('pointercancel', lEnd);
  function tbtn(cls, label, down, up) {
    const b = el('div', 'tb ' + cls, label); let id = null;
    b.addEventListener('pointerdown', e => { audioInit(); id = e.pointerId; try { b.setPointerCapture(e.pointerId) } catch (x) { } b.classList.add('on'); down(); e.preventDefault(); e.stopPropagation() });
    // dragging off the fire button looks around, so firing and turning work with one thumb
    let lx = null, ly = null;
    b.addEventListener('pointermove', e => { if (e.pointerId !== id || cls !== 'fire') return; if (lx != null) lookBy((e.clientX - lx) * 1.6, (e.clientY - ly) * 1.6); lx = e.clientX; ly = e.clientY });
    const end = e => { if (e.pointerId !== id) return; id = null; lx = ly = null; if (cls !== 'aim') b.classList.remove('on'); if (up) up() };
    b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end);
    tc.append(b); return b;
  }
  tbtn('fire', 'FIRE', () => { fireLatch = true; fireHeld = true }, () => { fireHeld = false });
  const aimB = tbtn('aim', 'AIM', () => { aimToggle = !aimToggle; aimB.classList.toggle('on', aimToggle); if (!aimToggle) { view.ax = view.ay = 0 } });
  tbtn('rel', 'RELOAD', () => { reloadLatch = true });
  tbtn('wpn', 'WEAPON', () => cycle(1));
  tbtn('tmenu', '≡', () => showMenu(true));
  function releaseTouch() { T.move.id = null; T.move.mx = T.move.mz = 0; T.look.id = null; stick.hidden = true; if (T.on) fireHeld = false }

  // ---- menu ----
  function showMenu(on) {
    if (!on || stopped) { H.cover.hidden = true; H.cover.textContent = ''; return }
    if (!H.cover.hidden && H.cover.firstChild) return;
    H.cover.hidden = false; H.cover.textContent = '';
    const m = el('div', 'menu'); m.addEventListener('mousedown', e => e.stopPropagation()); m.addEventListener('pointerdown', e => e.stopPropagation());
    m.append(el('h3', null, 'OU7'));
    const go = el('button', 'go', touchy ? 'Play' : 'Click to play'); go.addEventListener('click', () => { audioInit(); showMenu(false); if (!touchy) tryLock(); canvas.focus() }); m.append(go);
    const row = (label, input) => { const r = el('div', 'row'); r.append(el('span', null, label), input); m.append(r) };
    const sens = el('input'); sens.type = 'range'; sens.min = '0.3'; sens.max = '3'; sens.step = '0.1'; sens.value = settings.sens; sens.oninput = () => { settings.sens = +sens.value; saveSettings(settings) }; row('Look speed', sens);
    const vol = el('input'); vol.type = 'range'; vol.min = '0'; vol.max = '1'; vol.step = '0.05'; vol.value = settings.vol; vol.oninput = () => { settings.vol = AU.vol = +vol.value; saveSettings(settings) }; row('Volume', vol);
    const tog = (label, key, after) => { const b = el('button', null, settings[key] ? 'On' : 'Off'); b.onclick = () => { settings[key] = !settings[key]; b.textContent = settings[key] ? 'On' : 'Off'; saveSettings(settings); if (after) after() }; row(label, b) };
    tog('Invert look', 'invert'); tog('Auto-aim', 'autoAim');
    tog('Chunky pixels', 'retro', () => { root.classList.toggle('retro', settings.retro); resize() });
    const tb = el('button', null, T.on ? 'On' : 'Off'); tb.onclick = () => { T.on = !T.on; settings.touch = T.on; saveSettings(settings); tb.textContent = T.on ? 'On' : 'Off'; tc.hidden = !T.on; root.classList.toggle('touch', T.on) }; row('Touch controls', tb);
    m.append(el('div', 'keys', touchy ? 'Left thumb moves, right thumb looks. Drag from FIRE to turn while shooting. AIM toggles aim mode.'
      : 'WASD move · mouse look · click fire · hold right button (or Shift) to aim · R reload · Q / wheel / 1–6 weapons · Tab scores · Esc this menu'));
    H.cover.append(m);
  }
  if (!touchy) showMenu(true);

  // ---- sizing ----
  function resize() {
    const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight);
    const scale = settings.retro ? Math.min(1, 300 / h) : Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(1); renderer.setSize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), false);
    cam.aspect = vcam.aspect = w / h; cam.updateProjectionMatrix(); vcam.updateProjectionMatrix();
    const bw = 0.55, bh = 0.45; Object.assign(H.box.style, { left: (50 - bw * 50) + '%', right: (50 - bw * 50) + '%', top: (50 - bh * 50) + '%', bottom: (50 - bh * 50) + '%' });
  }
  const ro = new ResizeObserver(resize); ro.observe(root); resize();

  // ---- the tick: 30 per second, driven by a worker so a hidden tab keeps time ----
  let worker = null, timer = null, acc = 0, lastBeat = performance.now();
  try {
    worker = new Worker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),1000/60)'], { type: 'text/javascript' })));
    worker.onmessage = beat; worker.onerror = () => { if (worker) worker.terminate(); worker = null; if (!timer && !stopped) timer = setInterval(beat, 1000 / 60) };
  } catch (e) { worker = null }
  if (!worker) timer = setInterval(beat, 1000 / 60);
  function beat() {
    if (stopped) return;
    const now = performance.now(); acc += Math.min(250, now - lastBeat) / 1000; lastBeat = now;
    let n = 0; while (acc >= DT && n < 6) { acc -= DT; tick(); n++ }
    if (acc > DT * 3) acc = 0;
  }
  function renderTick() {
    if (isServer) return sim.tick;
    if (off == null) return 0;
    return performance.now() * HZ / 1000 + off - INTERP;
  }
  // aim: where the crosshair points, nudged onto a nearby target when auto-aim is on
  function fireDir() {
    let fy = view.yaw, fp = view.pitch;
    if (aimHeld || aimToggle) {
      const fov = cam.fov * Math.PI / 180, th = Math.tan(fov / 2), x = view.ax * th * cam.aspect, y = view.ay * th;
      fy = view.yaw - Math.atan(x); fp = view.pitch + Math.atan(y / Math.hypot(1, x));
    } else if (settings.autoAim && W[want].proj == null) {
      const eye = [view.x, view.y + EYE, view.z]; let best = null;
      for (const [id, f] of drawn) {
        if (id === me.id || !f.alive) continue;
        const tp = [f.x, f.y + 1.2, f.z], dx = tp[0] - eye[0], dy = tp[1] - eye[1], dz = tp[2] - eye[2], d = Math.hypot(dx, dy, dz);
        if (d > 40 || d < 0.5) continue;
        const ty = Math.atan2(-dx, -dz), tpch = Math.asin(dy / d);
        let a = ty - view.yaw; while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI;
        const b = tpch - view.pitch;
        if (Math.abs(a) > 0.07 + 0.25 / d || Math.abs(b) > 0.12 + 0.3 / d) continue;
        if (rayWorld(M, eye, [dx / d, dy / d, dz / d], d).t < d - 0.4) continue;
        const sc = Math.abs(a) + Math.abs(b); if (!best || sc < best.sc) best = { sc, ty, tp: tpch };
      }
      if (best) { fy = best.ty; fp = best.tp }
    }
    return [fy, fp];
  }
  function sample() {
    const k = keys, f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const s = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    if (k.has('ArrowLeft')) view.yaw += 2.4 * DT; if (k.has('ArrowRight')) view.yaw -= 2.4 * DT;
    aimHeld = k.has('ShiftLeft') || k.has('ShiftRight') || rightDown;
    const aiming = aimHeld || aimToggle;
    if (!aiming) { view.ax *= 0.5; view.ay *= 0.5 }
    let mx = s, mz = f; if (T.on && T.move.id != null) { mx = T.move.mx; mz = T.move.mz }
    const fire = fireLatch || fireHeld; fireLatch = false;
    const [fy, fp] = fireDir();
    const b = (fire ? 1 : 0) | (aiming ? 2 : 0) | (reloadLatch ? 4 : 0); reloadLatch = false;
    return { seq: ++seq, mx: Math.round(mx * 100) / 100, mz: Math.round(mz * 100) / 100, yaw: r3(view.yaw), pitch: r3(view.pitch), b, w: want, fy: r3(fy), fp: r3(fp), view: Math.floor(renderTick()) };
  }
  function localFire(inp) {
    // our own shot shows at once; the server decides what it hit
    if (!(inp.b & 1) || !me.alive || me.busy & 3) return;
    const wp = W[me.cur], now = performance.now() / 1000;
    if (me.cur !== want) return;
    const has = wp.mag ? me.clip > 0 : me.ammo > 0;
    if (!has) { if (now >= localNext) { play('empty'); localNext = now + 0.3 } return }
    if (!wp.auto && !(inp.b & 1 && !prevFireLocal)) return;
    if (now < localNext) return;
    localNext = now + wp.rof; recoil = 1; play(wp.snd);
    vflash.visible = wp.proj == null; vflashT = 0.05;
    if (wp.proj == null) {
      const eye = [view.x, view.y + EYE, view.z];
      for (let i = 0; i < Math.min(3, wp.pellets || 1); i++) {
        const d = wp.pellets ? spread(inp.fy, inp.fp, wp.spread, Math.random) : dirOf(inp.fy, inp.fp), h = rayWorld(M, eye, d, 150);
        const e = [eye[0] + d[0] * h.t, eye[1] + d[1] * h.t, eye[2] + d[2] * h.t], rx = Math.cos(view.yaw) * 0.15, rz = -Math.sin(view.yaw) * 0.15;
        const gunAt = [eye[0] + d[0] * 0.6 + rx, eye[1] + d[1] * 0.6 - 0.15, eye[2] + d[2] * 0.6 + rz];
        if (wp.key !== 'pistol') tracer(gunAt, e);
      }
    }
  }
  let prevFireLocal = false, vflashT = 0;
  function tick() {
    lastTickAt = performance.now();
    const inp = sample();
    if (isServer) {
      const P = sim.players.get(me.id);
      prevPred.x = P.x; prevPred.y = P.y; prevPred.z = P.z;
      sim.input(P, [inp]);
      localFire(inp); prevFireLocal = !!(inp.b & 1);
      sim.step();
      for (const ev of sim.events.splice(0)) onEvent(ev, true);
      const fx = sim.fx.splice(0); fx.forEach(onFx);
      const s = sim.snapshot();
      applyScores(s);
      readMine(sim.mine(P));
      pred.x = P.x; pred.y = P.y; pred.z = P.z;
      for (const Q of sim.players.values()) {
        if (Q.id === me.id || !Q.conn) continue;
        o.send(Q.ship, 'u', ['s', s.k, s.P, s.O, s.up, fx, sim.mine(Q), s.left, s.sc]);
      }
      if (sim.over && sim.tick - sim.over.at === HZ * 8 && o.onOver) o.onOver(sim.over.standings.map(r => ({ ship: r[1], kills: r[2], deaths: r[3] })));
      // players whose link went away: keep their seat in the match for a while
      for (const Q of [...sim.players.values()]) if (!Q.conn && Q.gone && sim.tick - Q.gone > HZ * 20) { sim.remove(Q.id); rosterOut() }
      return;
    }
    if (!welcome) return;
    if (me.alive) {
      prevPred.x = pred.x; prevPred.y = pred.y; prevPred.z = pred.z;
      moveStep(M, pred, inp, DT);
      pending.push(inp); if (pending.length > 90) pending.shift();
    }
    localFire(inp); prevFireLocal = !!(inp.b & 1);
    const out = me.alive ? pending.slice(-4) : [inp];
    o.send(o.server, 'u', ['in', out.map(i => [i.seq, i.mx, i.mz, i.yaw, i.pitch, i.b, i.w, i.fy, i.fp, i.view])]);
  }
  function readMine(m) {
    const [ack, x, y, z, vy, g, hp, ar, cur, clip, ammo, own, busy, respawn, alive, id] = m;
    const was = me.alive, prevCur = me.cur;
    Object.assign(me, { ack, hp, ar, cur, clip, ammo, own, busy, respawn, alive: !!alive, id });
    if (!owned(want) || (cur !== prevCur && cur !== want && performance.now() - wantAt > 600)) { if (want !== cur) raise = 1; want = cur }
    if (isServer) return;
    if (!me.alive) { pred.x = x; pred.y = y; pred.z = z; pred.vy = 0; pred.g = true; pending = []; return }
    if (!was) { pred.x = prevPred.x = x; pred.y = prevPred.y = y; pred.z = prevPred.z = z; pred.vy = vy; pred.g = !!g; pending = pending.filter(i => i.seq > ack); smooth.x = smooth.y = smooth.z = 0; return }
    // replay what the server hasn't seen yet from its answer
    const before = [pred.x, pred.y, pred.z];
    pred.x = x; pred.y = y; pred.z = z; pred.vy = vy; pred.g = !!g;
    pending = pending.filter(i => i.seq > ack);
    for (const i of pending) moveStep(M, pred, i, DT);
    const ex = before[0] - pred.x, ey = before[1] - pred.y, ez = before[2] - pred.z;
    if (Math.hypot(ex, ey, ez) > 2) { smooth.x = smooth.y = smooth.z = 0 } else { smooth.x += ex; smooth.y += ey; smooth.z += ez }
  }
  if (isServer) { const P = sim.players.get(me.id); sim.spawn(P); readMine(sim.mine(P)); pred.x = P.x; pred.y = P.y; pred.z = P.z; view.yaw = P.yaw }
  let spawnedAt = -1;
  function applyScores(s) { scores = s.sc; timeLeft = s.left; pickUp = s.up }
  function nameOfId(id) { const sh = roster.get(id); return sh ? (sh === o.me ? 'You' : o.names(sh)) : '?' }
  function onEvent(ev, local) {
    if (ev[0] === 'kill') {
      const [, a, v, w, head] = ev;
      const self = v === me.id;
      const txt = a < 0 ? nameOfId(v) + ' fell' : a === v ? (self ? 'You caught your own blast' : nameOfId(v) + ' caught their own blast')
        : nameOfId(a) + ' › ' + (w >= 0 ? W[w].short : '') + (head ? ' · HEAD' : '') + ' › ' + nameOfId(v);
      feed.push({ txt, me: a === me.id || v === me.id, at: performance.now() }); if (feed.length > 6) feed.shift();
      if (v === me.id) { killer = a; play('die') }
      if (a === me.id && v !== me.id) toast(head ? 'HEADSHOT' : 'TAKEN DOWN: ' + nameOfId(v));
      if (local && isServer) for (const Q of sim.players.values()) if (Q.id !== me.id && Q.conn) o.send(Q.ship, 'r', ['ev', [ev]]);
    } else if (ev[0] === 'over') {
      overInfo = { why: ev[1], standings: ev[2] };
      if (local && isServer) for (const Q of sim.players.values()) if (Q.id !== me.id && Q.conn) o.send(Q.ship, 'r', ['ev', [ev]]);
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      showMenu(false);
    }
  }
  let killer = -1, toastT = 0;
  function toast(t) { H.toast.textContent = t; toastT = performance.now() + 1600 }
  function onFx(f) {
    const L = { x: view.x, y: view.y + EYE, z: view.z, yaw: view.yaw };
    if (f[0] === 't') {
      const [, sid, ox, oy, oz, ex, ey, ez, kind, w] = f, a = [ox / 100, oy / 100, oz / 100], b = [ex / 100, ey / 100, ez / 100];
      if (sid !== me.id) {
        const sh = drawn.get(sid); const from = sh ? [sh.x, sh.y + 1.45, sh.z] : a;
        if (w !== 0) tracer(from, b); play(W[w] ? W[w].snd : 'pistol', a, L);
      }
      if (kind === 1) puff(b, 0xa01818, 0.22);
      else if (kind !== 0 && kind !== 2) { puff(b, 0xbdb3a2, 0.18); decal(b, kind) }
    } else if (f[0] === 'b') { const p = [f[1] / 100, f[2] / 100, f[3] / 100]; boom(p); play('boom', p, L) }
    else if (f[0] === 'h') {
      const [, vid, aid, head] = f;
      if (aid === me.id && vid !== me.id) { H.hm.className = 'hm' + (head ? ' head' : ''); H.hm.style.opacity = 1; hmT = performance.now() + 180; play('hit') }
      if (vid === me.id) { vig = 0.8; play('hurt') }
    } else if (f[0] === 'p') { if (f[1] === me.id) { const k = M.pickups[f[2]]; toast(k[0] === 'armor' ? 'ARMOUR' : W.find(x => x.key === k[0]).name); play('pick') } else play('pick', M.pickups[f[2]].slice(1), L) }
    else if (f[0] === 'l') { if (f[1] !== me.id) { const sh = drawn.get(f[1]); play(f[2] === 0 ? 'launch' : 'throw', sh ? [sh.x, sh.y, sh.z] : null, L) } }
    else if (f[0] === 'm') play('beep');
  }
  let hmT = 0, vig = 0;

  // ---- messages from the page ----
  function receive(from, ch, m) {
    if (!Array.isArray(m) || stopped) return;
    if (isServer) {
      const P = sim.byShip(from);
      if (m[0] === 'hi') {
        const Q = sim.add(from); roster.set(Q.id, from);
        o.send(from, 'r', ['welcome', { id: Q.id, tick: sim.tick, opts: sim.opts, roster: [...roster] }]);
        rosterOut(); return;
      }
      if (!P) return;
      if (m[0] === 'in' && Array.isArray(m[1])) {
        const list = [];
        for (const a of m[1].slice(0, 6)) if (Array.isArray(a) && a.length >= 10 && a.every(Number.isFinite))
          list.push({ seq: a[0], mx: clamp(a[1], -1, 1), mz: clamp(a[2], -1, 1), yaw: a[3], pitch: a[4], b: a[5] | 0, w: a[6] | 0, fy: a[7], fp: a[8], view: a[9] });
        sim.input(P, list);
      } else if (m[0] === 'ping') o.send(from, 'u', ['pong', m[1]]);
      return;
    }
    if (from !== o.server) return;
    if (m[0] === 'welcome') {
      const w = m[1]; me.id = w.id; roster.clear(); for (const [id, sh] of w.roster) roster.set(id, sh); welcome = true; connected = true;
      opts = w.opts; return;
    }
    if (m[0] === 'roster') { roster.clear(); for (const [id, sh] of m[1]) roster.set(id, sh); for (const id of [...figures.keys()]) if (!roster.has(id)) dropFigure(id); return }
    if (m[0] === 'ev') { for (const ev of m[1]) onEvent(ev, false); return }
    if (m[0] === 's' && welcome) {
      const [, k, P, O, up, fx, mine, left, sc] = m;
      const now = performance.now(), est = k - now * HZ / 1000;
      off = off == null ? est : Math.max(est, off - 0.01);
      if (!snaps.length || k > snaps[snaps.length - 1].k) { snaps.push({ k, P, O }); if (snaps.length > 40) snaps.shift() }
      applyScores({ sc, left, up }); readMine(mine); lastSnapAt = now;
      for (const f of fx) onFx(f);
      if (pong == null || now - pingAt > 2000) { pingAt = now; o.send(o.server, 'u', ['ping', Math.round(now)]) }
    } else if (m[0] === 'pong') { pong = performance.now() - m[1] }
  }
  let opts = isServer ? sim.opts : {}, pong = null, pingAt = 0;
  function rosterOut() {
    const list = [...sim.players.values()].map(P => [P.id, P.ship]); roster.clear(); for (const [id, sh] of list) roster.set(id, sh);
    for (const Q of sim.players.values()) if (Q.id !== me.id && Q.conn) o.send(Q.ship, 'r', ['roster', list]);
  }
  function linkUp(ship) { if (!isServer && ship === o.server) o.send(o.server, 'r', ['hi', PROTO]) }
  function linkDown(ship) {
    if (isServer) { const P = sim.byShip(ship); if (P) { P.conn = false; P.gone = sim.tick } }
    else if (ship === o.server) connected = false;
  }
  function setPlayers(ships) {
    if (!isServer) return;
    for (const P of [...sim.players.values()]) if (P.ship !== o.me && !ships.includes(P.ship)) sim.remove(P.id);
    rosterOut();
  }

  // ---- drawing ----
  const drawn = new Map();       // id -> what we draw this frame
  function dropFigure(id) { const f = figures.get(id); if (f) { scene.remove(f.root); f.dispose(); figures.delete(id) } }
  function stateAt(rt) {
    // others, interpolated between the two snapshots around render tick rt
    const out = new Map();
    if (isServer) {
      for (const P of sim.players.values()) out.set(P.id, { x: P.x, y: P.y, z: P.z, yaw: P.yaw, pitch: P.pitch, alive: P.alive, aim: P.aim, firing: sim.tick - P.fired < 3, hurt: sim.tick - P.hurt < 6, cur: P.cur, conn: P.conn });
      return { players: out, objs: sim.objs.map(o => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, z: o.z, armed: o.stuck && sim.t >= o.arm })) };
    }
    if (!snaps.length) return { players: out, objs: [] };
    let a = snaps[0], b = snaps[snaps.length - 1];
    for (let i = 0; i < snaps.length - 1; i++) if (snaps[i].k <= rt && snaps[i + 1].k >= rt) { a = snaps[i]; b = snaps[i + 1]; break }
    if (rt > b.k) a = b;
    const t = b.k === a.k ? 1 : clamp((rt - a.k) / (b.k - a.k), 0, 1), A = new Map(a.P.map(p => [p[0], p]));
    for (const q of b.P) {
      const p = A.get(q[0]) || q, al = q[6] & 1;
      const pick = (!(p[6] & 1)) !== (!al) ? q : null;   // just died or respawned: no sliding
      const lp = (i) => pick ? q[i] / 100 : lerp(p[i], q[i], t) / 100;
      out.set(q[0], { x: lp(1), y: lp(2), z: lp(3), yaw: pick ? q[4] / 1000 : lerpAngle(p[4] / 1000, q[4] / 1000, t), pitch: q[5] / 1000, alive: !!al, aim: !!(q[6] & 2), firing: !!(q[6] & 4), hurt: !!(q[6] & 8), cur: q[7], conn: !!(q[6] & 16) });
    }
    const AO = new Map(a.O.map(x => [x[0], x]));
    const objs = b.O.map(q => { const p = AO.get(q[0]) || q; return { id: q[0], kind: q[1], x: lerp(p[2], q[2], t) / 100, y: lerp(p[3], q[3], t) / 100, z: lerp(p[4], q[4], t) / 100, armed: !!q[5] } });
    return { players: out, objs };
  }
  let lastFrame = performance.now(), raf = 0, frames = 0;
  function frame() {
    if (stopped) return;
    raf = requestAnimationFrame(frame);
    const now = performance.now(), dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now; frames++;
    const alpha = clamp((now - lastTickAt) / (DT * 1000), 0, 1);
    const st = stateAt(renderTick());
    drawn.clear(); for (const [id, s] of st.players) drawn.set(id, s);
    // our own view
    const decay = Math.exp(-dt * 10); smooth.x *= decay; smooth.y *= decay; smooth.z *= decay;
    view.x = lerp(prevPred.x, pred.x, alpha) + smooth.x; view.y = lerp(prevPred.y, pred.y, alpha) + smooth.y; view.z = lerp(prevPred.z, pred.z, alpha) + smooth.z;
    if (me.alive) drawn.set(me.id, Object.assign({}, drawn.get(me.id) || {}, { x: view.x, y: view.y, z: view.z, alive: true }));
    const aiming = (aimHeld || aimToggle) && me.alive;
    const zoomTo = aiming ? W[want].zoom : 1; zoomNow = lerp(zoomNow, zoomTo, 1 - Math.exp(-dt * 14));
    cam.fov = 70 / zoomNow; cam.updateProjectionMatrix();
    shake *= Math.exp(-dt * 6);
    let ey = EYE;
    if (!me.alive) { ey = 0.35; }
    cam.position.set(view.x + (Math.random() - 0.5) * shake * 0.2, view.y + ey + (Math.random() - 0.5) * shake * 0.2, view.z);
    cam.rotation.set(view.pitch + (me.alive ? 0 : 0.5), view.yaw, me.alive ? 0 : 0.6);
    // figures
    for (const [id, s] of drawn) {
      if (!roster.has(id) && !isServer) continue;
      if (id === me.id) { const f = figures.get(id); if (f) f.root.visible = false; continue }
      let f = figures.get(id); if (!f) { f = new Figure(id); figures.set(id, f); scene.add(f.root) }
      f.root.visible = s.conn !== false || !s.alive;
      s.light = zoneLight(s.x, s.y + 1, s.z); f.update(dt, s);
    }
    for (const id of [...figures.keys()]) if (!drawn.has(id)) dropFigure(id);
    // grenades and mines
    const seen = new Set();
    for (const ob of st.objs) {
      seen.add(ob.id); let m = objMeshes.get(ob.id);
      if (!m) { m = new THREE.Mesh(ob.kind === 0 ? merge([cbox(0.12, 0.12, 0.16, '#3c4a38')]) : gunGeo(5, true), new THREE.MeshBasicMaterial({ vertexColors: true })); objMeshes.set(ob.id, m); scene.add(m) }
      m.position.set(ob.x, ob.y, ob.z); if (ob.kind === 0) m.rotation.x += dt * 8;
      if (ob.kind === 1) m.material.color.setScalar(ob.armed && (now % 900) < 120 ? 2.2 : 1);
    }
    for (const [id, m] of objMeshes) if (!seen.has(id)) { scene.remove(m); m.geometry.dispose(); objMeshes.delete(id) }
    pickupMeshes.forEach((g, i) => { g.visible = !!(pickUp & (1 << i)); g.rotation.y += dt * 1.6; g.children[0].position.y = 0.45 + Math.sin(now / 400 + i) * 0.06 });
    // effects
    for (let i = tracers.length - 1; i >= 0; i--) { const t = tracers[i]; t.life -= dt; if (t.life <= 0) { fxg.remove(t.l); t.l.geometry.dispose(); t.l.material.dispose(); tracers.splice(i, 1) } }
    for (let i = puffs.length - 1; i >= 0; i--) { const p = puffs[i]; p.life -= dt; p.s.material.opacity = Math.max(0, p.life / p.max); p.s.scale.multiplyScalar(1 + dt * p.grow); if (p.life <= 0) { fxg.remove(p.s); p.s.material.dispose(); puffs.splice(i, 1) } }
    for (let i = booms.length - 1; i >= 0; i--) { const b = booms[i]; b.life -= dt; b.s.scale.setScalar(0.6 + (0.55 - b.life) * 7); b.s.material.opacity = Math.max(0, b.life / 0.55); if (b.life <= 0) { fxg.remove(b.s); b.s.geometry.dispose(); b.s.material.dispose(); booms.splice(i, 1) } }
    // first-person gun
    const showGun = me.alive && !(aiming && W[want].zoom >= 3 && zoomNow > 2.5);
    vgroup.visible = showGun;
    if (want !== vW) { vW = want; vgun.geometry.dispose(); vgun.geometry = gunGeo(want, true) }
    const moving = T.on ? Math.hypot(T.move.mx, T.move.mz) > 0.2 : ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown'].some(k => keys.has(k));
    bob += dt * (moving ? 9 : 0); recoil = Math.max(0, recoil - dt * 7); raise = Math.max(0, raise - dt * 3.5);
    const reloading = me.busy & 1;
    const bx = Math.sin(bob) * 0.012, by = Math.abs(Math.cos(bob)) * 0.012;
    vgroup.position.set(0.2 + bx + (aiming ? -0.1 : 0), -0.2 - by - raise * 0.25 - (reloading ? 0.12 : 0), -0.5 + recoil * 0.06);
    vgroup.rotation.set(recoil * 0.12 - (reloading ? 0.6 : 0), aiming ? 0.04 : 0.08, 0);
    vflashT -= dt; if (vflashT <= 0) vflash.visible = false; else { vflash.position.set(0, 0.02, -0.55); vflash.scale.setScalar(0.16) }
    vmat.color.setScalar(zoneLight(view.x, view.y + 1, view.z));
    // draw
    renderer.clear(); renderer.render(scene, cam); renderer.clearDepth(); if (vgroup.visible) renderer.render(vscene, vcam);
    hud(now, aiming);
  }
  raf = requestAnimationFrame(frame);

  // ---- HUD ----
  let hudKey = '';
  function hud(now, aiming) {
    const zoomed = aiming && W[want].zoom >= 3 && zoomNow > 2.5;
    H.scope.style.display = zoomed ? 'block' : 'none';
    H.box.style.display = aiming && !zoomed ? 'block' : 'none';
    const cx = 50 + (aiming ? view.ax * 50 : 0), cy = 50 - (aiming ? view.ay * 50 : 0);
    H.xh.style.left = H.hm.style.left = cx + '%'; H.xh.style.top = H.hm.style.top = cy + '%';
    H.xh.style.display = me.alive && !zoomed ? 'block' : 'none';
    if (now > hmT) H.hm.style.opacity = 0;
    vig = Math.max(0, vig - 0.02); H.vig.style.opacity = me.alive ? vig : 0.5;
    // who's under the crosshair
    let under = '';
    if (me.alive) {
      const [fy, fp] = aiming ? fireDir() : [view.yaw, view.pitch], d = dirOf(fy, fp), eye = [view.x, view.y + EYE, view.z], wall = rayWorld(M, eye, d, 60).t;
      let bt = wall;
      for (const [id, s] of drawn) { if (id === me.id || !s.alive) continue; const h = rayPlayer(eye, d, s.x, s.y, s.z, bt); if (h) { bt = h.t; under = nameOfId(id) } }
    }
    H.xh.classList.toggle('on', !!under);
    H.name.style.display = under ? 'block' : 'none'; if (under) H.name.textContent = under;
    H.toast.style.display = now < toastT ? 'block' : 'none';
    const wp = W[want], cur = me.cur === want;
    const ammoTxt = wp.mag ? (cur ? me.clip : '–') + ' / ' + (cur ? (me.ammo < 0 ? '∞' : me.ammo) : '–') : (cur ? me.ammo : '–');
    const mins = timeLeft < 0 ? '' : Math.floor(timeLeft / 60) + ':' + String(timeLeft % 60).padStart(2, '0');
    const mine = scores.find(s => s[0] === me.id), rank = mine ? 1 + scores.filter(s => s[1] > mine[1]).length : 0;
    const key = [me.hp, me.ar, ammoTxt, wp.name, mins, mine && mine[1], rank, scores.length, me.alive, me.respawn, killer, overInfo ? 1 : 0, connected, board, feed.length, feed.length && feed[0].at, me.busy].join('|');
    if (key !== hudKey) {
      hudKey = key;
      H.vit.querySelector('.hp i').style.width = clamp(me.hp, 0, 100) + '%'; H.vit.querySelector('.hpn').textContent = me.hp;
      H.vit.querySelector('.hp i').style.background = me.hp > 50 ? '#7fdc6a' : me.hp > 25 ? '#e0c040' : '#e05040';
      H.vit.querySelector('.ar i').style.width = clamp(me.ar, 0, 100) + '%'; H.vit.querySelector('.arn').textContent = me.ar;
      H.amm.innerHTML = ''; const b = el('b', null, ammoTxt); H.amm.append(b, el('span', null, wp.name + (me.busy & 1 ? ' · RELOADING' : '')));
      H.top.innerHTML = ''; if (mins) H.top.append(el('b', null, mins), el('br'));
      if (mine) H.top.append(document.createTextNode((rank === 1 ? '1ST' : rank === 2 ? '2ND' : rank === 3 ? '3RD' : rank + 'TH') + ' · ' + mine[1] + (opts.goal > 0 ? ' / ' + opts.goal : '') + ' KILLS'));
      H.mid.innerHTML = '';
      if (overInfo) {
        const win = overInfo.standings[0];
        H.mid.append(el('div', null, 'MATCH OVER'), el('small', null, win ? (win[1] === o.me ? 'You win' : o.names(win[1]) + ' wins') + ' with ' + win[2] + ' kills' : ''));
      } else if (!connected) H.mid.append(el('div', null, 'CONNECTION LOST'), el('small', null, 'Waiting for the match…'));
      else if (!me.alive && me.id >= 0 && welcome) H.mid.append(el('div', null, killer >= 0 && killer !== me.id ? 'TAKEN DOWN BY ' + nameOfId(killer).toUpperCase() : 'DOWN'), el('small', null, 'Back in ' + Math.max(1, me.respawn) + '…'));
      else if (!welcome) H.mid.append(el('div', null, 'JOINING…'));
      const showBoard = board || !!overInfo;
      H.board.className = 'board' + (showBoard ? ' on' : '');
      if (showBoard) {
        H.board.innerHTML = ''; H.board.append(el('h3', null, overInfo ? 'FINAL SCORES' : 'SCORES'));
        const t = el('table'), rows = overInfo ? overInfo.standings.map(r => [r[0], r[2], r[3]]) : scores.slice().sort((a, b) => b[1] - a[1] || a[2] - b[2]);
        const hdr = el('tr'); hdr.append(el('td', null, ''), el('td', 'n', 'K'), el('td', 'n', 'D')); t.append(hdr);
        for (const r of rows) { const tr = el('tr', r[0] === me.id ? 'me' : ''); const sw = el('td', null, '■ ' + nameOfId(r[0])); sw.style.color = r[0] === me.id ? '' : ACCENT[r[0] % 8]; tr.append(sw, el('td', 'n', String(r[1])), el('td', 'n', String(r[2]))); t.append(tr) }
        H.board.append(t);
        if (!overInfo && pong != null) H.board.append(el('div', null, 'PING ' + Math.round(pong) + ' MS'));
      }
      H.feed.innerHTML = ''; for (const f of feed) { const d = el('div', f.me ? 'me' : '', f.txt); H.feed.append(d) }
    }
    while (feed.length && now - feed[0].at > 7000) { feed.shift(); hudKey = '' }
  }

  function stop() {
    if (stopped) return; stopped = true;
    cancelAnimationFrame(raf); if (worker) worker.terminate(); if (timer) clearInterval(timer);
    ro.disconnect();
    removeEventListener('keydown', kd); removeEventListener('keyup', ku); removeEventListener('blur', blur); removeEventListener('mouseup', mu); removeEventListener('mousemove', mm);
    document.removeEventListener('pointerlockchange', plc);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    renderer.dispose(); scene.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) { if (x.material.map) x.material.map.dispose(); x.material.dispose() } });
    root.remove();
  }
  return {
    receive, linkUp, linkDown, setPlayers, stop,
    get over() { return overInfo },
    // for the test harness
    debug: {
      sim, me, view, pred, drawn, roster, frames: () => frames,
      input(x) { if (x.yaw != null) view.yaw = x.yaw; if (x.pitch != null) view.pitch = x.pitch; keys.clear(); for (const k of x.keys || []) keys.add(k); if (x.fire) { fireLatch = true } fireHeld = !!x.hold; if (x.w != null) pick(x.w) },
      settings,
      menu(on) { showMenu(on) },
      aim(on) { aimToggle = !!on; if (!on) view.ax = view.ay = 0 },
      look(dx, dy) { lookBy(dx, dy) },
    },
  };
}
