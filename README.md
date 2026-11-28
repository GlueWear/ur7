# OU7

A first-person spy shooter for up to eight players, run on Urbit.

There's one map, the Embassy, on four levels around an open courtyard:

- the ground floor: the courtyard with its fountain, a ballroom with an upstairs
  gallery, offices, a security room, a kitchen and the lobby;
- upstairs: a library and more offices, with balconies over the courtyard;
- the rooftop;
- the basement vault under the courtyard.

Every ship has one room. Invite your friends, start a match when you're ready,
and anyone can join in the middle of one. It plays on its own page, inside
Noltbook notes, and in Glurff.

## Install

```
|install ~nolset %ur7
```

Then open **OU7** from your home screen, or go to `/apps/ur7` on your ship.
The app is called OU7; its desk and agent are named `%ur7`.

## Play

- **Your room** opens your room. Take a seat and invite ships by @p. Any
  seated player can **Start match**, and you can start alone to look around.
- A seat taken during a match joins that match. **Leave** gives the seat up.
  **End match** ends it for everyone.
- Whoever starts the match picks its options:
  - **Kills to win:** 10, 15, 25 or none.
  - **Time limit:** 5, 10 or 15 minutes, or none.
  - **Weapons:** all, or pistols only.
  - **One-shot kills:** on or off.
- When the match ends, everyone sees the final scores. The room keeps the last
  match's results.

**Weapons:** silenced pistol (you always have it, with unlimited ammo), SMG,
shotgun, scoped rifle, grenade launcher and proximity mines. Armour pickups give
full armour, which takes damage before your health does. Headshots do double
damage. Pickups come back after 20 seconds (armour after 30).

**Aiming:** hold the right mouse button or Shift to aim. In aim mode you move
slower, your shots spread less, the view zooms in (4× with the rifle), and the
crosshair moves inside a box: the view turns when it reaches the edge.
Auto-aim, on by default, nudges ordinary shots onto a target near the
crosshair. It can be turned off in the menu.

**Keys:**

| Action | Keys |
| --- | --- |
| Move | WASD |
| Look | Mouse (click to capture it) |
| Fire | Click |
| Aim | Hold right button or Shift |
| Reload | R |
| Switch weapon | Q, mouse wheel, or 1–6 |
| Scores | Tab |
| Menu | Esc |

The menu has look speed, volume, invert look, auto-aim, chunky pixels and touch
controls.

**Touch:** your left thumb moves and your right thumb looks. There are FIRE,
AIM, RELOAD and WEAPON buttons; dragging from FIRE turns while you shoot.

## How it works

- `app/ur7.hoon` keeps your room: who holds the eight seats and the match in
  progress. Other ships follow it on `/room/<gid>`, and it carries page-to-page
  messages (`%relay`) between ships.
  - A seat that sends no heartbeat for 90 seconds is freed.
  - A room is filed under its host's name without the sig, so a note artifact or
    a Glurff spot only needs to name the host.
- The match runs in the browser of whoever pressed Start. It steps the rules 30
  times a second, from a worker timer so a hidden tab keeps going. Every step,
  it sends each player a snapshot.
- Every other player's browser opens a WebRTC connection to it, with two data
  channels:
  - `u` (unordered, never resent) carries inputs and snapshots;
  - `r` (reliable) carries joins, kills and the end of the match.

  Ships only carry the connection setup.
- Your own movement is predicted locally and corrected by the snapshots. Other
  players are drawn about 100 ms in the past and smoothed between snapshots.
- Shots are checked against where the shooter saw their targets: the match
  rewinds up to 0.6 s.
- If the browser running the match closes, the match is over. Anyone else can
  drop out and come back. A Noltbook frame that is rebuilt rejoins as the same
  player.
- `lib/ur7/game.js` is the whole game:
  - the map, as axis-aligned boxes;
  - movement and collision;
  - the match rules;
  - the netcode;
  - the renderer, HUD, touch controls and sounds.

  Textures are drawn into canvases and sounds are synthesized, so the desk has
  no art or audio files.
- `lib/ur7/index.html` is the page: rooms, seats, options, WebRTC and the
  Noltbook bridge.
- `game.js` and `three.js` are cached for good under a version in their URL.
  `VERSION` in `index.html` must change with every release.

Built for `[%zuse 408]`.

## Licence

MIT for OU7's own code; see [LICENSE](LICENSE). three.js (`lib/ur7/three.js`)
keeps its own MIT notice, in `lib/ur7/licenses.txt`.
