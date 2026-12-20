"""Compile original game identifiers to stable URLs without shipping 46k voice names."""
import re
import struct
from base64 import b64encode
from pathlib import Path


def directory(path):
    with path.open("rb") as f:
        if f.read(4) != b"LAC\0":
            raise ValueError(path)
        count, = struct.unpack("<I", f.read(4))
        offset = 8 + count * 40
        for index in range(count):
            row = f.read(40)
            name = bytes(b ^ 255 for b in row[:32].split(b"\0")[0]).decode("cp932")
            size, = struct.unpack_from("<I", row, 32)
            if not size or not name:
                raise ValueError((path, index))
            yield name, offset, size
            offset += size
        if offset != path.stat().st_size:
            raise ValueError(f"Bad archive size {path} {offset} != {path.stat().st_size}")


def stem(kind, index):
    prefix = "v" if kind == "voice" else kind
    return f"{prefix}{index:05}"


class SoundBank:
    def __init__(self, game):
        self.voices = {}
        self.catalog = {"se": {}, "bgm": {}, "voiceRoles": {}}
        for scope, folder in (("ic", "IC"), ("root", "")):
            for kind in ("voice", "se", "bgm"):
                path = Path(game) / folder / (kind.upper() + ".PAK")
                roles = bytearray()
                for i, (name, _, _) in enumerate(directory(path)):
                    key = stem(kind, i)
                    if kind == "voice":
                        # The later patch contains additional IC voices, including two overrides.
                        self.voices[name] = f"{scope}/{key}"
                        match = re.search(r"_(\d{2})[^\d.]*\.OGG$", name)
                        roles.append(int(match[1]) if match else 255)
                        continue
                    record = self.catalog[kind].setdefault(scope, {})
                    if kind == "se":
                        number = int(re.fullmatch(r"SE_(\d+)\.(?:WAV|OGG)", name)[1])
                        assert number not in record, name
                        record[number] = key
                    else:
                        number, part = re.fullmatch(r"BGM_(\d+)(?:_([AB]))?\.OGG", name).groups()
                        parts = record.setdefault(int(number), [])
                        assert len(parts) == (1 if part == "B" else 0), name
                        parts.append(key)
                if kind == "voice":
                    self.catalog["voiceRoles"][scope] = b64encode(roles).decode("ascii")
        self.catalog["sample"] = self.voices["2003_0000_03.OGG"]

    def bind(self, scene, rec):
        if rec["ev"] == "voice":
            group = rec["group"] if rec["group"] >= 0 else int(scene[:4])
            name = f"{group:04}_{rec['id']:04}_{rec['chr']:02}.OGG"
            rec["clip"] = self.voices[name]
        elif rec["ev"] in ("se", "seCh", "bgm"):
            category = "bgm" if rec["ev"] == "bgm" else "se"
            number = rec["track"] if category == "bgm" else rec["id"]
            if not any(number in scope for scope in self.catalog[category].values()):
                raise ValueError((scene, rec))
