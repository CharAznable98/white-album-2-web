"""Check the native LSCR dialogue order independently from compile_scene."""
from collections import Counter
import json
import struct
from game_paths import game_args, game_parser
from bnr import statements, _split
from extract2 import read_scripts

args = game_args(game_parser(__doc__))
game, data = args.game, args.out / "data"
native = read_scripts(game/"ck-gal.pak")
counts = Counter()

for scene in json.loads((data/"manifest.json").read_bytes())["scripts"]["root"]:
    if scene[0] not in "1235":
        continue
    payload = native[scene+".bnr"]
    labels = dict(struct.iter_unpack("<II",payload[12:12+8*struct.unpack_from("<I",payload,8)[0]]))
    start = min(labels[0], labels.get(10,labels[0]))
    lines, speakers, clocks = [], [], []
    for body in statements(payload,start):
        if 4 not in body:
            continue
        while body[:2]==[0,4]:
            body=body[2:]
        if body[:2]==[0,12]:
            body=body[3:]
        token = 0
        for op,arg in _split(body)[1]:
            if op==3:
                token=arg
            if op!=4:
                continue
            if arg in (130,131,133):
                lines.append(token)
            elif arg==144:
                speakers.append(token)
            elif arg in (195,196):
                clocks.append("clock" if arg==195 else "sync")
            token=0
    program=json.loads((data/"scenario"/(scene+".json")).read_bytes())
    for key,expected in (("line",lines),("speaker",speakers),("clock commands",clocks)):
        if key=="clock commands":
            actual=[r["ev"] for records in program.get("visuals",{}).values()
                    for r in records if r["ev"] in ("clock","sync")]
        else:
            actual=[op["token"] for op in program["ops"] if op["t"]==key]
        if expected!=actual:
            i=next((n for n,(a,b) in enumerate(zip(expected,actual)) if a!=b),min(len(actual),len(expected)))
            raise AssertionError((scene,key,i,expected[i:i+5],actual[i:i+5],len(expected),len(actual)))
        counts[key]+=len(expected)
    counts["scenes"]+=1
print("LSCR order verified",dict(counts))
