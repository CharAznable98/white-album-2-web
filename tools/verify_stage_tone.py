"""Read-only stage tone audit for the two supplied clients and ck-gal story scripts.

Run from the project root with py -B tools/verify_stage_tone.py [GAME_DIR [OUT_DIR]].
Requires capstone and the project's Node version. No game process, TGA or PNG is
opened. See test_stage_tone.mjs for browser compositing and asset selection.
"""
from collections import Counter, defaultdict
import json
from pathlib import Path
import struct
import subprocess

import capstone

from game_paths import game_args, game_parser
from paks import Entry, read_kcap
from verify_routes import calls, check, statements


LIGHTS = ("", "evening", "night", "indoor")
PICTURES = (146, 147, 148, 154, 155, 225, 227)


def native(path):
    """Static landmarks for these PE32 builds only, not a client emulator."""
    exe = path.read_bytes()
    pe, = struct.unpack_from("<I", exe, 60)
    check(exe[pe:pe+6] == b"PE\0\0L\x01", path, "expected x86 PE")
    count, size = struct.unpack_from("<H12xH", exe, pe+6)
    base, = struct.unpack_from("<I", exe, pe+52)
    sections = [struct.unpack_from("<III", exe, pe+24+size+40*i+12) for i in range(count)]

    def read(addr, n):
        for rva, length, offset in sections:
            delta = addr - base - rva
            if 0 <= delta <= length-n:
                return exe[offset+delta:offset+delta+n]
        raise ValueError((path, hex(addr), "unmapped section"))

    dis = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)

    def expect(addr, expected):
        ins = next(dis.disasm(read(addr, 15), addr, 1))
        actual = f"{ins.mnemonic} {ins.op_str}".replace("dword ptr ", "").replace("byte ptr ", "")
        check(actual == expected, path.name, hex(addr), actual, expected)

    # Opcode dispatch, both destinations for selector zero, and default chroma.
    handlers = struct.unpack("<3I", read(0x4c2610 + (170-128)*4, 12))
    check(handlers == (0x455800, 0x455820, 0x455840), path.name, handlers)
    expect(0x455808, "call 0x401870")
    expect(0x45582c, "call 0x401880")
    expect(0x45584c, "call 0x4018c0")
    expect(0x401874, "mov [0x5218ac], eax")
    expect(0x401887, "je 0x4018a8")
    expect(0x4018ac, "mov [0x521910], eax")
    expect(0x4018b1, "mov [0x521914], eax")
    expect(0x4018c7, "je 0x4018fd")
    expect(0x401903, "push 0x5218d0")
    expect(0x40190e, "push 0x5218f0")
    expect(0x413ca6, "push 0x100")
    expect(0x413cab, "call 0x401880")

    # Sprite-specific plate override or fallback. The plate itself only takes
    # the scene filter, even when its filename ends with the time index.
    check(read(0x4a2a28, 16) == b"B%04d%1d%1d.amp\0", path.name, "plate AMP format")
    expect(0x4169b5, "push 0x4a2a28")
    expect(0x4169ba, "push 0x5218b0")
    expect(0x4169d3, "mov edx, [0x521910]")
    expect(0x4169e9, "push 0")
    expect(0x4169f1, "push 0x5218d0")
    expect(0x415cf9, "je 0x415d02")
    expect(0x415cfb, "mov ebx, 0x5218b0")
    expect(0x415d02, "mov ecx, [0x5218ac]")
    expect(0x415d08, "mov ebx, [ecx*4 + 0x4be328]")
    expect(0x415d52, "mov edx, [0x521914]")
    expect(0x415d6c, "push 0x5218f0")
    expect(0x415d71, "push ebx")
    pointers = struct.unpack("<4I", read(0x4be328, 16))
    lights = tuple(read(p, 16).split(b"\0")[0].lower().decode().removesuffix(".amp")
                   if p else "" for p in pointers)
    check(lights == LIGHTS and pointers[0] == 0, path.name, lights)

    # 32-bit texture load. Chroma first, then up to two curves. A 1280-byte
    # AMP indexes a channel table and uses the result to index the master.
    expect(0x441646, "call 0x438820")
    expect(0x4416b5, "call 0x4390e0")
    expect(0x441724, "call 0x4390e0")
    expect(0x439112, "cmp eax, 0x500")
    expect(0x43913e, "lea esi, [ecx + 0x100]")
    expect(0x439164, "movzx ebx, [ebx + esi]")
    expect(0x439168, "movzx ebx, [ebx + ecx]")
    expect(0x4391a2, "cmp eax, 0x300")
    expect(0x439215, "cmp eax, 0x100")
    expect(0x438826, "cmp esi, 0x100")
    expect(0x43882c, "je 0x4389f4")
    expect(0x4388a7, "imul esi, esi, 0x4d")
    expect(0x4388aa, "lea edi, [ecx*8]")
    expect(0x4388b1, "sub edi, ecx")
    expect(0x4388b3, "lea ecx, [esi + edi*4]")
    expect(0x4388ba, "imul esi, esi, 0x97")
    expect(0x4388c2, "sar ecx, 8")
    # Table rows T[n,c] = floor(n*c/256). The second row starts at 255-n.
    expect(0x4387c5, "mov edi, 0xa83db0")
    expect(0x4387d6, "sar edx, 8")
    expect(0x4387fa, "add esi, ebx")
    expect(0x438804, "add edi, 0x101")
    expect(0x4388e0, "imul esi, esi, 0x101")
    expect(0x4388e6, f"mov eax, {0xa83db0 + 255*257:#x}")
    expect(0x4388eb, "sub eax, esi")
    expect(0x43899d, "movzx edx, [edx + esi + 0xa83db0]")
    expect(0x4389c5, "movzx ecx, [ecx + ebx]")
    expect(0x4389c9, "add dl, cl")
    print(f"{path.name}: static dispatch, lighting, chroma and AMP instruction checks passed")


def curves(path):
    # Read just the KCAP directory and AMP payloads from the large image bank.
    tables = {}
    with path.open("rb") as f:
        magic, count = struct.unpack("<4s8xI", f.read(16))
        check(magic == b"KCAP", path)
        for flag, raw, pos, length in struct.iter_unpack("<I20s12xII", f.read(count*44)):
            name = raw.split(b"\0")[0].lower()
            if name.endswith(b".amp"):
                key = name[:-4].decode("ascii")
                f.seek(pos)
                lut = Entry(key, 0, length, flag).payload(f.read(length))
                check(len(lut) in (256, 768, 1280) and key not in tables, path, key)
                tables[key] = list(lut)
    return tables


def scripts(game, data, manifest):
    buf, entries = read_kcap(game/"ck-gal.pak")
    files = {e.name: e for e in entries}
    raw = files["LFScriptFuncEx.fnc"].payload(buf)
    first, = struct.unpack_from("<I", raw)
    pos = 4
    for op in range(first, 173):
        name, argc, block = struct.unpack_from("<32sBB", raw, pos)
        if op >= 170:
            expected = [(b"SetTimeMode", 1), (b"SetChromaMode", 2), (b"SetEffctMode", 2)]
            check((name.rstrip(b"\0"), argc) == expected[op-170] and not block, op)
        pos += 120 + argc
    scenes = {s[:-4] for s in files if s[0] in "1235" and s.endswith(".bnr")}
    check(scenes == {s for s in manifest["scripts"]["root"] if s[0] in "1235"}, "scene list")
    times, chroma, filters, adjacency, exposed = (Counter() for _ in range(5))
    affected = defaultdict(set)
    for scene in sorted(scenes):
        raw = files[scene+".bnr"].payload(buf)
        n, = struct.unpack_from("<I", raw, 8)
        start = min(v for k, v in struct.iter_unpack("<II", raw[12:12+8*n]) if k < 9990)
        rows = [(pc, w, op, at) for pc, w in statements(raw, start) for op, at in calls(w)]
        tokens = files[scene+".txt"].payload(buf).split(b",")
        text = (data/"scripts/root"/(scene+".txt")).read_text("utf8").split(",")
        expected = []
        mode, tone = None, ""
        for i, (pc, w, op, at) in enumerate(rows):
            if op == 170:
                # Also catches embedded calls, e.g. WaitTimer + SetTimeMode.
                check(w[at-3:at-1] == (5, 3) and w[at-1] < 4, scene, pc, w)
                times[w[at-1]] += 1
                expected.append((170, w[at-1]))
            elif op == 171:
                check(w == (5, 3, w[2], 5, 3, 0, 4, 171), scene, pc, w)
                mode = w[2]
                expected.append((171, mode))
                chroma[mode] += 1
                affected[mode].add(scene)
                before = i > 0 and rows[i-1][2] == 172
                after = i+1 < len(rows) and rows[i+1][2] == 172
                adjacency[mode, before, after] += 1
                if mode == 0:
                    check(after and tokens[rows[i+1][1][1]].lower() == b"sepia.amp", scene, pc)
            elif op == 172:
                check(w == (3, w[1], 5, 3, 0, 4, 172), scene, pc, w)
                tone = tokens[w[1]].lower().decode("ascii")
                check(tone == text[w[1]].lower(), scene, pc, tone)
                filters[tone or "clear"] += 1
                expected.append((172, w[1]))
            elif op in PICTURES:
                check((mode == 0) == (tone == "sepia.amp"), scene, pc, mode, tone)
                if mode == 255:
                    exposed[op] += 1
                    affected["pictures"].add(scene)
        program = json.loads((data/"scenario"/(scene+".json")).read_bytes())
        actual = []
        for idx, r in enumerate(program["ops"]):
            actual.extend((171, cue["v"]) for cue in program.get("visuals", {}).get(str(idx), [])
                          if cue["ev"] == "chroma")
            if r["t"] == "filter":
                actual.append((172, r["token"]))
            elif r.get("rec", {}).get("ev") == "tod":
                actual.append((170, r["rec"]["v"]))
        check(actual == expected, scene, "170/171/172 sequence", actual, expected)
    check(times == {0:1224, 1:310, 2:681, 3:733}, times)
    check(filters == {"sepia.amp":207, "clear":213, "nega.amp":4}, filters)
    check(chroma == {0:207, 255:211} and adjacency == {
        (0, False, True):207, (255, True, False):201, (255, False, True):10}, adjacency)
    check(exposed == dict(zip(PICTURES, (1724, 539, 161, 3945, 741, 201, 19))), exposed)
    print(f"{len(scenes)} LSCR scenes: 170 x {sum(times.values())} {dict(sorted(times.items()))}, "
          f"172 x {sum(filters.values())} {dict(filters)} match web order and values")
    print(f"171(0,0): 207 in {len(affected[0])} scenes, all followed by sepia; "
          f"171(255,0): 211 in {len(affected[255])} scenes, 201 after / 10 before 172")
    print(f"Potential 255 scope: {sum(exposed.values())} picture calls in {len(affected['pictures'])} scenes "
          f"{dict(sorted(exposed.items()))}. Linear per scene, includes clears and staging; "
          "no branch execution or cross-scene inheritance.")


def level(lut, channel, x):
    if len(lut) == 256:
        return lut[x]
    if len(lut) == 768:
        return lut[channel*256 + x]
    return lut[lut[(channel+1)*256 + x]]


def pixels(tables):
    # Pass native tables and synthetic pixels to the actual exported TS function.
    # Exercise all byte inputs per channel; the color triples are a sample.
    colors = [(x, 255-x, x*73 % 256, 1+x % 255) for x in range(256)]
    colors += [(0, 0, 255, 37), (231, 98, 32, 219), (128, 128, 128, 255)]
    cases = [(k, "", n) for k in (*tables, "") for n in (255, 256)] + [
        ("sepia", k, 0) for k in (*LIGHTS, "b207901")]
    js = """
    import {readFileSync} from "node:fs";
    import {grade} from "./src/engine/stage.ts";
    const [tables, pixels, cases] = JSON.parse(readFileSync(0, "utf8"));
    console.log(JSON.stringify(cases.map(([tone, light, chroma]) => {
      const data = new Uint8ClampedArray(pixels.flat());
      grade(data, tables[tone], chroma, tables[light]);
      return Array.from(data);
    })));
    """
    result = subprocess.run(["node", "--input-type=module", "-e", js], check=True, text=True,
                            cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE,
                            input=json.dumps([tables, colors, cases]))
    actual = json.loads(result.stdout)
    check(len(actual) == len(cases), "grade result count")
    for (tone, light, chroma), values in zip(cases, actual):
        expected = []
        for r, g, b, alpha in colors:
            y = (77*r + 151*g + 28*b) // 256
            for c, x in enumerate((r, g, b)):
                x = y if chroma == 0 else (x * chroma) // 256
                if light:
                    x = level(tables[light], c, x)
                expected.append(level(tables[tone], c, x) if tone else x)
            expected.append(alpha)
        check(values == expected, tone, light, chroma, "grade RGBA mismatch")
    print(f"grade: {len(cases)} table combinations x {len(colors)} synthetic RGBA samples matched")
    check(all((x*255 >> 8) == max(0, x-1) for x in range(256)), "chroma boundary")
    delta = {k:max(abs(level(tables[k], c, x) - level(tables[k], c, x-1))
                   for c in range(3) for x in range(1, 256)) for k in LIGHTS[1:]}
    print("171(255,0) reference vs unity: 0 unchanged, 1..255 lose one before AMP. "
          f"Max channel delta after a single lighting curve {delta}. "
          "No live client comparison.")


def verify(game, out):
    for name in ("WA2.exe", "WA2_chs.exe"):
        native(game/name)
    data = out/"data"
    manifest = json.loads((data/"manifest.json").read_bytes())
    root, ic = curves(game/"grp.pak"), curves(game/"IC/grp.pak")
    check(len(root) == 21 and root == manifest["curves"], "root AMP vs manifest")
    check(len(ic) == 14 and all(root.get(k) == v for k, v in ic.items()), "IC AMP vs root")
    print(f"AMP bytes match: root {len(root)}, IC {len(ic)}, including {len(root)-len(ic)} root-only tables")
    scripts(game, data, manifest)
    pixels(root)


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game, args.out)
