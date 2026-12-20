"""Read-only input → manifest → public inventory audit. --sample decodes into a temporary directory."""
from game_paths import game_args, game_parser
from collections import Counter, defaultdict
from io import BytesIO
import json
from pathlib import Path
import os
import shutil
import struct
from tempfile import TemporaryDirectory

from PIL import Image
from paks import read_kcap
from extract import (DEFAULT_OUT, LIMIT, audio_entries, convert_clip, emit_png,
                     fonts, image_matches, movies, patches, pictures)
from extract2 import PAKS, decode_script, read_scripts
from soundbank import SoundBank
from transitions import MASKS, mask_name
from integrity import scene_integrity


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify(game, out, sample):
    manifest = json.loads((out / "data/manifest.json").read_bytes())
    expected = set()
    counts = Counter()
    checks = scene_integrity(out / "data", manifest["scripts"])
    require(manifest.get("integrity") == checks, "scenario or text digest mismatch")
    counts["digests"] = len(checks)
    ffmpeg = shutil.which(os.getenv("FFMPEG") or "ffmpeg")
    images = defaultdict(list)
    for kind, scope, name, entry, buf in pictures(game):
        rel = f"assets/{kind}/{scope}/{name}.png"
        expected.add(rel)
        images[kind, scope].append(name)
        require(image_matches(out / rel, entry, buf), rel)
        if sample and (len(images[kind, scope]) == 1 or name in ("bitmap", "湯煙", "煙")):
            emit_png(sample / rel, entry.payload(buf))
            with Image.open(out / rel) as a, Image.open(sample / rel) as b:
                require(a.convert("RGBA").tobytes() == b.convert("RGBA").tobytes(), rel)
            counts["image_samples"] += 1
        del buf
    buf, entries = read_kcap(game / "grp.pak")
    masks = {entry.name:entry for entry in entries}
    for index in MASKS:
        source=masks[f"f{index:04d}.bmp"].payload(buf)
        with Image.open(BytesIO(source)) as original:
            require(original.size==(1280,720),index)
            rgb=original.convert("RGB")
        if index in (81,82,100,112):
            alpha=rgb.getchannel("B")
        else:
            offset,=struct.unpack_from("<I",source,10)
            alpha=Image.frombytes("RGBA",rgb.size,source[offset:],"raw","BGRA",0,-1).getchannel("A")
        planes={mask_name(index):alpha}
        if index==40:
            planes["f0040"]=rgb
        for name,channel in planes.items():
            images["bgs","root"].append(name)
            rel = f"assets/bgs/root/{name}.png"
            expected.add(rel)
            with Image.open(out / rel) as actual:
                require(actual.size==channel.size and actual.mode==channel.mode,rel)
                require(actual.tobytes()==channel.tobytes(),rel)
        counts["masks"] += 1
    del buf
    for src in patches(game):
        images["bgs", "patch"].append(src.stem)
        expected.add("assets/bgs/patch/" + src.stem + ".png")
    for kind in ("sprites", "bgs"):
        require(set(manifest[kind]) == {scope for k, scope in images if k == kind}, kind)
        for scope, names in manifest[kind].items():
            require(Counter(names) == Counter(images[kind, scope]), (kind, scope))
    counts["images"] = len(expected)
    if sample:
        fonts(game, sample)
    for tag in ("fon", "fnt", "fnt14"):
        rel = f"assets/fonts/{tag}.png"
        if tag == "fnt14" and not (DEFAULT_OUT / rel).is_file():
            continue
        expected.add(rel)
        with Image.open(out / rel) as actual:
            if sample:
                with Image.open(sample / rel) as generated:
                    if tag != "fnt14":
                        data, entries = read_kcap(game / (tag + ".pak"))
                        raw = next(e for e in entries if e.name == "14pt本体.tga").payload(data)
                        # Compare against the source palette, independent of the
                        # legacy images (which can contain misdecoded pixels).
                        for i in range(0, generated.width * generated.height, 383):
                            idx = raw[18+1024+i]
                            b,g,r,a = raw[18+idx*4:22+idx*4]
                            x,y = i % generated.width, generated.height-1-i // generated.width
                            require(generated.getpixel((x,y)) == (r,g,b,a), rel)
                    require(actual.convert("RGBA").tobytes() == generated.convert("RGBA").tobytes(),
                            "Font differs from validated source palette: " + rel)
            counts["fonts"] += 1
    for key, archive in PAKS.items():
        files = read_scripts(game / archive)
        scenes = [name[:-4] for name in files if name.endswith(".txt")]
        require(Counter(scenes) == Counter(manifest["scripts"][key]), key)
        for scene in scenes:
            rel = f"data/scripts/{key}/{scene}.txt"
            expected.add(rel)
            text = decode_script(files[scene + ".txt"], key == "root")
            require(text.encode() == (out / rel).read_bytes(), rel)
            counts["scripts"] += 1
            if key == "root":
                rel = f"data/scenario/{scene}.json"
                expected.add(rel)
                json.loads((out / rel).read_bytes())
                counts["scenarios"] += 1
    table = {}
    for key, src, rel in movies(game):
        table[key] = rel
        expected.add(rel)
        with (out / rel).open("rb") as f:
            require(f.read(8)[4:] == b"ftyp" and (out / rel).stat().st_size <= LIMIT, rel)
    require(table == manifest["movies"], "movie IDs or filename case")
    counts["movies"] = len(table)
    require(json.loads(json.dumps(SoundBank(game).catalog)) == manifest["sound"], "sound IDs")
    for entry in audio_entries(game):
        rel, stream, size, magic = entry
        expected.add(rel)
        path = out / rel
        target = b"OggS" if size > LIMIT else magic
        with path.open("rb") as f:
            require(f.read(4) == target, rel)
        require(0 < path.stat().st_size <= LIMIT if size > LIMIT else path.stat().st_size == size, rel)
        key = "transcoded" if size > LIMIT else magic.decode()
        if sample and not counts[key]:
            if size > LIMIT:
                require(ffmpeg, "Set FFMPEG to run the transcode sample")
            convert_clip(entry, sample, ffmpeg)
            with (sample / rel).open("rb") as f:
                require(f.read(4) == target, rel)
            counts["clip_samples"] += 1
        counts[key] += 1
    actual = {p.relative_to(out).as_posix() for folder in ("assets", "data/scripts", "data/scenario")
              for p in (out / folder).rglob("*") if p.is_file()}
    require(expected == actual, ("missing", sorted(expected-actual)[:12], "extra", sorted(actual-expected)[:12]))
    print("Verified", len(expected), "files", dict(counts))


if __name__ == "__main__":
    parser = game_parser(__doc__)
    parser.add_argument("--sample", action="store_true")
    args = game_args(parser)
    with TemporaryDirectory() as work:
        verify(args.game, args.out, Path(work) if args.sample else None)
