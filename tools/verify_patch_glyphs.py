"""Check ambiguous Chinese character mappings directly against the client archives."""
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO

from PIL import Image

from extract2 import CODES, PAIR, decode_script
from game_paths import game_args, game_parser
from paks import read_kcap


def check(game, show):
    buf, entries = read_kcap(game / "ck-gal.pak")
    counts = Counter()
    scripts = 0
    for entry in entries:
        if not entry.name.endswith(".txt"):
            continue
        scripts += 1
        raw = entry.payload(buf)
        counts.update(PAIR.findall(raw))
        text = decode_script(raw, True)
        if entry.name == "3103.txt":
            assert bytes.fromhex("9bd69aa8") in raw.split(b",")[473]
            assert "之间的罅隙" in text.split(",")[473]
    assert scripts == 187
    aliases = defaultdict(list)
    for code, char in CODES.items():
        if counts[code]:
            aliases[char].append(code.hex())
    # Existing normalization of the name 美穗子 and the words 澎湃 and 啜饮.
    assert {c: keys for c, keys in aliases.items() if len(keys) > 1} == {
        "穗": ["94f7", "94f9"], "澎": ["92d2", "92f2"], "啜": ["8bc7", "93f0"],
    }
    print(scripts, "scripts,", sum(counts[k] for k in CODES), "mapped cells,",
          len(counts.keys() & CODES.keys()), "unique codes")
    buf, entries = read_kcap(game / "fon.pak")
    data = next(e for e in entries if e.name == "本体80.tga").payload(buf)
    with Image.open(BytesIO(data)) as atlas:
        # This atlas ends one cell earlier than the 3603-entry decoding table.
        # Pin the actual ink for the last three glyphs and the ordinary 隙.
        for key, expected, cell, fingerprint in [
            ("9aa8", "隙", 4115, "7675c98c1997ebeda807af803d775de7af884fd42e60c08d2ddb28f0e487049b"),
            ("9bd4", "舷", 4347, "b8b514878a104da659b84c28021b21114dc7b19b87681528819f9428de535d01"),
            ("9bd5", "砺", 4348, "ca822be2bde6154bc7b18dc96e4dee217c6ec7fca5cf3fbccd73010a8e981cfa"),
            ("9bd6", "罅", 4349, "d5055199e47902c41c3bed727169b989a265e1bb518a8e13751bce893a97b32f"),
        ]:
            code = bytes.fromhex(key)
            x, y = cell % 80 * 40, cell // 80 * 40
            glyph = atlas.crop((x, y, x + 40, y + 40)).tobytes()
            assert sha256(glyph).hexdigest() == fingerprint, cell
            assert CODES[code] == expected, key
            print(key, expected, cell, counts[code], "uses")
            if show:
                for i in range(0, len(glyph), 40):
                    print("".join("#" if v > 49 else " " for v in glyph[i:i+40]))


if __name__ == "__main__":
    parser = game_parser(__doc__)
    parser.add_argument("--show", action="store_true", help="Display the original font cells")
    args = game_args(parser)
    check(args.game, args.show)
