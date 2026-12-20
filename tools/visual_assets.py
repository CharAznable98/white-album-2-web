"""Complete the web image index with IC-specific backgrounds and native tone curves."""
from hashlib import sha256
from pathlib import Path
import json
import re
import struct
from game_paths import game_args, game_parser
from PIL import Image
from paks import read_kcap, decompress_lzss


def indexed_tga(data, width, height, flags):
    first,n,bits=struct.unpack_from("<HHB",data,3)
    if first or not 0<n<=256 or bits not in (24,32):
        raise ValueError("Unsupported TGA palette")
    start=18+data[0]
    stride=bits//8
    plane=start+n*stride
    image=Image.frombytes("P",(width,height),data[plane:],"raw","P",0,1 if flags&32 else -1)
    image.putpalette(data[start:plane]+bytes((256-n)*stride),"BGRA" if bits==32 else "BGR")
    return image.convert("RGBA")


def image_matches(target, entry, buf):
    if not target.is_file():
        return False
    # Old PNGs could have the right dimensions but contain undecoded bytes.
    # Compare the first source pixels (including alpha) without unpacking
    # the entire archive. test_art_scope_pixels.py checks every pixel.
    pos = entry.q
    header = (decompress_lzss(buf[pos+8:pos+136],18,False)
              if entry.flag == 1 else buf[pos:pos+18])
    if header[1:3] not in (b"\0\2",b"\1\1") or header[16] not in (8,24,32):
        return target.stat().st_size > 0
    with target.open("rb") as f:
        png = f.read(24)
    w,h,depth,flags = struct.unpack_from("<HHBB",header,12)
    if len(png)!=24 or not png.startswith(b"\x89PNG") or struct.unpack_from(">II",png,16)!=(w,h):
        return False
    if header[1:3]==b"\1\1" and depth==8:
        # There are few indexed sheets. Check the entire decoded palette
        # and image, including transparent entries and short palettes.
        try:
            source=indexed_tga(entry.payload(buf),w,h,flags)
            with Image.open(target) as image:
                return image.convert("RGBA").tobytes()==source.tobytes()
        except (OSError,ValueError):
            return False
    if header[1:3]!=b"\0\2" or depth not in (24,32):
        return False
    count=min(w,64)
    start=18+header[0]
    end=start+count*(depth//8)
    raw=(decompress_lzss(buf[pos+8:pos+8+min(entry.r-8,1024)],end,False)
         if entry.flag==1 else buf[pos:pos+end])
    y=0 if flags&32 else h-1
    try:
        with Image.open(target) as image:
            band=image.crop((0,y,count,y+1))
            mode,order=("RGBA","BGRA") if depth==32 else ("RGB","BGR")
            return band.convert(mode).tobytes("raw",order)==raw[start:end]
    except (OSError,ValueError):
        return False


def write_png(target, data):
    # Some character files have alpha even though their TGA descriptor says 0.
    w,h,bpp,flags = struct.unpack_from("<HHBB", data, 12)
    if data[1:3] == b"\1\1" and bpp == 8:
        im = indexed_tga(data,w,h,flags)
    elif data[1:3] != b"\x00\x02" or bpp not in (24,32):
        raise ValueError(f"Unexpected TGA format in {target}")
    else:
        mode, raw = ("RGBA","BGRA") if bpp == 32 else ("RGB","BGR")
        im = Image.frombytes(mode, (w,h), data[18+data[0]:], "raw", raw, 0, 1 if flags & 32 else -1)
    target.parent.mkdir(parents=True,exist_ok=True)
    temp = target.with_suffix(".tmp")
    im.save(temp, "PNG")
    temp.replace(target)


def supplement(game, out, manifest):
    common = {}
    curves = {}
    for file,kind,scope in [
        ("bak.pak", "bgs", "bak"), ("IC/bak.pak", "bgs", "ic_bak"),
        ("grp.pak", "bgs", "root"), ("IC/grp.pak", "bgs", "ic"),
        ("char.pak", "sprites", "root"), ("IC/char.pak", "sprites", "ic")
    ]:
        buf,entries = read_kcap(game / file)
        bank = manifest[kind].setdefault(scope, [])
        added = 0
        for e in entries:
            name,_,ext = e.name.rpartition(".")
            if ext.lower() == "amp" and scope == "root":
                lut = e.payload(buf)
                if len(lut) in (256,768,1280):
                    curves[name.lower()] = list(lut)
            if ext.lower() != "tga" or not re.fullmatch(r"\w+",name):
                continue
            if name not in bank and not re.fullmatch(r"[a-zA-Z]+\d+",name):
                continue
            if scope in ("bak","ic_bak"):
                digest = sha256(memoryview(buf)[e.q:e.q+e.r]).digest()
                if scope == "bak":
                    common[name] = digest
                elif common.get(name) == digest:
                    continue  # Share only byte-identical entries.
            target = out / "assets" / kind / scope / (name+".png")
            if not image_matches(target, e, buf):
                print("Restoring",target,flush=True)
                write_png(target,e.payload(buf))
                added += 1
            if name not in bank:
                bank.append(name)
        print(file, "added", added, "indexed", len(bank), flush=True)
        del buf
    manifest["curves"] = curves


if __name__ == "__main__":
    args = game_args(game_parser(__doc__))
    game, out = args.game, args.out
    target = out / "data/manifest.json"
    manifest = json.loads(target.read_bytes())
    supplement(game, out, manifest)
    temp = target.with_suffix(".tmp")
    temp.write_text(json.dumps(manifest,ensure_ascii=False,separators=(",",":")),encoding="utf8")
    temp.replace(target)
