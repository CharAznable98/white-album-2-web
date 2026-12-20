"""Read-only. Check native texture search order and the assets selected for story calls.

node tools/python.mjs test_art_scope [GAME_DIR] [OUT_DIR]
"""
from collections import Counter
from pathlib import Path
from struct import pack, unpack, unpack_from
from tempfile import TemporaryDirectory
import json
import subprocess
from PIL import Image

from game_paths import game_args, game_parser
from paks import Entry
from visual_assets import image_matches, write_png
from verify_cast import client_section
from verify_routes import check
from verify_overlays import assets


def client(path):
    read = client_section(path)

    def expect(at, data):
        check(read(at, len(data)) == data, path.name, hex(at), data)

    def call(at, target):
        expect(at, b"\xe8")
        check(at+5+unpack("<i", read(at+1,4))[0] == target, path.name, hex(at))

    def push(at, text):
        expect(at, b"\x68")
        expect(unpack("<I",read(at+1,4))[0], text+b"\0")

    # C and B/V provide a plain bank name, not IC\char etc. V passes
    # null for the default bank registered at startup. The separate IC\
    # prefix at 405eb4 configures audio banks and does not enter this code.
    push(0x432a2d, b"grp")
    call(0x432a32, 0x4492a0)
    expect(0x4492a0, b"\xe9"+(0x437d60-0x4492a5).to_bytes(4,"little",signed=True))
    expect(0x437d60, bytes.fromhex("8b442404 a3f83fb300 c3"))
    expect(0x4402c7, bytes.fromhex("8b15f83fb300 89542424"))
    push(0x415d66, b"char")
    expect(0x4a28f8, b"%s%06d.tga\0")
    push(0x416992, b"B%04d%1d%1d.tga")
    expect(0x416998, bytes.fromhex("c744242c fc294a00"))
    expect(0x4a29fc, b"bak\0")
    push(0x416933, b"v%06d.tga")
    call(0x415d88, 0x449610)
    call(0x4169fe, 0x449610)
    call(0x449653, 0x4401b0)
    call(0x4405be, 0x437820)
    call(0x440ed6, 0x437820)
    # Filename comparison inside the KCAP directory is case-insensitive.
    expect(0x4373cf, bytes.fromhex("ff15bc104a00 85c0 7411"))
    expect(0x400002+unpack("<I",read(0x4a10bc,4))[0], b"lstrcmpiA\0")
    for fmt, name, load, branch in [
        (0x4378bb,b"%s\\%s",0x4378c9,0x4378d3),
        (0x4378df,b"patch.pak",0x4378f2,0x4378fc),
        (0x437909,b"%s.pak",0x43791c,0x437926),
        (0x437933,b"IC\\%s.pak",0x437946,0x437950),
    ]:
        push(fmt, name)
        call(load, 0x44c520 if load==0x4378c9 else 0x437310)
        expect(branch, b"\x85\xf6\x0f\x85"+(0x437a1d-branch-8).to_bytes(4,"little"))


def directory(path):
    with path.open("rb") as f:
        head=f.read(16)
        check(head[:4]==b"KCAP",path.name)
        names={}
        for _ in range(unpack_from("<I",head,12)[0]):
            n=f.read(44)[4:24].split(b"\0")[0].decode("cp932")
            if n.lower().endswith(".tga"):
                names.setdefault(n.lower(),n)
        return names


def cache_checks():
    # Reproduce a same-size image with an altered pixel in a disposable
    # directory. Cover both raw 32-bit alpha and a 32-bit indexed palette.
    with TemporaryDirectory() as tmp:
        target=Path(tmp)/"fixture.png"
        for indexed in (False,True):
            header=bytearray(18)
            header[1:3]=b"\1\1" if indexed else b"\0\2"
            header[12:]=pack("<HHBB",2,2,8 if indexed else 32,0)
            if indexed:
                header[5:8]=pack("<HB",4,32)
            data=bytes(header)+bytes(range(16))+(bytes(range(4)) if indexed else b"")
            entry=Entry("fixture.tga",0,len(data),0)
            write_png(target,data)
            check(image_matches(target,entry,data),"Valid cached image rejected")
            with Image.open(target) as img:
                broken=img.copy()
            broken.putpixel((0,1),(32,32,32,32))
            broken.save(target)
            check(not image_matches(target,entry,data),"Invalid cached image accepted")


def verify(game,out):
    cache_checks()
    for name in ["WA2.exe","WA2_chs.exe"]:
        client(game/name)
    check(not (game/"patch.pak").exists(),"Inspect additional patch archive")
    rows=json.loads(subprocess.check_output(["node",Path(__file__).with_suffix(".mjs"),out]))
    check(len(rows)==18346 and rows[0][:3]==["1001","bak","b106010"],"Incomplete story")
    samples={"char":{"set003101","kaz001101"},"bak":{"b103103"},"grp":{"v101301","v102000"}}
    errors=[]
    for bank in ("char","bak","grp"):
        root,ic=[directory(folder/(bank+".pak")) for folder in (game,game/"IC")]
        counts=Counter()
        hits=set()
        for scene,kind,name,url in rows:
            if kind!=bank:
                continue
            key=name.lower()+".tga"
            check(not (game/bank/key).exists(),"Unexpected loose override",bank,key)
            folder="sprites" if bank=="char" else "bgs"
            if key in root:
                archive="bak" if bank=="bak" else "root"
                file=root[key]
            else:
                archive="ic_bak" if bank=="bak" else "ic"
                file=ic[key]
            expected=f"assets/{folder}/{archive}/{file[:-4]}.png"
            if expected!=url:
                errors.append((scene,expected,url))
            if key in root and key in ic and scene.startswith("1"):
                counts["IC shared calls"]+=1
                hits.add(key)
            counts[archive]+=1
        print(bank,dict(counts),"IC shared names",len(hits))
        # Compare representative conflicting pixels, not just URLs or file sizes.
        wanted={root[n+".tga"] for n in samples[bank]}
        for file,raw in assets(game/(bank+".pak"),wanted):
            wanted.remove(file)
            w,h,depth,flags=unpack_from("<HHBB",raw,12)
            check(raw[1:3]==b"\0\2" and depth in (24,32),file)
            mode,channels=("RGBA","BGRA") if depth==32 else ("RGB","BGR")
            src=Image.frombytes(mode,(w,h),raw[18+raw[0]:],"raw",channels,0,1 if flags&32 else -1)
            scope="bak" if bank=="bak" else "root"
            with Image.open(out/"assets"/folder/scope/(file[:-4]+".png")) as image:
                check(src.size==image.size and src.convert("RGBA").tobytes()==image.convert("RGBA").tobytes(),file)
        check(not wanted,"Missing source data",wanted)
    check(not errors,len(errors),"wrong bank",errors[:4])
    print("Both clients, all 18346 story calls and five native pixel comparisons passed")


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
