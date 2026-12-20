"""Check the 85 LSCR shake cues and the two supplied clients' timing/axis tables.

Read-only. No client execution or engine compiler required.
"""
from collections import Counter
import math
import struct

from game_paths import game_parser, game_args
from verify_cast import client_section, decode, story_calls, web_calls
from verify_routes import check

FUNCTIONS = {
    150: ("SetShake", 5, 1),
    151: ("StopShake", 0, 0),
    231: ("SetShake2", 6, 1),
}


def check_clients(game):
    read = client_section(game / "WA2_chs.exe")
    other = client_section(game / "WA2.exe")
    for address, length in (
        (0x4552f0, 0x43), (0x456530, 0x4c), (0x401d10, 0x94), (0x40b0c0, 0x81),
        (0x40c6f0, 0xb38), (0x475fd6, 0x22), (0x4a5b28, 512)
    ):
        check(read(address,length) == other(address,length), "shake routines differ",hex(address))

    def number(addr):
        return struct.unpack("<I",read(addr,4))[0]

    def call(address, destination):
        rel, = struct.unpack("<i",read(address+1,4))
        check(read(address,1) == b"\xe8" and address+5+rel == destination,hex(address),hex(destination))

    # EndMessage cancels finite shakes. SetShake always polls the busy state.
    # SetShake2 tests argument 6 (offset 0x7c) before entering the same poll.
    for op,address in ((132,0x454cb0),(150,0x4552f0),(151,0x455340),(231,0x456530)):
        check(number(0x4c2658+(op-146)*4) == address, "event dispatch",op)
    call(0x454cb0,0x40e7a0)
    call(0x40e7b2,0x40c6f0)
    call(0x455340,0x40c6f0)
    call(0x45530f,0x401d10)
    call(0x45531e,0x401d90)
    call(0x45654f,0x401d10)
    call(0x456564,0x401d90)
    check(read(0x456559,1) == b"\x7c" and read(0x456562,2) == b"\x74\x14","SetShake2 wait")
    call(0x413f04,0x40c740)   # update before composing
    call(0x40c74c,0x40b0c0)   # convert duration
    call(0x40b0c0,0x40ad10)   # skip check
    check(number(number(0x40b126)) == 60,"expected 60 Hz timebase")
    check(read(0x40b121,3) == b"\x33\xc0\xc3","skip returns zero duration")
    check(number(0x40c76b) == number(0x40c773) == 0x52189c, "elapsed frame")
    check(number(0x401d94) == number(0x40c741) == 0x5218a4, "total frames")
    check(number(0x401d9c) == number(0x40c70f) == 0x521890, "shake active")
    check(read(0x40c76f,1) == b"\x40" and read(0x40c777,2) == b"\x7c\x13",
          "increment then continue while frame is less than duration")
    for kind,dest in ((0,0x40c805),(1,0x40ca80),(9,0x40cd1d)):
        index = read(0x40d118+kind,1)[0]
        check(number(0x40d0f4+4*index) == dest,"wave dispatch",kind)
    # Each axis table uses eight entries. For every waveform decode the
    # direction branches in order (negative, zero, positive displacement).
    for table,branches,expected in (
        (0x40d128,(0x40c836,0x40c86e,0x40c872),"x"),
        (0x40d148,(0x40c8ee,0x40c8ea,0x40c8b6),"y"),
        (0x40d1a8,(0x40cab0,0x40cab9,0x40cabd),"x"),
        (0x40d1c8,(0x40cadd,0x40cad9,0x40cad4),"y"),
        (0x40d1e8,(0x40cd85,0x40cd8b,0x40cd8f),"x"),
        (0x40d208,(0x40cda7,0x40cda3,0x40cdaf),"y"),
    ):
        sign = [branches.index(number(table+i*4))-1 for i in range(8)]
        check(sign == ([0,-1,-1,-1,0,1,1,1] if expected == "x" else [1,1,0,-1,-1,-1,0,1]),
              hex(table), sign)
    sine = struct.unpack("<256h",read(0x4a5b28,512))
    check(all(v == int(4096*math.sin(i*math.pi/128)) for i,v in enumerate(sine)), "signed sine")
    check(number(0x40c806)==0x5218a8 and number(0x40c80d)==0x52189c
          and read(0x40c81b,1)==b"\x03", "phase: amount times elapsed, divided by eight")
    check(number(0x40c84c)==0x4a5b28 and number(0x40c92c)==0x52189c,
          "signed sine lookup and remaining-frame damping")
    check(number(0x40ca86) == 0x80000007 and read(0x40ca9f,1)==b"\x02", "four ticks per half-cycle")
    call(0x40cd2f,0x475fd6)
    call(0x40cd48,0x475fd6)
    check(number(0x475fe0)==214013 and number(0x475fe6)==2531011, "random generator")
    check(number(0x40cd1f)==number(0x40cd27)==number(0x40cd75)==0xa3924c,
          "alternate random direction ticks")
    check(number(0x40cd42)==number(0x40cd5b)==number(0x40cd68)==0x521894,
          "reject previous heading")
    for both,message in ((0x40ca33,0x40ca60),(0x40caf2,0x40cb1f),(0x40cdb9,0x40cde8)):
        check(number(both)==512 and number(message)==256,"layer routing",hex(both))
    # Background and message coordinates are separate pixel pairs.
    check((number(0x40c1e8),number(0x40c1de)) == (0xa391b0,0xa391b8),"scene offset")
    check((number(0x403f6e),number(0x403f68)) == (0xa391b4,0xa391bc),"message offset")


def verify(game,out):
    check_clients(game)
    waves, layers, timings, frames = (Counter() for _ in range(4))
    for scene,rows in story_calls(game,FUNCTIONS):
        web = list(web_calls(out,scene,"shake"))
        check(len(rows)==len(web),scene,"shake count",len(rows),len(web))
        for (pc,op,w),rec in zip(rows,web):
            check(op != 151,scene,pc,"unexpected explicit stop")
            args,additions = decode(w)
            check(len(args)==FUNCTIONS[op][1] and additions==int(op==231),scene,pc,args)
            command,strength,length,direction,amount = args[:5]
            layer,kind = command & 0xff00, command & 255
            wait = op == 150 or args[5] == 1
            check((op==150 and layer==0) or (op==231 and layer in (256,512) and args[5] in (0,1)),
                  scene,pc,command,args)
            check((rec["type"],rec["strength"],rec["frames"],rec["direction"],rec["amount"]) ==
                  (kind,strength,length,direction,amount),scene,pc,args,rec)
            check(rec.get("flags",0)==layer and rec.get("wait",True) is wait,scene,pc,layer,wait,rec)
            waves[kind] += 1
            layers[layer] += 1
            timings[wait] += 1
            frames[wait] += length
    check(waves == {0:6,1:56,9:23} and layers == {0:79,256:1,512:5},waves,layers)
    check(timings == {True:80,False:5} and frames == {True:2210,False:180},timings,frames)
    print("Native shake tables and 85 cues passed:",dict(waves),dict(layers),
          "blocking 80 / 2210 frames, asynchronous 5 / 180 frames")


if __name__ == "__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
