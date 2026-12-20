"""Check the camera input space, centre, timer and LSCR arguments.

Static checks of the two supplied PE builds and the original archives.
Does not execute either binary or infer behaviour outside the texture.
Use test_camera_pixels.mjs separately for in-frame rendering checks.
"""
from collections import Counter
import json
import struct

from game_paths import game_args, game_parser
from verify_cast import client_section, story_calls
from verify_overlays import assets
from verify_routes import check


FUNCTIONS = {210: ("S", 5, 0), 211: ("Z", 7, 0), 214: ("StopSZR", 2, 0),
             225: ("B2", 11, 1), 227: ("V2", 11, 1)}


def client(path):
    read = client_section(path)
    def expect(address, data):
        check(read(address, len(data)) == data, path.name, hex(address), data.hex())
    def number(address, value):
        expect(address, struct.pack("<I", value))
    def call(address, dest):
        expect(address, b"\xe8"+struct.pack("<i", dest-address-5))

    # B2 and V2 create a quad. S changes its UV rectangle, Z changes
    # its scale. Geometry, UV origin and centre are separate fields.
    call(0x456185, 0x4167e0)
    call(0x45631f, 0x4167e0)
    call(0x455e64, 0x401a90)
    call(0x455e94, 0x401b80)
    call(0x41712b, 0x449a00)  # destination vertex rectangle
    call(0x449a27, 0x43a7d0)
    call(0x417159, 0x449a30)  # initial UV
    call(0x40c483, 0x449a30)  # in-flight UV
    call(0x40c3fd, 0x449a30)  # end UV
    call(0x449a57, 0x43a850)
    call(0x41719c, 0x449c50)
    call(0x40c58a, 0x449c50)
    call(0x449c67, 0x43ae80)
    call(0x4171ba, 0x449bf0)
    call(0x449c07, 0x43ae20)
    number(0x416ef2, 640)
    number(0x417043, 360)
    # Drawable stride 256. Base of each drawable is 0xab3fb8.
    for at, offset in ((0x43a7fa, 0x88), (0x43a802, 0x98),
                       (0x43a85d, 0xbc), (0x43a871, 0xc4),
                       (0x43ae2d, 0x78), (0x43ae37, 0x7c),
                       (0x43ae8d, 0x80), (0x43ae97, 0x84)):
        number(at, 0xab3fb8+offset)
    # First vertex: subtract centre then scale and add centre. The
    # texture path reads its own UV from 0xbc,0xc4 independently.
    expect(0x43bbe3, bytes.fromhex("d98688000000 d86678"))
    expect(0x43bbfc, bytes.fromhex("d98698000000 d8667c"))
    expect(0x43bc37, bytes.fromhex("d88e80000000 d84678"))
    expect(0x43bc5f, bytes.fromhex("d88e84000000 d8467c"))
    expect(0x43c75e, bytes.fromhex("d986bc000000"))
    expect(0x43c772, bytes.fromhex("d986c4000000"))

    # StopSZR writes the flag, limit and counter. The limit test and
    # release run BEFORE the pan, scale and rotation increment tests.
    call(0x455efc, 0x401a70)
    number(0x401a79, 0x5217ac)
    number(0x401a7f, 0x5217b0)
    number(0x401a85, 0x5217b4)
    number(0x401a89, 0)
    expect(0x40c320, bytes.fromhex("bd01000000"))  # ebp=1
    expect(0x40c34f, bytes.fromhex("33db 391dac175200 7426"))
    expect(0x40c359, bytes.fromhex("a1b4175200 03c5 3b05b0175200 a3b4175200 7c12"))
    expect(0x40c36d, bytes.fromhex("891dac175200 891db0175200 891db4175200"))
    for addr, inc in ((0x40c3aa,"7502 012e"), (0x40c4a4,"7503 016e18"), (0x40c5b3,"7503 016e30")):
        expect(addr, bytes.fromhex("391dac175200 "+inc))


def operands(words):
    stack = []
    i = 0
    while i < len(words):
        kind, value = words[i:i+2]
        i += 2
        if kind == 5 and value in (3, 4):
            raw = struct.pack("<I", words[i])
            stack.append(struct.unpack("<i" if value == 3 else "<f", raw)[0])
            i += 1
        elif (kind, value) == (6, 23):
            stack[-1] *= -1
        elif kind == 6 and value in (17, 18):
            b = stack.pop()
            stack[-1] = stack[-1]-b if value == 17 else stack[-1]*b
        else:
            raise ValueError(words)
    return stack


def verify(game, out):
    for name in ("WA2.exe", "WA2_chs.exe"):
        client(game / name)
    counters = Counter()
    shifted = 0
    for scene, rows in story_calls(game, FUNCTIONS):
        data = json.loads((out / "data/scenario" / (scene+".json")).read_bytes())
        cues = [(int(pc), r) for pc, records in sorted(data.get("visuals", {}).items(), key=lambda p:int(p[0]))
                for r in records if r["ev"] in ("pan", "scale", "pauseCamera") or
                r["ev"] == "img" and ("offsetX" in r or r.get("keepCamera"))]
        check(len(cues) == len(rows), scene, "camera count", len(cues), len(rows))
        for (addr, op, words), (pc, cue) in zip(rows, cues):
            args = operands(words)
            counters[op] += 1
            check(len(args) == FUNCTIONS[op][1], scene, addr, op, args)
            if op == 210:
                x,y,t,s,_ = args
                check(s == 0 and cue == dict(ev="pan",x=x,y=y,frames=t), scene, addr, pc)
            elif op == 211:
                x,y,t,s,cx,cy,_ = args
                check(x == y and (s,cx,cy) == (0,640,360) and
                      cue == dict(ev="scale",zoom=round(x,5),frames=t), scene, addr, pc)
            elif op == 214:
                check(cue == dict(ev="pauseCamera",paused=bool(args[0]),param=args[1]), scene, addr, pc)
            else:
                x,y,z,w = args[5:9]
                if (x,y,z,w) == (10000,)*4:
                    check(cue.get("keepCamera"), scene, addr, pc)
                else:
                    check(z == w and (x,y,round(z,5)) == (cue["offsetX"],cue["offsetY"],cue["zoom"]),
                          scene, addr, pc, args, cue)
                    if z != 1 and (x or y):
                        shifted += 1
    check(counters == {210:479,211:87,214:9,225:514,227:41}, counters)
    names = {n+".tga" for n in ("b200600","b200110","b200100","b106002","b202301","b106420")}
    for name, data in assets(game / "bak.pak", names):
        check(data[:3] == b"\0\0\2" and struct.unpack_from("<HH",data,12) == (1280,720),
              name, "unexpected native dimensions")
        names.remove(name)
    check(not names, "missing camera fixtures", names)
    print("Camera UV, vertex scale, StopSZR timer in both clients, 6 native fixtures,", dict(counters),
          "nonzero zoomed plate offsets:", shifted)


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game, args.out)
