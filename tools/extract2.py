"""Extract the local Leaf script archives, decoding the patch by font cell."""
from pathlib import Path
import re
import struct
from game_paths import DEFAULT_OUT, game_args, game_parser

from paks import read_kcap, decompress_lzss

HERE = Path(__file__).resolve().parent
PAKS = {"root": "ck-gal.pak", "root_jp": "script.pak", "ic": "IC/script.pak"}
# font.map starts with 139 single-byte glyphs. LF separates rows of 80.
cells = (HERE / "font.map").read_bytes().replace(b"\n", b"")[139:]
han = "".join((HERE / "chinese.txt").read_text(encoding="utf8").splitlines())
assert len(han) == 3603
CODES = {cells[2*i:2*i+2]: char for i, char in enumerate(han, 748-139)}
PAIR = re.compile(rb"[\x81-\x9f\xe0-\xfc].", re.S)


def decode_script(raw, chinese):
    if chinese:
        def convert(m):
            pair = m[0]
            if pair in CODES:
                return CODES[pair].encode("utf8")
            if pair >= b"\x88\x9f":
                raise ValueError(f"Unmapped patch cell {pair.hex()}")
            return pair.decode("cp932").encode("utf8")
        text = PAIR.sub(convert, raw).decode("utf8")
    else:
        text = raw.decode("cp932")
    return text.replace("\x1e", "").replace("\t", "").replace(r"\n", "\n")


def read_scripts(path):
    buf, entries = read_kcap(path)
    out = {}
    for entry in entries:
        if not entry.name.endswith((".bnr", ".txt")):
            continue
        src = buf[entry.q:entry.q+entry.r]
        if entry.flag == 1:
            size = struct.unpack_from("<I", src, 4)[0]
            src = decompress_lzss(src[8:], size, msb=False)
        out[entry.name] = src
    return out


def export(game, out):
    from scenario import compile_scene
    from soundbank import SoundBank
    sound = SoundBank(game)
    archives = {s: read_scripts(Path(game) / f) for s, f in PAKS.items()}
    manifest = {}
    for scope, files in archives.items():
        scripts = Path(out) / "data/scripts" / scope
        scripts.mkdir(parents=True, exist_ok=True)
        scenes = manifest[scope] = []
        for name, raw in files.items():
            if not name.endswith(".txt"):
                continue
            scene = name[:-4]
            scenes.append(scene)
            bnr = files[scene + ".bnr"]
            text = decode_script(raw, scope == "root")
            if scope == "root":
                original = archives["root_jp"]
                assert original[scene + ".bnr"] == bnr
                assert original[name].count(b",") == text.count(","), name
                compile_scene(scene, bnr, text, Path(out), sound)
            (scripts / name).write_text(text, encoding="utf8", newline="")
        print(scope, len(scenes))
    return manifest


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    export(args.game, args.out)
