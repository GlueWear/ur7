::  ou7 -- spy shooter rooms for up to eight players.
::
::  Every ship has one room.  This agent keeps ours (who holds which seat,
::  the match in progress), mirrors rooms we follow on other ships, carries
::  page-to-page messages between ships, and serves the page and the game.
::  The game runs in the players' browsers over WebRTC; ships only carry the
::  setup.
::
::  Seated pages send a %here every 30s.  A seat that goes quiet for
::  seat-timeout is freed by a sweep that only runs while someone is seated.
::
/-  ou7
/+  default-agent, dbug, server
|%
+$  versioned-state
  $%  state-0
  ==
+$  state-0
  $:  %0
      rooms=(map gid:ou7 room:ou7)              ::  hosted here: our one room
      seen=(map [gid:ou7 @p] @da)               ::  last heartbeat per seat
      sweep=(unit @da)                          ::  idle sweep, when armed
      mirror=(map gid:ou7 room:ou7)             ::  followed elsewhere
      invites=(map gid:ou7 @p)                  ::  gid -> host
  ==
+$  card  card:agent:gall
::
++  max-slots  8
++  max-body  16.384                            ::  a WebRTC offer is a few KB
++  max-invites  16
++  seat-timeout  ~s90                          ::  pages beat every ~s30
++  sweep-every  ~s30
::
::  Noltbook plugin manifest.  "media" gives the frame same-origin access
::  (needed to reach this agent) and fullscreen; "pointer-lock" asks for
::  mouse look.
::
++  manifest
  ^-  @t
  '{"noltbookVersion":"365K","version":"0.1.0","title":"OU7","summary":"Spy shooter for up to eight players. One map: the Embassy.","permissions":["media","pointer-lock"],"launch":{"href":"/apps/ou7","target":"embedded","width":1000,"height":720,"media":true,"pointerLock":true},"artifact":{"label":"OU7","href":"/apps/ou7","width":680,"height":560,"media":true,"pointerLock":true},"actions":[{"id":"open","kind":"open","label":"Play OU7","description":"Open your OU7 room.","href":"/apps/ou7","target":"embedded","width":1000,"height":720,"media":true,"pointerLock":true}]}'
::
++  gid-ok
  |=  =gid:ou7
  ^-  ?
  ?&  (gth (met 3 gid) 0)
      (lte (met 3 gid) 64)                      ::  a ship name; comets run to 56
      ((sane %ta) gid)
  ==
::
::  One room per ship, filed under the ship's name without the sig.  A note
::  artifact or a Glurff spot only needs to name the host.
::
++  main
  |=  who=@p
  ^-  gid:ou7
  (crip (slag 1 (scow %p who)))
::
++  fresh
  |=  [host=@p now=@da]
  ^-  room:ou7
  [host ~ ~ now]
::
++  msg-gid
  |=  =msg:ou7
  ^-  gid:ou7
  ?-  -.msg
    %invite   gid.msg
    %decline  gid.msg
    %join     gid.msg
    %leave    gid.msg
    %start    gid.msg
    %end      gid.msg
    %here     gid.msg
    %refuse   gid.msg
    %relay    gid.msg
  ==
::
::  room rules, shared by our own pokes and other ships'
::
++  seated
  |=  [r=room:ou7 who=@p]
  ^-  ?
  !=(~ (find ~[who] slots.r))
::
::  a seat taken during a match joins the match
::
++  join
  |=  [r=room:ou7 who=@p]
  ^-  (each room:ou7 @t)
  ?:  (seated r who)  [%& r]
  ?:  (gte (lent slots.r) max-slots)  [%| 'the room is full']
  =/  m=(unit match:ou7)
    ?~  match.r  ~
    ?:  !=(~ (find ~[who] players.u.match.r))  match.r
    `u.match.r(players (snoc players.u.match.r who))
  [%& [host.r (snoc slots.r who) m created.r]]
::
::  take a ship out of the room; a match without its server is over
::
++  drop
  |=  [r=room:ou7 who=@p]
  ^-  room:ou7
  =/  left-slots  (skip slots.r |=(s=@p =(s who)))
  =/  m  match.r
  ?~  m  [host.r left-slots ~ created.r]
  =/  players  (skip players.u.m |=(s=@p =(s who)))
  ?:  |(=(server.u.m who) ?=(~ players))
    [host.r left-slots ~ created.r]
  [host.r left-slots `u.m(players players) created.r]
::
++  begin
  |=  [r=room:ou7 who=@p id=@t now=@da]
  ^-  (each room:ou7 @t)
  ?.  (seated r who)  [%| 'take a seat first']
  ?^  match.r  [%| 'a match is already on']
  [%& [host.r slots.r `[id who slots.r now] created.r]]
::
::  the room's host or any player in the match may end it
::
++  finish
  |=  [r=room:ou7 who=@p id=@t]
  ^-  room:ou7
  =/  m  match.r
  ?~  m  r
  ?.  =(id id.u.m)  r
  ?.  |(=(who host.r) !=(~ (find ~[who] players.u.m)))  r
  [host.r slots.r ~ created.r]
::
::  idle seats
::
++  any-seated
  |=  rooms=(map gid:ou7 room:ou7)
  ^-  ?
  %-  ~(any by rooms)
  |=(r=room:ou7 ?=(^ slots.r))
::
++  arm
  |=  now=@da
  ^-  [(list card) (unit @da)]
  =/  at  (add now sweep-every)
  [~[[%pass /sweep %arvo %b %wait at]] `at]
::
::  heartbeats for exactly the seated ships; a seat with none yet starts
::  its clock now, so nobody is evicted without a full timeout
::
++  prune
  |=  [now=@da rooms=(map gid:ou7 room:ou7) seen=(map [gid:ou7 @p] @da)]
  ^-  (map [gid:ou7 @p] @da)
  %-  ~(rep by rooms)
  |=  [[g=gid:ou7 r=room:ou7] acc=(map [gid:ou7 @p] @da)]
  %-  ~(gas by acc)
  %+  turn  slots.r
  |=  w=@p
  [[g w] (fall (~(get by seen) [g w]) now)]
::
++  evict
  |=  [now=@da seen=(map [gid:ou7 @p] @da) =gid:ou7 r=room:ou7]
  ^-  room:ou7
  =/  quiet=(list @p)
    %+  skim  slots.r
    |=  w=@p
    =/  last  (~(get by seen) [gid w])
    ?~  last  |
    (gth (sub now u.last) seat-timeout)
  |-  ^-  room:ou7
  ?~  quiet  r
  $(quiet t.quiet, r (drop r i.quiet))
::
::  json for our own frontend
::
++  room-json
  |=  [=gid:ou7 r=room:ou7]
  ^-  json
  =/  ships  |=(l=(list @p) ^-(json [%a (turn l |=(w=@p ^-(json s+(scot %p w))))]))
  %-  pairs:enjs:format
  :~  ['gid' s+gid]
      ['host' s+(scot %p host.r)]
      ['slots' (ships slots.r)]
      :-  'match'
      ?~  match.r  ~
      %-  pairs:enjs:format
      :~  ['id' s+id.u.match.r]
          ['server' s+(scot %p server.u.match.r)]
          ['players' (ships players.u.match.r)]
          ['started' (time:enjs:format started.u.match.r)]
      ==
      ['created' (time:enjs:format created.r)]
  ==
::
++  fact
  |=  jon=json
  ^-  card
  [%give %fact ~[/updates] %json !>(jon)]
::
++  give-room
  |=  [=gid:ou7 r=room:ou7]
  ^-  card
  (fact (frond:enjs:format 'room' (room-json gid r)))
::
++  give-gone
  |=  =gid:ou7
  ^-  card
  (fact (frond:enjs:format 'gone' s+gid))
::
++  give-note
  |=  [=gid:ou7 text=@t]
  ^-  card
  %-  fact
  %+  frond:enjs:format  'note'
  (pairs:enjs:format ~[['gid' s+gid] ['text' s+text]])
::
++  give-invite
  |=  [=gid:ou7 host=@p]
  ^-  card
  %-  fact
  %+  frond:enjs:format  'invite'
  (pairs:enjs:format ~[['gid' s+gid] ['host' s+(scot %p host)]])
::
++  give-relay
  |=  [=gid:ou7 from=@p body=@t]
  ^-  card
  %-  fact
  %+  frond:enjs:format  'relay'
  %-  pairs:enjs:format
  ~[['gid' s+gid] ['from' s+(scot %p from)] ['body' s+body]]
::
::  our room changed: tell followers and our own pages
::
++  publish
  |=  [=gid:ou7 r=room:ou7]
  ^-  (list card)
  :~  [%give %fact ~[[%room gid ~]] %ou7-update !>(`update:ou7`[%room gid r])]
      (give-room gid r)
  ==
::
::  wire /msg/<gid>/<tag>: on-agent reads the tag to tell a failed join or
::  invite (worth reporting) from a dropped relay (not).
::
++  send
  |=  [who=@p =msg:ou7]
  ^-  card
  :*  %pass  [%msg (msg-gid msg) -.msg ~]
      %agent  [who %ou7]
      %poke  %ou7-msg  !>(msg)
  ==
::
++  follow-wire
  |=  [=gid:ou7 host=@p]
  ^-  wire
  [%room gid (scot %p host) ~]
::
::  watch a remote room unless we already do (a second watch on the same
::  wire would crash)
::
++  follow
  |=  [=bowl:gall mirror=(map gid:ou7 room:ou7) =gid:ou7 host=@p]
  ^-  (list card)
  ?:  (~(has by mirror) gid)  ~
  ?:  (~(has by wex.bowl) [(follow-wire gid host) host %ou7])  ~
  ~[[%pass (follow-wire gid host) %agent [host %ou7] %watch [%room gid ~]]]
::
::  files served from this desk, with how to send them.  The game and
::  three.js are named with a version in the query string, so they cache
::  for good.
::
++  asset
  |=  pax=tape
  ^-  (unit [=path type=@t kind=?(%text %wain) cache=?])
  ?:  =(pax "/apps/ou7/three.js")
    `[/lib/ou7/three/js 'application/javascript' %text %.y]
  ?:  =(pax "/apps/ou7/game.js")
    `[/lib/ou7/game/js 'application/javascript' %text %.y]
  ?:  =(pax "/apps/ou7/licenses.txt")
    `[/lib/ou7/licenses/txt 'text/plain; charset=utf-8' %wain %.n]
  ~
--
::
%-  agent:dbug
=|  state-0
=*  state  -
^-  agent:gall
|_  =bowl:gall
+*  this  .
    def   ~(. (default-agent this %|) bowl)
::
++  on-init
  ^-  (quip card _this)
  :_  this(rooms (~(put by rooms) (main our.bowl) (fresh our.bowl now.bowl)))
  ~[[%pass /eyre-bind %arvo %e %connect [~ /apps/ou7] %ou7]]
::
++  on-save  !>(state)
::
++  on-load
  |=  old=vase
  ^-  (quip card _this)
  =/  prev  !<(versioned-state old)
  ?>  ?=(%0 -.prev)
  =.  state  prev
  =/  g  (main our.bowl)
  =?  rooms  !(~(has by rooms) g)  (~(put by rooms) g (fresh our.bowl now.bowl))
  ::  (re)start the sweep if anyone is seated; a timer from before the
  ::  reload still fires, but the check on wake ignores it
  ?.  (any-seated rooms)  `this(sweep ~)
  =^  cards  sweep  (arm now.bowl)
  [cards this]
::
++  on-poke
  |=  [=mark =vase]
  ^-  (quip card _this)
  ?+    mark  (on-poke:def mark vase)
      %ou7-action
    ?>  =(src.bowl our.bowl)
    =/  act  !<(action:ou7 vase)
    ?-    -.act
        %host
      ::  make sure our one room is there; .gid is ignored
      =/  g  (main our.bowl)
      =/  r  (~(get by rooms) g)
      ?^  r  [~[(give-room g u.r)] this]
      =/  new=room:ou7  (fresh our.bowl now.bowl)
      :_  this(rooms (~(put by rooms) g new))
      (publish g new)
    ::
        %invite
      ?.  (~(has by rooms) gid.act)  `this
      ?:  =(who.act our.bowl)  `this
      [~[(send who.act [%invite gid.act])] this]
    ::
        %follow
      ?:  =(host.act our.bowl)
        =/  r  (~(get by rooms) gid.act)
        ?~  r  [~[(give-gone gid.act)] this]
        [~[(give-room gid.act u.r)] this]
      ?>  (gid-ok gid.act)
      =/  m  (~(get by mirror) gid.act)
      ?^  m  [~[(give-room gid.act u.m)] this]
      [(follow bowl mirror gid.act host.act) this]
    ::
        %join
      ?.  =(host.act our.bowl)
        ?>  (gid-ok gid.act)
        ::  taking a seat answers the invite
        :_  this(invites (~(del by invites) gid.act))
        %+  snoc  (follow bowl mirror gid.act host.act)
        (send host.act [%join gid.act])
      =/  r  (~(get by rooms) gid.act)
      ?~  r  [~[(give-note gid.act 'no such room')] this]
      =/  res  (join u.r our.bowl)
      ?:  ?=(%| -.res)  [~[(give-note gid.act p.res)] this]
      =.  rooms  (~(put by rooms) gid.act p.res)
      =.  seen  (~(put by seen) [gid.act our.bowl] now.bowl)
      =^  more  sweep  ?^(sweep [~ sweep] (arm now.bowl))
      [(weld (publish gid.act p.res) more) this]
    ::
        %leave
      ?.  =(host.act our.bowl)
        [~[(send host.act [%leave gid.act])] this]
      =/  r  (~(get by rooms) gid.act)
      ?~  r  `this
      =/  new  (drop u.r our.bowl)
      :_  this(rooms (~(put by rooms) gid.act new))
      (publish gid.act new)
    ::
        %start
      ?.  =(host.act our.bowl)
        [~[(send host.act [%start gid.act])] this]
      =/  r  (~(get by rooms) gid.act)
      ?~  r  `this
      =/  res  (begin u.r our.bowl (scot %uv (sham eny.bowl gid.act)) now.bowl)
      ?:  ?=(%| -.res)  [~[(give-note gid.act p.res)] this]
      :_  this(rooms (~(put by rooms) gid.act p.res))
      (publish gid.act p.res)
    ::
        %end
      ?.  =(host.act our.bowl)
        [~[(send host.act [%end gid.act id.act])] this]
      =/  r  (~(get by rooms) gid.act)
      ?~  r  `this
      =/  new  (finish u.r our.bowl id.act)
      ?:  =(new u.r)  `this
      :_  this(rooms (~(put by rooms) gid.act new))
      (publish gid.act new)
    ::
        %here
      ?.  =(host.act our.bowl)
        [~[(send host.act [%here gid.act])] this]
      =/  r  (~(get by rooms) gid.act)
      ?~  r  `this
      ?.  (seated u.r our.bowl)  `this
      `this(seen (~(put by seen) [gid.act our.bowl] now.bowl))
    ::
        %dismiss
      =/  host  (~(get by invites) gid.act)
      =/  from=(unit @p)
        =/  m  (~(get by mirror) gid.act)
        ?~(m ~ `host.u.m)
      =/  cards=(list card)
        ;:  weld
          ?~(host ~ ~[(send u.host [%decline gid.act])])
          ?~(from ~ ~[[%pass (follow-wire gid.act u.from) %agent [u.from %ou7] %leave ~]])
          ~[(give-gone gid.act)]
        ==
      :-  cards
      this(invites (~(del by invites) gid.act), mirror (~(del by mirror) gid.act))
    ::
        %relay
      ?.  (lte (met 3 body.act) max-body)  `this
      ?:  =(to.act our.bowl)
        [~[(give-relay gid.act our.bowl body.act)] this]
      [~[(send to.act [%relay gid.act body.act])] this]
    ==
  ::
      %ou7-msg
    =/  =msg:ou7  !<(msg:ou7 vase)
    =/  who=@p  src.bowl
    =/  =gid:ou7  (msg-gid msg)
    ?-    -.msg
        %invite
      ?.  (gid-ok gid)  `this
      ?:  |((~(has by invites) gid) (~(has by rooms) gid))  `this
      ?:  (gte ~(wyt by invites) max-invites)  `this
      :_  this(invites (~(put by invites) gid who))
      [(give-invite gid who) (follow bowl mirror gid who)]
    ::
        %decline
      ?.  (~(has by rooms) gid)  `this
      [~[(give-note gid (crip "{(scow %p who)} declined"))] this]
    ::
        %join
      =/  r  (~(get by rooms) gid)
      ?~  r  [~[(send who [%refuse gid 'no such room'])] this]
      =/  res  (join u.r who)
      ?:  ?=(%| -.res)  [~[(send who [%refuse gid p.res])] this]
      =.  rooms  (~(put by rooms) gid p.res)
      =.  seen  (~(put by seen) [gid who] now.bowl)
      =^  more  sweep  ?^(sweep [~ sweep] (arm now.bowl))
      [(weld (publish gid p.res) more) this]
    ::
        %leave
      =/  r  (~(get by rooms) gid)
      ?~  r  `this
      =/  new  (drop u.r who)
      ?:  =(new u.r)  `this
      :_  this(rooms (~(put by rooms) gid new))
      (publish gid new)
    ::
        %start
      =/  r  (~(get by rooms) gid)
      ?~  r  `this
      =/  res  (begin u.r who (scot %uv (sham eny.bowl gid)) now.bowl)
      ?:  ?=(%| -.res)  [~[(send who [%refuse gid p.res])] this]
      :_  this(rooms (~(put by rooms) gid p.res))
      (publish gid p.res)
    ::
        %end
      =/  r  (~(get by rooms) gid)
      ?~  r  `this
      =/  new  (finish u.r who id.msg)
      ?:  =(new u.r)  `this
      :_  this(rooms (~(put by rooms) gid new))
      (publish gid new)
    ::
        %here
      =/  r  (~(get by rooms) gid)
      ?~  r  `this
      ?.  (seated u.r who)  `this
      `this(seen (~(put by seen) [gid who] now.bowl))
    ::
        %refuse
      =/  m  (~(get by mirror) gid)
      ?:  &(?=(^ m) !=(host.u.m who))  `this
      [~[(give-note gid why.msg)] this]
    ::
        %relay
      ?.  (lte (met 3 body.msg) max-body)  `this
      ?.  ?|  (~(has by rooms) gid)
              (~(has by mirror) gid)
              (~(has by invites) gid)
          ==
        `this
      [~[(give-relay gid who body.msg)] this]
    ==
  ::
      %handle-http-request
    =+  !<([eyre-id=@ta =inbound-request:eyre] vase)
    ?.  authenticated.inbound-request
      :_  this
      %+  give-simple-payload:app:server  eyre-id
      (login-redirect:gen:server request.inbound-request)
    =/  url=tape  (trip url.request.inbound-request)
    =/  pax=tape
      =/  q  (find "?" url)
      ?~(q url (scag u.q url))
    ?:  =(pax "/apps/ou7/noltbook.json")
      :_  this
      %+  give-simple-payload:app:server  eyre-id
      :-  [200 ~[['content-type' 'application/json'] ['cache-control' 'no-store']]]
      `(as-octs:mimes:html manifest)
    =/  base=path  ~[(scot %p our.bowl) q.byk.bowl (scot %da now.bowl)]
    =/  file  (asset pax)
    =/  cc=@t
      ?:  &(?=(^ file) cache.u.file)  'public, max-age=31536000, immutable'
      'no-store'
    =/  body=octs
      ?~  file
        (as-octs:mimes:html .^(@ %cx (weld base /lib/ou7/index/html)))
      ?-  kind.u.file
        %text  (as-octs:mimes:html .^(@ %cx (weld base path.u.file)))
        %wain  (as-octs:mimes:html (of-wain:format .^(wain %cx (weld base path.u.file))))
      ==
    =/  type=@t  ?~(file 'text/html; charset=utf-8' type.u.file)
    :_  this
    %+  give-simple-payload:app:server  eyre-id
    :-  [200 ~[['content-type' type] ['cache-control' cc]]]
    `body
  ==
::
++  on-watch
  |=  =path
  ^-  (quip card _this)
  ?+    path  (on-watch:def path)
      [%http-response *]  `this
  ::
      [%updates ~]
    ?>  =(src.bowl our.bowl)
    =/  inv=(list json)
      %+  turn  ~(tap by invites)
      |=  [g=gid:ou7 h=@p]
      (pairs:enjs:format ~[['gid' s+g] ['host' s+(scot %p h)]])
    :_  this
    :~  :*  %give  %fact  ~  %json
            !>  ^-  json
            %-  pairs:enjs:format
            :~  ['our' s+(scot %p our.bowl)]
                ['rooms' a+(turn ~(tap by (~(uni by mirror) rooms)) room-json)]
                ['invites' a+inv]
            ==
        ==
    ==
  ::
      [%room @ ~]
    ::  anyone holding the gid may follow; an unknown gid nacks the watch
    =/  g=gid:ou7  i.t.path
    =/  r  (~(get by rooms) g)
    ?~  r  ~|(%no-such-room !!)
    :_(this ~[[%give %fact ~ %ou7-update !>(`update:ou7`[%room g u.r])]])
  ==
::
++  on-peek
  |=  =path
  ^-  (unit (unit cage))
  ?+  path  (on-peek:def path)
      [%x %rooms ~]
    ``json+!>(`json`a+(turn ~(tap by (~(uni by mirror) rooms)) room-json))
  ==
::
++  on-agent
  |=  [=wire =sign:agent:gall]
  ^-  (quip card _this)
  ?+    wire  (on-agent:def wire sign)
      [%msg @ @ ~]
    ?.  ?=(%poke-ack -.sign)  `this
    ?~  p.sign  `this
    ::  a failed join or invite is worth a line; a dropped relay is not
    ?.  ?=(?(%join %invite) i.t.t.wire)  `this
    [~[(give-note i.t.wire 'their ship refused -- is %ou7 installed there?')] this]
  ::
      [%room @ @ ~]
    =/  =gid:ou7  i.t.wire
    =/  host=@p  (slav %p i.t.t.wire)
    ?-    -.sign
        %poke-ack  `this
    ::
        %watch-ack
      ?~  p.sign  `this
      ::  no such room on its host
      :_  this(mirror (~(del by mirror) gid), invites (~(del by invites) gid))
      ~[(give-gone gid)]
    ::
        %kick
      ?.  |((~(has by mirror) gid) (~(has by invites) gid))  `this
      [~[[%pass wire %agent [host %ou7] %watch [%room gid ~]]] this]
    ::
        %fact
      ?.  =(%ou7-update p.cage.sign)  `this
      =/  upd  !<(update:ou7 q.cage.sign)
      ?.  &(=(gid.upd gid) =(host.room.upd host))  `this
      :_  this(mirror (~(put by mirror) gid room.upd))
      ~[(give-room gid room.upd)]
    ==
  ==
::
++  on-arvo
  |=  [=wire =sign-arvo]
  ^-  (quip card _this)
  ?+    wire  (on-arvo:def wire sign-arvo)
      [%eyre-bind ~]  `this
  ::
      [%sweep ~]
    ::  only the latest timer counts; one left over from a reload is ignored.
    ::  test a copy: narrowing sweep itself would forbid resetting it to ~
    =/  due=(unit @da)  sweep
    ?.  ?&(?=(^ due) (gte now.bowl u.due))  `this
    =.  sweep  ~
    =.  seen  (prune now.bowl rooms seen)
    =/  changed=(list [gid:ou7 room:ou7])
      %+  murn  ~(tap by rooms)
      |=  [g=gid:ou7 r=room:ou7]
      ^-  (unit [gid:ou7 room:ou7])
      =/  n  (evict now.bowl seen g r)
      ?:(=(n r) ~ `[g n])
    =.  rooms  (~(gas by rooms) changed)
    =.  seen  (prune now.bowl rooms seen)
    =/  cards=(list card)  (zing (turn changed publish))
    ?.  (any-seated rooms)  [cards this]
    =^  more  sweep  (arm now.bowl)
    [(weld cards more) this]
  ==
::
++  on-leave  on-leave:def
++  on-fail   on-fail:def
--
