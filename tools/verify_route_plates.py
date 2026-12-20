"""Check real LSCR background operands along both arms and across SCall.

Read-only. No script compilation, executable launch or saved game access.
"""
from collections import Counter, defaultdict
from functools import lru_cache
import json
import struct

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_routes import calls, check, native, statements, web_record
from verify_transitions import FUNCTIONS, operands


def native_pictures(raw):
    count, = struct.unpack_from("<I", raw, 8)
    start = min(offset for label, offset in struct.iter_unpack("<II", raw[12:12+8*count]) if label < 9990)
    lexical = None
    for address, words in statements(raw, start):
        first = 2 if words[:2] == (0, 4) else 0
        for fn, end in calls(words):
            if fn == 170:
                check(words[end-3:end-1] == (5, 3), address, "dynamic SetTimeMode")
                lexical = words[end-1]
                yield address, fn, lexical, None, None, None
            elif fn in FUNCTIONS:
                args = words[first:end]
                _, image, variant, _, _ = operands(args, 0)
                yield address, fn, image, variant, operands(args, 1)[2], lexical
            first = end+2


def verify(game, out):
    buf, directory = read_kcap(game/"ck-gal.pak")
    files = {item.name: item for item in directory}
    programs, counts = {}, Counter()
    for name in sorted(files):
        if name[0] not in "1235" or not name.endswith(".bnr"):
            continue
        scene = name[:-4]
        raw = files[name].payload(buf)
        web = json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        entries, offsets, rows = native(scene, raw, files[scene+".txt"].payload(buf), counts)
        check(entries == web["entry"] and len(rows) == len(web["ops"]), scene, "control map")
        pictures = iter(native_pictures(raw))
        at = defaultdict(list)
        for i, op in enumerate(web["ops"]):
            check(web_record(op) == rows[i], scene, offsets[i], "control position")
            for rec in [*web.get("visuals", {}).get(str(i), []), op.get("rec", {})]:
                if rec.get("ev") == "spr" and rec.get("show"):
                    at[i].append((rec, None))
                if rec.get("ev") not in ("img", "tod"):
                    continue
                cue = next(pictures)
                check((cue[1] == 170) == (rec["ev"] == "tod"), scene, i, cue, rec)
                counts[rec["ev"]] += 1
                at[i].append((rec, cue))
        check(next(pictures, None) is None, scene, "omitted image")
        programs[scene] = entries, rows, at

    changes, returns, covered, branches, variants = set(), set(), set(), set(), set()

    @lru_cache(None)
    def traverse(scene, label, inherited):
        entries, ops, at = programs[scene]
        work = [(entries[str(label)], inherited, None)]
        seen, exits = set(), set()
        while work:
            pc, mode, web_mode = work.pop()
            if (pc, mode, web_mode) in seen or pc == len(ops):
                continue
            seen.add((pc, mode, web_mode))
            for rec, cue in at.get(pc, ()):
                if cue is None:
                    check((mode or 0) == (web_mode or 0), scene, pc, "actor lighting", mode, web_mode)
                    continue
                addr, fn, image, variant, alternate, lexical = cue
                if fn == 170:
                    mode, web_mode = image, rec["v"]
                    check(mode == web_mode, scene, addr, pc, mode, web_mode)
                    continue
                covered.add((scene, addr))
                if image <= 0:
                    check(image in (-2, 0) and bool(rec.get("clear")) == (image == 0)
                          and not rec.get("stems"), scene, addr, rec)
                    continue
                if fn in (146, 147, 225):
                    # A new Runner starts without the caller's time. Verify
                    # that the game explicitly sets it before any B/BC/B2.
                    check(mode is not None and mode == web_mode, scene, addr, pc, "inherited time", mode)
                    stem = f"b{image:04d}{variant}{mode}"
                    if mode != lexical:
                        changes.add((scene, pc, lexical, mode, stem))
                else:
                    stem = f"v{image}{variant}"
                check(rec["stems"][0] == stem, scene, addr, pc, stem, rec)
                if alternate != variant:
                    variants.add((scene, pc))
                    check(rec["alternateStems"][0] == f"v{image}{alternate}", scene, pc, rec)
                else:
                    check("alternateStems" not in rec, scene, pc, rec)
            op = ops[pc]
            if op[0] == "branch":
                branches.add((scene, pc))
                work.append((op[2], mode, web_mode))
                if op[1] is None:
                    continue
            elif op[0] == "call":
                for result in traverse(op[1], op[2], mode):
                    returns.add((scene, pc, op[1], op[2], mode, result))
                    work.append((pc+1, result, None))
                continue
            elif op[0] == "goto":
                traverse(op[1], op[2], mode)
                continue
            elif op[0] == "return":
                exits.add(mode)
                continue
            elif op[0] == "end":
                continue
            work.append((pc+1, mode, web_mode))
        return exits

    for scene, (entries, _, _) in programs.items():
        for label in entries:
            traverse(scene, int(label), 0)
    print("Scenes, image calls, SetTimeMode, visited image addresses, branch PCs, dynamic variants:",
          len(programs), counts["img"], counts["tod"], len(covered), len(branches), len(variants))
    print("Call returns (entry/exit lighting)", sorted(returns))
    print("Source-order traps (lexical/actual)", sorted(changes))
    check((len(programs), counts["img"], counts["tod"], len(returns), len(variants)) ==
          (182, 7236, 2948, 5, 5), "unexpected inventory")
    check(len(covered) == counts["img"] and len(branches) == 408, "unvisited image or branch")
    check(changes == {("2009", 3183, 3, 2, "b103302"), ("3013", 1478, 2, 3, "b213603"),
                      ("3013", 1547, 2, 3, "b204803")}, "review legacy lighting corrections", changes)


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game, args.out)
