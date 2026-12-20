"""Compare story C, CW, CR and CRW directly with both local clients and the web scripts.

Reads just the character data tables from the two PE files. No client execution,
disassembler, scenario compiler, production prefix mapping or image data required.
"""
from collections import Counter
import json
from pathlib import Path
import re
import struct

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_routes import calls, check, statements

SLOTS = (-288, 0, 288, -384, 384, -480, 480, -480, -160, 160, 480)
FUNCTIONS = {154: ("C", 8, 1), 155: ("CW", 6, 0), 156: ("CR", 3, 1), 157: ("CRW", 1, 0)}


def client_section(path):
    """Read a range at its virtual address in the supplied PE32 release."""
    buf = path.read_bytes()
    pe, = struct.unpack_from("<I", buf, 60)
    check(buf[pe:pe+4] == b"PE\0\0", path.name, "expected PE")
    nt, = struct.unpack_from("<H", buf, pe+6)
    size, = struct.unpack_from("<H", buf, pe+20)
    base, = struct.unpack_from("<I", buf, pe+52)
    def section(address, length):
        for i in range(nt):
            va, n, start = struct.unpack_from("<III", buf, pe+24+size+40*i+12)
            offset = address-base-va
            if 0 <= offset <= n-length:
                return buf[start+offset:start+offset+length]
        raise ValueError((path.name, "Unknown client table layout"))
    return section


def native_tables(path):
    # The draw routine at 0x402280 adds the signed slot offset to half of
    # (1280 - sprite width).
    section = client_section(path)
    check(struct.unpack("<11i", section(0x4be0bc, 44)) == SLOTS, path.name, "slot offsets")
    # The prefix initializers at 0x415B5F..0x415CAF walk this table backwards.
    # IDs 6..9 are unassigned. IDs 17 and 29 both reference the last entry.
    ids = [*range(6), *range(10, 17), *range(18, 29), *range(30, 38)]
    names = {cid: section(0x4a2980-i*4, 4).rstrip(b"\0").decode("ascii") for i,cid in enumerate(ids)}
    names[17] = names[29] = section(0x4a2984, 4).rstrip(b"\0").decode("ascii")
    check(all(re.fullmatch("[a-z]{3}", name) for name in names.values()), path.name, "prefixes")
    return names


def story_calls(game, functions):
    buf, entries = read_kcap(game / "ck-gal.pak")
    table = next(e for e in entries if e.name == "LFScriptFuncEx.fnc").payload(buf)
    op, = struct.unpack_from("<I", table)
    i, found = 4, {}
    while i < len(table):
        argc = table[i+32]
        if op in functions:
            found[op] = (table[i:i+32].split(b"\0")[0].decode("ascii"), argc, table[i+33])
        op += 1
        i += 120+argc
    check(i == len(table) and found == functions, "Unexpected native function table", found)
    for entry in entries:
        if entry.name[0] not in "1235" or not entry.name.endswith(".bnr"):
            continue
        data = entry.payload(buf)
        count, = struct.unpack_from("<I", data, 8)
        start = min(v for k,v in struct.iter_unpack("<II", data[12:12+count*8]) if k < 9990)
        records = []
        for pc,w in statements(data,start):
            # A statement may start with an alternate arm or a nested call.
            first = 2 if w[:2] == (0,4) else 0
            for op,end in calls(w):
                if op in functions:
                    records.append((pc,op,w[first:end]))
                first = end+2
        yield entry.name[:-4], records


def web_calls(out, scene, event):
    program = json.loads((out / "data/scenario" / (scene+".json")).read_bytes())
    extra = program.get("visuals", {})
    # Supplemental actions are executed immediately before the numbered op.
    for i,op in enumerate([*program["ops"], {}]):
        for rec in extra.get(str(i), []):
            if rec["ev"] == event:
                yield rec
        if op.get("rec", {}).get("ev") == event:
            yield op["rec"]


def decode(w):
    values = []
    additions = 0
    i = 0
    while i < len(w):
        if w[i:i+2] == (5,3):
            values.append(w[i+2])
            i += 3
        elif w[i:i+2] == (6,16):
            rhs = values.pop()
            values[-1] += rhs
            additions += 1
            i += 2
        elif w[i:i+2] == (6,23):
            values[-1] = -values[-1]
            i += 2
        else:
            raise ValueError(("unknown cast expression",w))
    return values, additions


def verify(game, out):
    names = native_tables(game / "WA2.exe")
    check(names == native_tables(game / "WA2_chs.exe"), "client prefix tables differ")
    stage = (Path(__file__).resolve().parents[1] / "src/engine/stage.ts").read_text(encoding="utf8")
    offsets = re.search(r"const centers\s*=\s*(\[[\d, \n-]+\])\.map",stage)
    check(offsets and tuple(json.loads(offsets[1])) == SLOTS, "stage slot offsets")
    counts, special, slots = Counter(), Counter(), Counter()
    scenes = 0
    for scene,records in story_calls(game, FUNCTIONS):
        scenes += 1
        actual = list(web_calls(out, scene, "spr"))
        check(len(records) == len(actual), scene, "cast count",len(records),len(actual))
        for (pc,op,w),rec in zip(records,actual):
            args, additions = decode(w)
            name,argc,_ = FUNCTIONS[op]
            counts[name] += 1
            check(len(args) == argc, scene, pc, name, args)
            prefix = names[args[0]]
            expected = dict(ev="spr",show=op in (154,155),prefix=prefix,fade=0)
            if op in (154,155):
                _,image,slot,priority = args[:4]
                alpha,brightness = args[-2:]
                check(0 <= slot < len(SLOTS) and brightness == 128,scene,pc,args)
                slots[slot] += 1
                expected.update(slot=slot,face=image%1000,base=image//1000*1000,file=f"{prefix}{image:06d}.tga")
                check(additions in (1,2),scene,pc,w)
                if additions == 2:
                    special["extra_add"] += 1
                if op == 154:
                    expected["fade"] = args[5]
                    if args[4]:
                        special["mode"] += 1
                        expected["mode"] = args[4]
                for field,value,default in (("alpha",alpha,256),("priority",priority,0)):
                    if value != default:
                        special[field] += 1
                        expected[field] = value
            elif op == 156:
                check(args[1] == 0,scene,pc,args)
                expected["fade"] = args[2]
            check(rec == expected, scene, pc, name, args, expected, rec)
    check(scenes == 182 and counts == dict(C=12217,CW=2090,CR=557,CRW=187), scenes,counts)
    check(special == dict(extra_add=74,mode=5,alpha=5,priority=1),special)
    print("Native cast checks passed", scenes, dict(counts), dict(special), "by slot", dict(sorted(slots.items())))


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game, args.out)
