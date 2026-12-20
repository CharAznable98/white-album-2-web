"""Rebuild game assets. Usage: python tools/extract.py GAME_DIR [OUT_DIR].

GAME_DIR may also be set with WA2_GAME. FFMPEG overrides the ffmpeg in PATH.
Use an empty OUT_DIR for a clean rebuild. The optional Chinese manual is a CHM.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import struct
import subprocess
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

from extract2 import cells, export
from game_paths import DEFAULT_OUT, game_args, game_parser
from overlays import _extra_png, supplement as add_overlays
from integrity import scene_integrity
from paks import read_kcap
from soundbank import SoundBank, directory, stem
from visual_assets import image_matches, supplement

OUT = DEFAULT_OUT
LIMIT = 20 * 1024 * 1024
ARCHIVES = (
    ("char.pak", "sprites", "root"), ("IC/char.pak", "sprites", "ic"),
    ("grp.pak", "bgs", "root"), ("IC/grp.pak", "bgs", "ic"),
    ("bak.pak", "bgs", "bak"), ("IC/bak.pak", "bgs", "ic_bak"),
)
AUDIO = ("bgm", "voice", "se")


def write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    tmp = path.with_suffix(path.suffix + ".part")
    tmp.write_bytes(data)
    tmp.replace(path)


def pictures(game):
    """Yield every image with its original case, sharing exact known duplicates only."""
    shared = {}
    for archive, kind, scope in ARCHIVES:
        buf, entries = read_kcap(game / archive)
        for entry in entries:
            name, _, ext = entry.name.rpartition(".")
            if ext.lower() != "tga":
                continue
            if not name or any(c in name for c in "\\/:"):
                raise ValueError(entry.name)
            if scope in ("bak", "ic_bak") or name == "湯煙":
                digest = sha256(memoryview(buf)[entry.q:entry.q + entry.r]).digest()
                if scope in ("ic", "ic_bak") and shared.get(name) == digest:
                    continue
                shared[name] = digest
            yield kind, scope, name, entry, buf
        del buf


def patches(game):
    return sorted((p for p in (game / "grp").iterdir() if p.suffix.lower() == ".tga"),
                  key=lambda p: p.name)


def emit_png(target, data):
    # Both bitmap.tga files use just three palette entries. Normalize their
    # tables to the width expected by the shared indexed overlay decoder.
    if data[1:3] == b"\1\1":
        count, bits = struct.unpack_from("<HB", data, 5)
        if not 0 < count <= 256 or bits not in (24, 32):
            raise ValueError(f"Unexpected TGA palette in {target}")
        end = 18 + data[0] + count * (bits // 8)
        if count < 256:
            data = data[:5] + b"\0\1" + data[7:end] + bytes((256-count)*(bits//8)) + data[end:]
    _extra_png(target, data)


def tga_header(buf: bytes):
    """Return (off, w, h, bpp, desc) for either Leaf TGA variant."""
    idlen = buf[0]
    for (wo, ho, bo, do) in ((12, 14, 16, 17), (8, 10, 12, 13), (14, 16, 18, 19)):
        if len(buf) < bo + 1:
            continue
        wpx = struct.unpack_from("<H", buf, wo)[0]
        hpx = struct.unpack_from("<H", buf, ho)[0]
        bpp = buf[bo]
        if wpx and hpx and bpp in (8, 24, 32):
            off = 18 + idlen
            if buf[1] == 1:
                off += struct.unpack_from("<H", buf, 5)[0] * (buf[7] // 8)
            rle = buf[2] in (10, 11)
            if rle or len(buf) - off >= wpx * hpx * (bpp // 8):
                return off, wpx, hpx, bpp, buf[do]
    return 18 + idlen, 0, 0, 0, 0


def tga_rle8(buf: bytes, off: int, count: int) -> bytes:
    """Decode RLE-compressed 8bpp pixel data."""
    out = bytearray()
    i = off
    n = len(buf)
    while len(out) < count and i < n:
        c = buf[i]
        i += 1
        if c < 128:
            take = c + 1
            out += buf[i:i + take]
            i += take
        else:
            take = 256 - c
            out += buf[i:i + 1] * take
            i += 1
    return bytes(out[:count])


def tga_to_png(buf):
    """Compatibility helper for older diagnostic probes."""
    with TemporaryDirectory() as work:
        target = Path(work) / "probe.png"
        emit_png(target, buf)
        return target.read_bytes()


def image_banks(game, out, manifest):
    for kind, scope, name, entry, buf in pictures(game):
        target = out / "assets" / kind / scope / (name + ".png")
        if not image_matches(target, entry, buf):
            # The overlay decoder also handles 24- and 32-bit indexed palettes.
            emit_png(target, entry.payload(buf))
        manifest[kind].setdefault(scope, []).append(name)
        del buf
    for src in patches(game):
        emit_png(out / "assets/bgs/patch" / (src.stem + ".png"), src.read_bytes())
        manifest["bgs"].setdefault("patch", []).append(src.stem)
    supplement(game, out, manifest)
    add_overlays(game, out, manifest)


def transcode(src, dst, ffmpeg, video):
    """Keep the previous file intact on FFmpeg or size failure."""
    # mv200's ASF header claims 30000/1001 even though its 3904 timestamps
    # follow 30 fps. CFR conversion silently drops three frames.
    correct_rate = video and src.stem.lower()=="mv200"
    inputs = ["-r","30"] if correct_rate else []
    timing = ["-fps_mode","passthrough"] if correct_rate else []
    dst.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=dst.parent) as work:
        target = Path(work) / dst.name
        for q in (("26", "30", "34", "38", "42") if video else ("1", "0", "-1")):
            codec = (["-c:v", "libx264", "-crf", q, "-preset", "medium", "-pix_fmt", "yuv420p",
                      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"] if video
                     else ["-c:a", "libvorbis", "-q:a", q])
            subprocess.run([ffmpeg, "-y", "-v", "error", *inputs, "-i", src, *codec, *timing, target], check=True)
            if 0 < target.stat().st_size <= LIMIT:
                target.replace(dst)
                return
        raise ValueError(f"Cannot fit {dst.name} in 20 MiB")


def audio_archives(game):
    for scope, folder in (("root", ""), ("ic", "IC")):
        for kind in AUDIO:
            yield scope, kind, game / folder / (kind.upper() + ".PAK")


def audio_entries(game):
    # The stable .ogg URL is historical. Small WAV effects are consumed by
    # decodeAudioData directly; transcoding all of them would lose fidelity.
    for scope, kind, path in audio_archives(game):
        with path.open("rb") as f:
            for i, (name, offset, size) in enumerate(directory(path)):
                rel = f"assets/audio/{kind}/{scope}/{stem(kind, i)}.ogg"
                f.seek(offset)
                head = f.read(12)
                if head[:4] != b"OggS" and not (head[:4] == b"RIFF" and head[8:] == b"WAVE"):
                    raise ValueError((path, name, head))
                f.seek(offset)
                yield rel, f, size, head[:4]


def convert_clip(entry, out, ffmpeg):
    rel, stream, size, magic = entry
    dst = out / rel
    blob = stream.read(size)
    if len(blob) != size:
        raise ValueError(rel)
    if size > LIMIT:
        with TemporaryDirectory() as work:
            src = Path(work) / ("input.wav" if magic == b"RIFF" else "input.ogg")
            src.write_bytes(blob)
            transcode(src, dst, ffmpeg, False)
    elif not dst.is_file() or dst.read_bytes() != blob:
        write(dst, blob)


def movies(game):
    seen = set()
    for prefix, folder in (("", game), ("ic", game / "IC")):
        for src in sorted(folder.iterdir()):
            match = re.fullmatch(r"mv(\d{3})\.pak", src.name, re.I)
            if not match:
                continue
            with src.open("rb") as stream:
                if stream.read(4) != b"\x30\x26\xb2\x75":
                    raise ValueError(f"Expected an ASF movie: {src}")
            rel = "assets/movies/" + src.stem + ".mp4"
            if rel.lower() in seen:
                raise ValueError(f"Movie name collision: {src}")
            seen.add(rel.lower())
            yield prefix + match[1], src, rel


def fonts(game, out):
    for tag in ("fon", "fnt"):
        buf, entries = read_kcap(game / (tag + ".pak"))
        record = next(e for e in entries if e.name == "14pt本体.tga")
        emit_png(out / "assets/fonts" / (tag + ".png"), record.payload(buf))
    # These optional historical artifacts have no equivalent in the PAKs.
    # Preserve the existing mapping rather than replacing it on re-extraction.
    for rel in ("data/fontmap.json", "assets/fonts/fnt14.png"):
        src, dst = DEFAULT_OUT / rel, out / rel
        if dst.exists() or not src.exists():
            continue
        write(dst, src.read_bytes())
    if not (out / "data/fontmap.json").exists():
        mapping = {}
        for i in range(0, len(cells), 2):
            mapping.setdefault(cells[i:i + 2].hex(), 139 + i // 2)
        write(out / "data/fontmap.json", json.dumps(mapping).encode())


def site_files(game, out):
    icon = out / "favicon.png"
    if not icon.exists():
        from PIL import Image, ImageOps
        with Image.open(out / "assets/bgs/root/T0000.png") as title:
            ImageOps.fit(title.convert("RGB"), (64, 64)).save(icon)

    dest = out / "manual"
    if (dest / "thanks.htm").exists():
        return
    source = game / "白色相簿2中文手册.chm"
    if not source.is_file():
        print("No Chinese manual found. Skipping manual extraction.")
        return
    with TemporaryDirectory() as tmp:
        # hh.exe requires relative paths when the installation path has spaces.
        shutil.copyfile(source, Path(tmp) / "source.chm")
        if os.name == "nt":
            command = [str(Path(os.environ["SystemRoot"]) / "hh.exe"), "-decompile", "manual", "source.chm"]
        elif shutil.which("7z"):
            command = ["7z", "x", "-omanual", "source.chm"]
        else:
            print("Install 7z to extract the optional Chinese manual.")
            return
        subprocess.run(command, cwd=tmp, check=True)
        root = Path(tmp) / "manual"
        if not (root / "thanks.htm").is_file():
            raise RuntimeError("Cannot unpack the Chinese manual")
        for page in root.glob("*.htm"):
            text = page.read_text(encoding="gbk")
            text = re.sub("charset=gbk", "charset=utf-8", text, flags=re.I)
            write(dest / page.name, text.encode("utf8"))
        for image in (root / "image").iterdir():
            if image.suffix.lower() in (".jpg", ".gif"):
                name = "logo.gif" if image.name.lower() == "logo.gif" else image.name
                write(dest / "image" / name, image.read_bytes())


def main():
    parser = game_parser(__doc__)
    args = game_args(parser)
    game, out = args.game, args.out
    ffmpeg = shutil.which(os.getenv("FFMPEG") or "ffmpeg")
    if not ffmpeg:
        parser.error("Install FFmpeg or set FFMPEG to the executable")
    manifest = {"scripts": export(game, out), "sound": SoundBank(game).catalog,
                "movies": {}, "sprites": {}, "bgs": {}}
    image_banks(game, out, manifest)
    site_files(game, out)
    manifest["integrity"] = scene_integrity(out / "data", manifest["scripts"])
    fonts(game, out)
    for entry in audio_entries(game):
        convert_clip(entry, out, ffmpeg)
    for key, src, rel in movies(game):
        transcode(src, out / rel, ffmpeg, True)
        manifest["movies"][key] = rel
    write(out / "data/manifest.json",
          json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())


if __name__ == "__main__":
    main()

