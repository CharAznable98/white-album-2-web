"""Read both local PE images and compare every story F/FB with the web scripts.

No client execution. Static checks cover the default 60 Hz mode, tick barriers,
integer math and the diffuse/specular vertex colors, not GPU capture.
"""
from collections import Counter
import json
import struct

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_cast import client_section, decode, story_calls
from verify_routes import check, statements


FUNCTIONS = {152: ("F", 5, 1), 153: ("FB", 4, 1)}


def check_client(game):
    read = client_section(game / "WA2_chs.exe")
    other = client_section(game / "WA2.exe")

    def u32(at):
        return struct.unpack("<I", read(at, 4))[0]

    def call(at, dest, opcode=b"\xe8"):
        disp, = struct.unpack("<i", read(at+1, 4))
        check(read(at, 1) == opcode and at+5+disp == dest, hex(at), hex(dest))

    for at, size in ((0x4c2670,8), (0x455350,0x92), (0x401db0,0xbc), (0x40b0c0,0x81),
                     (0x40d240,0x1ba), (0x413f0e,5), (0x43b290,0x12f), (0x43b430,0x7c),
                     (0x449d70,5), (0x442211,0x14), (0x43cb45,20), (0x451d68,0x148),
                     (0x452430,8), (0x4be000,4), (0x424dd0,0x68), (0x413f1d,5),
                     (0x437db0,6), (0x408c3f,0x27)):
        check(read(at,size) == other(at,size), hex(at), "client mismatch")
    for op, handler, begin, poll in ((152,0x455350,0x455371,0x455380),
                                     (153,0x4553a0,0x4553bf,0x4553ce)):
        check(u32(0x4c2658+4*(op-146)) == handler, op, "dispatch")
        check(read(begin-2,2) == bytes((0x6a,int(op == 152))), op, "two-phase flag")
        call(begin,0x401de0)
        call(poll,0x401e60)

    # The active flag is polled even for length 0. Duration conversion
    # checks skip, but the completion test still runs once per phase.
    check(u32(0x4be000) == 60 and u32(0x401db1) == 128, "rate / neutral")
    check(u32(0x401e3a) == u32(0x401e64) == u32(0x40d261) == u32(0x40d2df) == 0x521848,
          "busy flag")
    call(0x413f0e,0x40d240)
    call(0x40d247,0x40b0c0)
    call(0x40d255,0x40b0c0)
    call(0x40b0c0,0x40ad10)
    check(read(0x40b121,3) == b"\x33\xc0\xc3", "skip returns zero")
    check(read(0x40d273,2) == b"\x0f\x8c" and 0x40d279+u32(0x40d275) == 0x40d312,
          "update only when previous counter < length")
    check(u32(0x40d287+2) == 0x521850 and u32(0x40d2c0) == 128 and
          u32(0x40d2c6) == 0x52184c, "release phase")
    check(read(0x40d314,1) == b"\x41" and
          all(read(i,2) == b"\xf7\xfe" for i in
              (0x40d323,0x40d336,0x40d344,0x40d357,0x40d365,0x40d378)),
          "increment first, then divide twice per channel")
    # Integer LSCR operands 18 and 19 select multiply and signed division.
    check((u32(0x452430),u32(0x452434)) == (0x451e8a,0x451e9e) and
          read(0x451e9e,3) == b"\x99\xf7\xff", "L[0] integer division")

    for i in (0x40d3a7,0x40d3c5,0x40d3d3,0x40d3f1):
        call(i,0x449d70)
    # With scene render targets enabled, F/FB tint both completed plates.
    # The same capability test bypasses the direct per-overlay color writes.
    # verify_overlays.py checks which LoadBmp/Anime objects are on the plates.
    call(0x40d384,0x437db0)
    check(u32(0x437db1)==0xb34430 and read(0x40d3a0,2)==b"\x74\x2c" and
          (u32(0x40d3a3),u32(0x40d3c1))==(0x409,0x40a), "scene plate exposure")
    call(0x413f1d,0x424dd0)
    call(0x424deb,0x437db0)
    check(read(0x424df0,4)==b"\x85\xc0\x75\x43" and 0x424df4+0x43==0x424e37 and
          u32(0x424e01)==u32(0x424e27)==0x52187c,"skip direct foreground tint")
    for i in (0x424e0c,0x424e2f):
        call(i,0x449d70)
    # Unlike independent steam, persistent snow receives the tint directly.
    check(u32(0x408c40)==0x1043 and u32(0x408c59)==0x52187c,"persistent snow exposure")
    call(0x408c61,0x449d70)
    call(0x449d70,0x43b430,b"\xe9")
    for i in (0x43b457,0x43b46e,0x43b485,0x43b49f):
        call(i,0x43b290)
    check(u32(0x43b2b1) == 255 and
          all(u32(i) == 128 for i in (0x43b2c1,0x43b2f1,0x43b327)) and
          all(u32(i) == 0xffffff00 for i in (0x43b2ca,0x43b2fa,0x43b330)),
          "vertex color limits and additive offsets")
    check(read(0x44221e,4) == b"\x6a\x01\x6a\x1d" and u32(0x43cb53) == 0x2c4,
          "specular enabled and two vertex colors")


def local(i):
    return 2,i,5,3,0,6,27


def local_records(game):
    """Decode the immediate producers, independent of the scenario compiler."""
    buf, entries = read_kcap(game / "ck-gal.pak")
    result = {}
    for entry in entries:
        if entry.name not in ("1002.bnr","1013.bnr","2402.bnr","2516.bnr"):
            continue
        scene = entry.name[:-4]
        data = entry.payload(buf)
        count, = struct.unpack_from("<I", data, 8)
        start = min(v for k,v in struct.iter_unpack("<II",data[12:12+8*count]) if k < 9990)
        rows = list(statements(data,start))
        for i,(pc,w) in enumerate(rows):
            if w == (5,3,30) + local(0)*3 + (4,153):
                expr = rows[i-1][1]
                n,d = expr[12],expr[17]
                check(expr == local(0)+(5,3,128,5,3,n,6,18,5,3,d,6,19,6,0),scene,pc,expr)
                result[scene,pc] = dict(ev="exposure",frames=30,value=128*n//d)
            if w == (5,3,0) + local(26)*3 + (4,153):
                # 1002: 256 - 128*t/360. 1013: max(128,255 - 127*t/180).
                clamp = scene == "1013"
                prior = [x for _,x in rows[:i]]
                check(local(19)+(5,3,360,6,0) in prior,scene,pc,"duration")
                expr = prior[-4 if clamp else -1]
                a,b = (struct.unpack("<f",struct.pack("<I",expr[j]))[0] for j in (9,12))
                check((a,b) == ((255,127) if clamp else (256,128)),scene,pc,a,b)
                check(expr == local(26)+(5,4,expr[9],5,4,expr[12])+local(8)+(6,18)+local(19)
                      + ((5,3,2,6,19) if clamp else ()) + (6,19,6,17,6,0),scene,pc,expr)
                if clamp:
                    check(prior[-3][4:] == local(26)+(5,3,128,6,9,0,13)
                          and prior[-2] == local(26)+(5,3,128,6,0),scene,pc,"128 clamp")
                result[scene,pc] = dict(ev="overlayWait",frames=360,release=180 if clamp else 360)
    check(len(result)==13,"dynamic producers",result)
    return result


def verify(game, out):
    check_client(game)
    special = local_records(game)
    counts = Counter()
    for scene, rows in story_calls(game,FUNCTIONS):
        p = json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        actual = []
        for i,op in enumerate([*p["ops"],{}]):
            for cue in [*p.get("visuals",{}).get(str(i),[]),op.get("rec",{})]:
                if cue.get("ev") in ("flash","exposure") or (cue.get("ev")=="overlayWait" and cue.get("release")):
                    actual.append(cue)
        check(len(rows)==len(actual),scene,"F / FB count",len(rows),len(actual))
        for (pc,op,w),cue in zip(rows,actual):
            if (scene,pc) in special:
                expected = special[scene,pc]
            else:
                if w[:2] == (0,12):  # end of the two L[26] loops
                    check(w[2] < pc,scene,pc,"back edge")
                    w = w[3:]
                args,_ = decode(w)
                if op == 152:
                    attack,release,r,g,b = args
                    expected = dict(ev="flash",attack=attack,frames=release,rgb=[r,g,b])
                else:
                    frames,r,g,b = args
                    check(r==g==b,scene,pc,"colored hold",args)
                    expected = dict(ev="exposure",frames=frames,value=r)
            check(expected==cue,scene,pc,expected,cue)
            counts[cue["ev"]] += 1
    check(counts == dict(flash=178,exposure=352,overlayWait=2),counts)
    print("Both clients and all 532 F/FB calls verified",dict(counts), "including 13 expressions")


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game,args.out)
