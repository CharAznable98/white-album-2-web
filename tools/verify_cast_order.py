"""Read-only checks of native actor slots, draw order and a real overlap in 1003.

The census counts candidates in linear portions of the compiled script. It
does not test path reachability or claim each overlap is visible to a player.
"""
from functools import lru_cache
from itertools import combinations
import json
import struct

from PIL import Image, ImageChops

from game_paths import game_args, game_parser
from verify_cast import client_section, SLOTS, story_calls, decode, FUNCTIONS
from verify_overlays import assets
from verify_routes import check


def client(path):
    read=client_section(path)

    def code(at,hexbytes):
        data=bytes.fromhex(hexbytes)
        check(read(at,len(data))==data,path.name,hex(at))

    def call(at,target):
        check(read(at,1)==b"\xe8" and at+5+struct.unpack("<i",read(at+1,4))[0]==target,
              path.name,hex(at),hex(target))

    # Existing cast ID lookup, then first empty 0x74-byte record of eight.
    call(0x4160e7,0x402220)
    code(0x40222f,"0f bf 31 3b f2 74 0c")
    call(0x4163ec,0x402250)
    code(0x402252,"b9 f0 67 52 00 66 83 39 00 74 0c 83 c1 74 40 81 f9 90 6b 52 00 7c ee")
    code(0x4163f1,"8b e8 83 fd 08")
    # CRW sends mode 3, setting state 8. Plate completion retires it.
    code(0x455647,"6a 00 6a 03 51")
    call(0x45564c,0x402610)
    code(0x402633,"83 f9 03 75 19 8d 51 05")
    call(0x40b8ef,0x4026c0)
    code(0x4026d9,"0f b7 06 66 83 f8 08 75 04 6a 00")
    call(0x4026fa,0x402580)
    code(0x4025f7,"6b f6 74 6a 74 6a 00 81 c6 f0 67 52 00")
    # z = priority + 2. Actor handle = slot*2 + buffer + 0x379.
    code(0x416467,"66 8b 4c 24 34 89 86 f8 67 52 00 66 89 8e fe 67 52 00")
    code(0x40e156,"0f bf 46 d8 0f bf 4e fc 83 c0 02 50 8d 94 79 79 03 00 00 52")
    call(0x40e16a,0x449970)
    code(0x43a6a9,"c1 e0 08 66 89 88 ba 3f ab 00")
    # Ascending handles, insert before equal z (JGE), then traverse forward.
    code(0x4422e3,"66 3b 50 01 7d 07")
    code(0x44235b,"43 05 00 01 00 00")
    code(0x442386,"0f b7 84 54 38 14 00 00")
    code(0x442a68,"40 3d 00 08 00 00 89 44 24 24 0f 8c 08 f9 ff ff")


def witness(game,out):
    sample=[(10,1107,4,0),(12,1101,3,0),(11,1101,1,0)]
    calls={17:set(),29:set()}
    for scene,ops in story_calls(game,FUNCTIONS):
        cw=[]
        for _,kind,w in ops:
            args,_=decode(w)
            if kind==155:
                cw.append(tuple(args[:4]))
            if args[0] in calls:
                calls[args[0]].add(scene)
            if kind==156:
                check(args[2]>0,scene,"CR would be confused with CRW")
        if scene=="1003":
            check(any(cw[i:i+3]==sample for i in range(len(cw))),"1003 CW trio")
    check(calls[17] and calls[29] and calls[17].isdisjoint(calls[29]),"shared tan prefix")
    # Test only the alpha plane, with the native bottom-up row numbering.
    left={"tak001107.tga":640,"ioo001101.tga":256}
    seen=set()
    for name,data in assets(game/"IC/char.pak",left):
        check(data[:3]==b"\0\0\2" and struct.unpack_from("<HHBB",data,12)==(768,720,32,0),name)
        alpha=data[21:18+768*720*4:4]
        check(alpha[(719-480)*768+912-left[name]]==255,name,"native overlap")
        with Image.open(out/"assets/sprites/ic"/(name[:-4]+".png")) as img:
            check(img.getchannel("A").transpose(Image.Transpose.FLIP_TOP_BOTTOM).tobytes()==alpha,name)
        seen.add(name)
    check(seen==set(left),"missing overlapping sprites")


def census(out):
    manifest=json.loads((out/"data/manifest.json").read_bytes())

    @lru_cache(maxsize=64)
    def mask(bank,name):
        for scope in (bank,"root" if bank=="ic" else "ic"):
            path=out/"assets/sprites"/scope/(name[:-4]+".png")
            if path.exists():
                with Image.open(path) as im:
                    return im.getchannel("A")
        raise ValueError(name)

    @lru_cache(maxsize=4000)
    def overlap(bank,a,b):
        # Apply the real layout but compare only alpha, without compositing.
        pair=[(mask(bank,name),640+SLOTS[pos]) for name,pos in (a,b)]
        left=max(0,*(c-im.width//2 for im,c in pair))
        right=min(1280,*(c+im.width//2 for im,c in pair))
        if left>=right:
            return False
        alpha=[im.crop((left-c+im.width//2,im.height-720,right-c+im.width//2,im.height))
               for im,c in pair]
        return ImageChops.multiply(*alpha).getextrema()[1]>=192

    affected=set()
    for scene in manifest["scripts"]["root"]:
        bank="ic" if scene in manifest["scripts"]["ic"] else "root"
        p=json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        joins={op["to"] for op in p["ops"] if op["t"]=="branch"} | set(p["entry"].values())
        cast,slots,pending={},{},{}
        linear=False
        for pc,op in enumerate(p["ops"]):
            if pc in joins or op["t"] in ("branch","choice","goto","call","return","end"):
                linear=False
            for r in [*p.get("visuals",{}).get(str(pc),[]),op.get("rec",{})]:
                if r.get("ev")=="img":
                    pending.clear()
                    if r.get("sprClear"):
                        cast.clear()
                        slots.clear()
                        linear=True
                if not linear or r.get("ev")!="spr":
                    continue
                name=r["prefix"]
                if r["show"]:
                    if name in pending:
                        slots[name]=pending.pop(name)
                    if name not in slots:
                        slots[name]=min(set(range(8))-set(slots.values())-set(pending.values()))
                    cast[name]=r
                elif name in cast:
                    if not r["fade"]:
                        pending[name]=slots[name]
                    del cast[name],slots[name]
            if not linear or op["t"]!="line":
                continue
            check(not pending,scene,pc,"deferred removal crossed a text stop")
            for x,y in combinations(cast,2):
                a,b=cast[x],cast[y]
                if slots[x]<slots[y] and a.get("priority")==b.get("priority") and overlap(
                        bank,(a["file"],a["slot"]),(b["file"],b["slot"])):
                    affected.add((scene,pc))
                    break
    counts=len(affected),len({s for s,_ in affected})
    check(("1003",324) in affected and counts==(1298,39),counts)
    print("Native slot order and 1003 overlap passed. Candidate line PCs / scripts:",*counts)


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    for exe in ("WA2.exe","WA2_chs.exe"):
        client(args.game/exe)
    witness(args.game,args.out)
    census(args.out)
