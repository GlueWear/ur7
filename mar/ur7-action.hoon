::  mar/ur7-action -- frontend pokes, parsed from JSON.
::
::    {"host":{"gid":"sampel-palnet"}}
::    {"invite":{"gid":"sampel-palnet","who":"~zod"}}
::    {"follow":{"gid":"sampel-palnet","host":"~sampel-palnet"}}
::    {"join":{"gid":"sampel-palnet","host":"~sampel-palnet"}}
::    {"leave":{"gid":"sampel-palnet","host":"~sampel-palnet"}}
::    {"start":{"gid":"sampel-palnet","host":"~sampel-palnet"}}
::    {"end":{"gid":"sampel-palnet","host":"~sampel-palnet","id":"0v1.abc"}}
::    {"here":{"gid":"sampel-palnet","host":"~sampel-palnet"}}
::    {"dismiss":{"gid":"sampel-palnet"}}
::    {"relay":{"gid":"sampel-palnet","to":"~zod","body":"{...}"}}
::
/-  ur7
|_  act=action:ur7
++  grab
  |%
  ++  noun  action:ur7
  ++  json
    |=  jon=^json
    ^-  action:ur7
    =,  dejs:format
    %.  jon
    %-  of
    :~  [%host (ot ~[gid+so])]
        [%invite (ot ~[gid+so who+(se %p)])]
        [%follow (ot ~[gid+so host+(se %p)])]
        [%join (ot ~[gid+so host+(se %p)])]
        [%leave (ot ~[gid+so host+(se %p)])]
        [%start (ot ~[gid+so host+(se %p)])]
        [%end (ot ~[gid+so host+(se %p) id+so])]
        [%here (ot ~[gid+so host+(se %p)])]
        [%dismiss (ot ~[gid+so])]
        [%relay (ot ~[gid+so to+(se %p) body+so])]
    ==
  --
++  grow
  |%
  ++  noun  act
  --
++  grad  %noun
--
