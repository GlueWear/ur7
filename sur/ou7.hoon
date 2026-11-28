::  sur/ou7 -- rooms, seats and the ship-to-ship vocabulary for %ou7.
::
::  Every ship has one room, filed under its own name without the sig.
::  The room's host decides who holds its eight seats (first come, first
::  served) and records the match a seated player starts.  The game runs in
::  the players' browsers: the starter's browser runs the match and the
::  others connect to it over WebRTC.  Ships carry only the setup.
::
::  Unlike Doom, OU7 takes players in the middle of a match: a seat taken
::  while a match is on joins that match.
::
|%
+$  gid  @t
::
+$  match
  $:  id=@t
      server=@p                                 ::  whose browser runs it
      players=(list @p)                         ::  grows as ships join
      started=@da
  ==
::
+$  room
  $:  host=@p
      slots=(list @p)                           ::  join order, at most 8
      match=(unit match)                        ::  set while one is running
      created=@da
  ==
::
::  action: from our own frontend
::
+$  action
  $%  [%host =gid]                              ::  make sure our room exists
      [%invite =gid who=@p]                     ::  host: tell a ship about it
      [%follow =gid host=@p]                    ::  see seats and match
      [%join =gid host=@p]                      ::  take a seat
      [%leave =gid host=@p]                     ::  give it up
      [%start =gid host=@p]                     ::  seated: start a match
      [%end =gid host=@p id=@t]                 ::  a player: match is over
      [%here =gid host=@p]                      ::  still at the room
      [%dismiss =gid]                           ::  forget a room or invite
      [%relay =gid to=@p body=@t]               ::  to a page on another ship
  ==
::
::  msg: ship to ship
::
+$  msg
  $%  [%invite =gid]                            ::  host -> invitee
      [%decline =gid]                           ::  invitee -> host
      [%join =gid]                              ::  -> host
      [%leave =gid]                             ::  -> host
      [%start =gid]                             ::  -> host
      [%end =gid id=@t]                         ::  -> host
      [%here =gid]                              ::  -> host, heartbeat
      [%refuse =gid why=@t]                     ::  host -> asker
      [%relay =gid body=@t]                     ::  page to page
  ==
::
::  update: host -> followers, on /room/<gid>
::
+$  update
  $%  [%room =gid =room]
  ==
--
