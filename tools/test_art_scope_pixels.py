"""Compare every TGA in both clients' picture banks and loose patches to web PNGs."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from struct import unpack_from
import subprocess
from PIL import Image

from game_paths import game_args, game_parser


def matches(raw, path):
    w,h,depth,flags=unpack_from("<HHBB",raw,12)
    start=18+raw[0]
    direction=1 if flags&32 else -1
    if raw[1:3]==b"\0\2" and depth in (24,32):
        mode,channels=("RGBA","BGRA") if depth==32 else ("RGB","BGR")
        src=Image.frombytes(mode,(w,h),raw[start:],"raw",channels,0,direction)
    elif raw[1:3]==b"\1\1" and depth==8:
        first,n,bits=unpack_from("<HHB",raw,3)
        if first or bits not in (24,32):
            raise ValueError(path)
        stride=bits//8
        plane=start+n*stride
        indices=Image.frombytes("L",(w,h),raw[plane:],"raw","L",0,direction)
        bands=[indices.point(list(raw[start+i:plane:stride])+[0]*(256-n)) for i in (2,1,0)]
        if bits==32:
            bands.append(indices.point(list(raw[start+3:plane:stride])+[0]*(256-n)))
        src=Image.merge("RGBA" if bits==32 else "RGB",bands)
    else:
        raise ValueError(path)
    with Image.open(path) as image:
        mode="RGBA" if "A" in image.mode or "A" in src.mode or "transparency" in image.info else "RGB"
        return src.size==image.size and src.convert(mode).tobytes()==image.convert(mode).tobytes()


def verify(job):
    archive,folder=job
    seen=0
    bad=[]
    with subprocess.Popen(["node",Path(__file__).with_name("test_art_scope_raw.mjs"),archive],
                          stdout=subprocess.PIPE) as child:
        while head:=child.stdout.read(24):
            raw=child.stdout.read(unpack_from("<I",head,20)[0])
            name=head[:20].split(b"\0")[0].decode("cp932")[:-4]
            path=folder/(name+".png")
            if not path.exists() and folder.name.startswith("ic"):
                path=folder.with_name("bak" if folder.name=="ic_bak" else "root")/(name+".png")
            if not matches(raw,path):
                bad.append(name)
                print("Mismatch",folder.name,name,flush=True)
            seen+=1
        if child.wait():
            raise RuntimeError(archive)
    print(folder.parent.name,folder.name,seen,"mismatches",len(bad),flush=True)
    return seen,bad


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    with ThreadPoolExecutor(6) as pool:
        jobs=[(args.game/prefix/(bank+".pak"), args.out/"assets"/kind/scope)
              for bank,kind in [("char","sprites"),("bak","bgs"),("grp","bgs")]
              for prefix,scope in [("","bak" if bank=="bak" else "root"),("IC","ic_bak" if bank=="bak" else "ic")]]
        results=list(pool.map(verify,jobs))
        patches=[p for p in (args.game/"grp").iterdir() if p.suffix.lower()==".tga"]
        failed=[p.name for p in patches if not matches(p.read_bytes(),args.out/"assets/bgs/patch"/(p.stem+".png"))]
        print("patch",len(patches),"mismatches",failed)
        if sum(n for n,_ in results)!=2902 or len(patches)!=35:
            raise SystemExit("Unexpected texture count")
        if failed or any(bad for _,bad in results):
            raise SystemExit("Native texture mismatch")
