# Leaf / WHITE ALBUM 2 archive helpers: KCAP data paks, LAC audio paks, LZSS.
"""Parsers for the .pak families used by WHITE ALBUM 2 (leaf, 2008+).

KCAP layout (data paks: script.pak, grp.pak, char.pak, fon.pak, fnt.pak,
ck-gal.pak ...):
    0   u32 'KCAP' magic (0x5041434B little-endian read)
    4   u32 unknown (pak timestamp / size-ish)
    12  u32 entry count
    16  count * 44-byte records (offsets relative to the name at record + 4):
           +0   char name[20]   NUL padded
           +20  u32 0
           +24  u32 timestamp
           +28  u32 P (payload offset of the 8-byte inner header? unused)
           +32  u32 Q (data offset in file)
           +36  u32 R (data length in file)
           -4   u32 flag: 1 = LZSS payload (u32 stored + u32 orig + bytes),
                          0 = raw R bytes, other = raw R bytes
LAC layout (audio paks: BGM.PAK / VOICE.PAK / SE.PAK):
    0   u32 'LAC\0' magic
    4   u32 file count
    8   count * 120-byte records:
           +0   char name[64]  NUL padded, backslash paths
           +64  u32 u32 u32    (unused in practice)
           +76  u32 size
           +80  u32 size (same)
           ...  checksums / FILETIMEs
    payloads concatenated back-to-back after the directory.
"""
from __future__ import annotations

import struct

KCAP_MAGIC = b"KCAP"
LAC_MAGIC = b"LAC\x00"


def decompress_lzss(src: bytes, out_len: int, msb: bool = True) -> bytes:
    """Leaf LZSS: dictionary 0x1000 prefilled 0x20, write head 0xFEE.

    Per-token flag bit: 1 = literal byte; 0 = 16-bit token
    ref = b1 | ((b2 & 0xF0) << 4), length = (b2 & 0x0F) + 3.
    `msb` selects flag bit order (script paks use LSB-first, image paks
    such as char.pak/grp.pak use LSB-first); callers validate.
    """
    dic = bytearray([0x20] * 0x1000)
    wp = 0xFEE
    out = bytearray()
    i = 0
    n = len(src)
    while len(out) < out_len:
        flags = src[i] if i < n else 0
        i += 1
        for b in range(8):
            bit = (7 - b) if msb else b
            if flags & (1 << bit):
                v = src[i]
                i += 1
                out.append(v)
                dic[wp] = v
                wp = (wp + 1) & 0xFFF
            else:
                b1 = src[i]
                b2 = src[i + 1] if i + 1 < n else 0
                i += 2
                ref = b1 | ((b2 & 0xF0) << 4)
                length = (b2 & 0x0F) + 3
                for _ in range(length):
                    v = dic[(ref) & 0xFFF]
                    out.append(v)
                    dic[wp] = v
                    wp = (wp + 1) & 0xFFF
                    ref += 1
            if len(out) >= out_len:
                break
    return bytes(out[:out_len])


class Entry:
    __slots__ = ("name", "q", "r", "flag")

    def __init__(self, name: str, q: int, r: int, flag: int):
        self.name = name
        self.q = q
        self.r = r
        self.flag = flag

    def payload(self, buf: bytes, validator=None) -> bytes:
        p = buf[self.q:self.q + self.r]
        if self.flag == 1 and len(p) >= 8:
            stored, orig = struct.unpack_from("<II", p, 0)
            body = p[8:8 + stored] if stored else p[8:]
            first: bytes | None = None
            for msb in (False, True):
                try:
                    out = decompress_lzss(body, orig, msb)
                except Exception:
                    continue
                if first is None:
                    first = out
                if validator is None or validator(out):
                    return out
            return first if first is not None else body
        return p


def read_kcap(path: str) -> tuple[bytes, list[Entry]]:
    with open(path, "rb") as f:
        buf = f.read()
    if buf[:4] != KCAP_MAGIC:
        raise ValueError(f"{path}: bad KCAP magic {buf[:4]!r}")
    count = struct.unpack_from("<I", buf, 12)[0]
    ents: list[Entry] = []
    for k in range(count):
        pos = 20 + 44 * k
        raw = buf[pos:pos + 20].split(b"\x00")[0]
        try:
            name = raw.decode("cp932")
        except UnicodeDecodeError:
            name = raw.decode("latin1")
        q, r = struct.unpack_from("<II", buf, pos + 32)
        flag = struct.unpack_from("<I", buf, pos - 4)[0]
        ents.append(Entry(name, q, r, flag))
    return buf, ents


def read_lac_index(path: str) -> tuple[list[tuple[str, int]], int]:
    with open(path, "rb") as f:
        buf = f.read()
    if buf[:4] != LAC_MAGIC:
        raise ValueError(f"{path}: bad LAC magic {buf[:4]!r}")
    count = struct.unpack_from("<I", buf, 4)[0]
    out: list[tuple[str, int]] = []
    pos = 8
    for _ in range(count):
        raw = buf[pos:pos + 32]
        name = raw.split(b"\x00")[0]
        for enc in ("cp932", "gbk"):
            try:
                name_s = name.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        else:
            name_s = name.decode("latin1")
        size = struct.unpack_from("<I", buf, pos + 32)[0] if len(buf) >= pos + 36 else 0
        if name and size:
            out.append((name_s, size))
        pos += 40
    return out, 8 + count * 40
