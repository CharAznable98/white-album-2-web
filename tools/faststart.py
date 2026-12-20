"""Move the MP4 index forward without touching any media bytes or timestamps.

Only accepts the exact single-mdat layout written by the old extractor. Run
with --apply after checking the dry run. A filename selects a single movie.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import tempfile

ROOT = Path(__file__).resolve().parents[1] / "public"
CONTAINERS = {b"moov", b"trak", b"mdia", b"minf", b"stbl"}


def boxes(data, start=0, end=None):
    end = len(data) if end is None else end
    while start < end:
        size, name = struct.unpack_from(">I4s", data, start)
        if size < 8 or start + size > end:
            raise ValueError("Unsupported atom size")
        yield name, start, start + size
        start += size


def shift_offsets(index, start, end, delta):
    """Adjust offsets to reflect a shifted mdat, keeping all other boxes identical."""
    tables = 0
    def visit(lo, hi):
        nonlocal tables
        for name, a, b in boxes(index, lo, hi):
            if name in CONTAINERS:
                visit(a+8, b)
            elif name == b"co64":
                raise ValueError("Unexpected 64-bit chunk table")
            elif name == b"stco":
                tables += 1
                count, = struct.unpack_from(">I", index, a+12)
                if count == 0 or b-a != 16+count*4:
                    raise ValueError("Invalid chunk count")
                for i in range(a+16, b, 4):
                    offset, = struct.unpack_from(">I", index, i)
                    if not start+8 <= offset < end:
                        raise ValueError("Chunk outside mdat")
                    struct.pack_into(">I", index, i, offset+delta)
    visit(0, len(index))
    if tables != 2:
        raise ValueError("Expected exactly one video and one audio chunk table")


def relocate(original):
    atoms = list(boxes(original))
    names = [atom[0] for atom in atoms]
    if names.count(b"moov") == names.count(b"mdat") == 1 and names.index(b"moov") < names.index(b"mdat"):
        return None
    if names != [b"ftyp", b"free", b"mdat", b"moov"]:
        raise ValueError("Unsupported MP4 layout")
    _, start, end = atoms[2]
    index = bytearray(original[end:])
    shift_offsets(index, start, end, len(index))
    return original[:start] + index + original[start:end]


def verify(original, candidate):
    if len(original) != len(candidate) or len(candidate) > 20*1024*1024:
        raise ValueError("Size invariant failed")
    atoms = list(boxes(candidate))
    if [a[0] for a in atoms] != [b"ftyp", b"free", b"moov", b"mdat"]:
        raise ValueError("Index is not at the front")
    _, start, end = atoms[3]
    index = bytearray(candidate[atoms[2][1]:start])
    shift_offsets(index, start, end, -len(index))
    # Round trip every byte, including both encoded tracks, all timestamps,
    # sample descriptions, and edit lists. No media is ever re-encoded.
    if candidate[:atoms[2][1]] + candidate[start:end] + index != original:
        raise ValueError("Byte-for-byte reconstruction failed")
    return sha256(candidate[start+8:end]).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("filename", nargs="?")
    args = parser.parse_args()
    files = json.loads((ROOT/"data/manifest.json").read_bytes())["movies"]
    folder = (ROOT/"assets/movies").resolve()
    paths = sorted({(ROOT/name).resolve() for name in files.values() if name})
    if args.filename:
        paths = [p for p in paths if p.name == args.filename]
    if not paths or any(p.parent != folder or p.suffix != ".mp4" for p in paths):
        raise ValueError("Invalid movie selection")
    changed = 0
    for path in paths:
        original = path.read_bytes()
        candidate = relocate(original)
        if candidate is None:
            continue
        checksum = verify(original, candidate)
        if args.apply:
            with tempfile.TemporaryDirectory(dir=folder) as staging:
                temp = Path(staging)/path.name
                temp.write_bytes(candidate)
                verify(original, temp.read_bytes())
                if path.read_bytes() != original:
                    raise RuntimeError(f"Source changed during processing: {path}")
                temp.replace(path)
        print(path.name, len(original), "mdat sha256", checksum, flush=True)
        changed += 1
    print("updated" if args.apply else "pending", changed, "of", len(paths))


if __name__ == "__main__":
    main()
