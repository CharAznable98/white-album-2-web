"""Recheck story transitions, directions, durations and dynamic CG variants from the local game.

Read LSCR, the mode-0 shader and native timing constants and call targets.
Compare native mask channels against the published grayscale PNGs.
No renderer execution, scenario compiler or client patches are involved.
"""
from collections import Counter
import mmap
import struct
import json

from PIL import Image

from game_paths import game_args, game_parser
from paks import Entry
from verify_cast import client_section, story_calls, web_calls
from verify_routes import PICK, check

FUNCTIONS = {
    146: ("B", 9, 1), 147: ("BC", 9, 1), 148: ("V", 9, 1),
    225: ("B2", 11, 1), 227: ("V2", 11, 1),
}


def check_client(path):
    """Check call targets in the supplied two PE32 releases, without executing
    client code. Addresses describe the normal, successfully loaded image path.
    Skip, a disabled graphics feature or a failed image load may bypass it.
    """
    read = client_section(path)
    def value(addr, fmt="I"):
        return struct.unpack("<"+fmt, read(addr,struct.calcsize("<"+fmt)))[0]
    def expect(addr, expected, fmt="I"):
        actual = value(addr,fmt)
        check(actual == expected,path.name,hex(addr),expected,actual)
    def branch(addr,opcode,target):
        # x86 relative branches are measured from the following instruction.
        size = 2 if opcode > 255 else 1
        check(int.from_bytes(read(addr,size),"big")==opcode,path.name,hex(addr),"branch opcode")
        short = 0x70 <= opcode <= 0x7f or opcode == 0xeb
        dest = addr + size + (1 if short else 4) + value(addr+size,"b" if short else "i")
        check(dest==target,path.name,hex(addr),"target",hex(dest),hex(target))

    # Dispatch table, resume branch, initial display call, common poll call.
    # B2/V2 compare argument 11 at 0x18+10*20 with zero before polling.
    for op,handler,resume,start,poll,exit_now in (
        (146,0x454f30,0x454f39,0x454f9d,0x454fac,None),
        (147,0x454fc0,0x454fc9,0x45502d,0x45503c,None),
        (148,0x455050,0x455070,0x455169,0x455178,None),
        (225,0x456130,0x456139,0x456185,0x45619d,0x4561b1),
        (227,0x456250,0x456270,0x45631f,0x456337,0x45635f),
    ):
        expect(0x4c2658+(op-146)*4,handler)
        branch(resume,0x0f85 if op in (148,227) else 0x75,start+8)
        branch(start,0xe8,0x4167e0)
        if exit_now is not None:
            expect(start+10,0x18+10*20)
            expect(start+14,0,"B")
            branch(start+15,0x74,exit_now)
        branch(poll,0xe8,0x401a30)

    busy, code, elapsed, duration = 0x521784,0x521788,0x52178c,0x521790
    expect(0x401a31,busy)
    # The same duration conversion is used on entry and every update.
    branch(0x4171f8,0xe8,0x40ae90)
    branch(0x40b89d,0xe8,0x40ae90)
    branch(0x40ae90,0xe8,0x40ad10)  # skip check
    branch(0x40aef5,0x74,0x40aefa)  # positive duration, no skip
    expect(value(0x40af00),1.0,"f")   # speed
    expect(value(0x40af06),60)        # refresh rate
    expect(value(0x40af0c),60.0,"d") # script frames per second
    # -1 and zero-time transitions converge on the single-frame path.
    branch(0x417203,0x0f84,0x4173c6)
    branch(0x41720d,0x0f84,0x417353)
    branch(0x417359,0x7c,0x4173be)
    branch(0x4173c4,0xeb,0x4173d0)
    expect(0x4173d1,1)
    expect(0x4173d6,duration)

    # Built-ins store the supplied duration. The mask branch rejoins here.
    for n,renderer in ((1,0x40ba80),(12,0x40bb7f),(17,0x40be4b)):
        expect(0x417404+4*value(0x41740c+n-1,"B"),0x417330)
        expect(0x40c694+4*value(0x40c6b4+n+1,"B"),renderer)
    branch(0x41731f,0xeb,0x417330)
    expect(0x417333,0x33c) # duration argument
    expect(0x417338,1)
    expect(0x41733e,code)
    expect(0x417344,elapsed)
    expect(0x41734a,duration)
    branch(0x41734e,0xe9,0x4173df)
    expect(0x4173e0,busy)
    # Per-update tick adds one, tests elapsed < duration and clears busy
    # only on reaching the end. The ordinary render path uses 255 levels.
    branch(0x413f09,0xe8,0x40b890)
    expect(0x40b894,duration)
    expect(0x40b8b3,1)
    expect(0x40b8d0,elapsed)
    expect(0x40b8da,elapsed)
    branch(0x40b8de,0x0f8c,0x40ba3d)
    expect(0x40b91f,busy)
    expect(0x40ba53,255)
    expect(value(0x40bfdf),1/256,"d")

    # Every new plate flips the current slot, without waiting for an
    # asynchronous predecessor. Only completion normalizes the new
    # priority and releases the other drawable. These checks do not imply
    # a framebuffer capture or a particular driver swap-chain policy.
    for a in (0x416822,0x41682f,0x4168e4,0x40b8c1):
        expect(a,0x5216d8)
    check(read(0x41682a,3)==b"\x0f\x94\xc1" and read(0x40b8c9,3)==b"\x0f\x94\xc2",
          path.name,"toggle / complementary slot")
    expect(0x417087,0x1036)
    expect(0x417094,0x105)
    expect(0x41709a,0x409)
    branch(0x4170b4,0xe8,0x449870)
    branch(0x449870,0xe9,0x439850)
    expect(0x40b9b5,255)
    expect(0x40b9c0,0x1035)
    branch(0x40b9ba,0xe8,0x449d80)
    branch(0x40b9c5,0xe8,0x449970)
    branch(0x40b9d7,0xe8,0x449860)
    branch(0x40b9e3,0xe8,0x449860)

    # 12: incoming alpha; outgoing zoom about (640,360). Its x87
    # expression uses elapsed/duration, not the quantized alpha.
    for a in (0x40bb84,0x40bb94,0x40be4d,0x40be5c):
        expect(a,0x409)
    branch(0x40bb89,0xe8,0x449d80)
    expect(value(0x40bbb0),640.0,"f")
    expect(value(0x40bba6),360.0,"f")
    branch(0x40bbb8,0xe8,0x449bf0)
    for a,op in ((0x40bb98,0xda74),(0x40bb9e,0xdee1),(0x40bbc1,0xdcc8),
                 (0x40bbd2,0xdee2),(0x40bbda,0xd844)):
        check(int.from_bytes(read(a,2),"big")==op,path.name,"12 zoom arithmetic",hex(a))
    branch(0x40bbea,0xe8,0x449c30)
    branch(0x40bbf2,0xe8,0x449d20)

    # 17: both plates take the same alpha. Set incoming y to Q and
    # outgoing y to Q-720 where Q=floor(720*(256-alpha)^2/65536).
    for a in (0x40be53,0x40be60):
        expect(a,0x57,"B")  # shared alpha register
    branch(0x40be55,0xe8,0x449d80)
    branch(0x40be62,0xe8,0x449d80)
    expect(0x40be68,256)
    check(read(0x40be6e,3)==b"\x0f\xaf\xc9",path.name,"17 square")
    for a in (0x40be75,0x40be86,0x40bf07):
        expect(a,720)
    expect(0x40be84,16,"B")
    expect(0x40c6cc+4*(17-16),0x40bf06)
    branch(0x40bf22,0xe8,0x449b70)
    check(read(0x40bf27,2)==b"\xf7\xde",path.name,"17 outgoing direction")
    branch(0x40bf31,0xeb,0x40beec)
    branch(0x40bef9,0xe8,0x449b70)

    # Black target texture and per-frame screen clearing are different.
    # The main device Clear call is conditional on a frame flag.
    expect(0x4190db,0x4c221c)
    branch(0x4190e0,0xe8,0x4492e0)
    branch(0x4492e0,0xe9,0x442180)
    branch(0x442229,0x74,0x44224b)
    expect(0x442236,0xac)
    expect(0x442241,0,"B")

    # D3DPRESENT_PARAMETERS in these 32-bit builds. In a normal window
    # the single buffer is preserved by COPY. Fullscreen configures FLIP
    # separately, so this is not a claim about every presentation path.
    params=0xb343cc
    expect(0x44499a,params)
    expect(0x444a00,params+12)  # BackBufferCount
    expect(0x444a04,1)
    for addr in (0x4449d8,0x44329a):  # setup / reset
        expect(addr+2,params+24)  # SwapEffect
        expect(addr+6,3)  # COPY
    expect(0x444a39,params)
    expect(0x444a41,1)
    expect(0x444a48,params+32)  # Windowed
    expect(0x444b26,params+32)
    expect(0x444b2c,params+24)
    expect(0x444b30,2)  # FLIP

    # Draw to either the backbuffer or the separate surface later
    # copied via StretchRect. Normal plates enable vertex alpha blending.
    expect(0x43b995,0xb3443c)
    branch(0x43b999,0x75,0x43b9a1)
    expect(0x43b99d,0xb34000)
    expect(0x43b9a7,0x94)  # SetRenderTarget
    for addr in (0x43e1b0,0x43e30c):
        expect(addr+9,0x88)  # StretchRect
        expect(addr+26,0xb3443c)
    expect(0x439877,1)
    expect(0x439891,0xab3fb8+0x3c)
    check(read(0x43b9ba,4)==b"\x6a\x01\x6a\x1b",path.name,"alpha blend enable")
    expect(0x43b9da,0x3c,"B")
    expect(0x43b9ed,0x43df80)
    expect(0x43df80,0x43b9f1)
    expect(0x43b9ff,5,"B")  # SRCALPHA
    expect(0x43ba01,19,"B")  # SRCBLEND
    expect(0x43ba06,6,"B")  # INVSRCALPHA
    branch(0x43ba07,0xe9,0x43bb5f)
    expect(0x43bb6d,20,"B")  # DESTBLEND

    # Type 3 with bit 0x400 for a reversed mask. The last argument, 1,
    # reaches the decoder as argument 6 and enables the BMP path.
    expect(0x4172da,256)
    branch(0x4172de,0x74,0x4172e5)
    expect(0x4172e1,0x400)
    expect(0x4172e6,1,"B")
    expect(0x4172e8,256)
    expect(0x4172f8,3,"B")
    branch(0x417301,0xe8,0x449610)
    expect(0x44963c,(11+9)*4,"B")
    expect(0x449647,0x51,"B")  # push ecx
    branch(0x449653,0xe8,0x4401b0)
    expect(0x4402a6,255)
    expect(0x44038c,3,"B")
    expect(0x4403a4,0x1c)  # A8
    expect(0x4405a9,0x488+6*4)
    branch(0x4405ad,0x0f84,0x440ecb)
    # Indexed data: palette[index].B goes into the fourth byte.
    expect(0x440705,8,"B")
    branch(0x440708,0x0f85,0x4408bb)
    expect(0x440715,0x1c,"B")
    branch(0x440716,0x0f85,0x4408bb)
    check(read(0x4407b1,3)==b"\x8a\x0c\x8a" and read(0x4407ba,3)==b"\x88\x4f\x03"
          and read(0x4407c4,2)==b"\x2a\xd1",path.name,"indexed alpha / inverse")
    # Other bit depths: copy whole rows with pitch width*bpp/8 and
    # bypass chroma replacement (256), preserving native BGRA alpha.
    expect(0x4408e3,3,"B")
    branch(0x4408f4,0xe8,0x475760)
    branch(0x440a98,0xe8,0x438820)
    expect(0x438828,256)
    branch(0x43882c,0x0f84,0x4389f4)
    expect(0x440d6e,0x15)  # A8R8G8B8
    branch(0x440dda,0xe8,0x47437e)
    check(read(0x440e80,5)==b"\x80\xca\xff\x2a\x10",path.name,"byte inversion")


def check_masks(game,out):
    from verify_overlays import assets
    names=json.loads((out/"data/manifest.json").read_bytes())["bgs"]["root"]
    truecolor={0,20,30,40,50,70,77,78}
    indexed={81,82,100,112}
    for arc,ids in (("grp.pak",truecolor|indexed),("IC/grp.pak",truecolor)):
        wanted={f"f{n:04d}.bmp" for n in ids}
        for name,data in assets(game/arc,wanted):
            n=int(name[1:5])
            bits=32 if n in truecolor else 8
            start,=struct.unpack_from("<I",data,10)
            check(data[:2]==b"BM" and struct.unpack_from("<iiHHI",data,18)==(1280,720,1,bits,0)
                  and start==(54 if bits==32 else 1078),arc,name,"unexpected BMP layout")
            if bits==32:
                gray=data[start+3:start+1280*720*4:4]
            else:
                gray=data[start:start+1280*720].translate(data[54:start:4])
            # f0040.png remains the color overlay for scene 2001.
            stem=name[:-4]+("_mask" if n==40 else "")
            check(stem in names,stem,"manifest")
            with Image.open(out/"assets/bgs/root"/(stem+".png")) as im:
                check(im.mode=="L" and im.size==(1280,720)
                      and im.transpose(Image.Transpose.FLIP_TOP_BOTTOM).tobytes()==gray,
                      arc,name,"mask alpha mismatch")
            wanted.remove(name)
        check(not wanted,arc,"missing masks",wanted)
    print("Native mask channels verified: 12 root, 8 IC")


def check_black_plate(game):
    from verify_overlays import assets
    # Every time-of-day variant of 1004's B(17,0,0,30,...) is a raw
    # opaque black BGR plate. Only inspect the IC versions used here.
    wanted = {f"B00000{i}.tga" for i in range(4)}
    for name,data in assets(game/"IC/bak.pak",wanted):
        check(data[:3]==b"\0\0\2" and struct.unpack_from("<HHB",data,12)==(1280,720,24)
              and data[18:18+1280*720*3]==bytes(1280*720*3),name,"black plate")
        wanted.remove(name)
    check(not wanted,"missing IC black plates",wanted)


def check_shader(path):
    # Only map the archive directory and the short shader. The full archive
    # includes hundreds of MiB of unrelated graphics.
    with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as buf:
        check(buf[:4] == b"KCAP", path.name, "bad header")
        count, = struct.unpack_from("<I", buf, 12)
        for i in range(count):
            offset = 16 + i*44
            flags,name,q,r = struct.unpack_from("<I20s12xII",buf,offset)
            if name.partition(b"\0")[0].lower() == b"pf00.psh":
                source = Entry("pf00.psh",q,r,flags).payload(buf)
                break
        else:
            raise ValueError("Missing mode 0 shader")
    code = []
    for line in source.decode("cp932").splitlines():
        text = line.split("//")[0].split(";")[0].strip().lower()
        if text:
            code.append(text.replace(","," ").split())
    # WA2_chs.exe 0x40BFD7 supplies 2*trunc(255*t)/256-1 to this
    # constant. There must be no multiplier on the mode-0 alpha sum.
    instructions = [args for args in code if len(args)>1 and args[1].startswith("r0")]
    check(len(instructions)==2 and instructions[0] == ["mov","r0","t0"]
          and instructions[1][:2] == ["add","r0.a"]
          and set(instructions[1][2:]) == {"t1.a","c0.a"}, path.name,"unexpected shader")


def operands(w, pick):
    # The first five operands are transition, image, variant, duration, shader.
    # Include unary minus and postfix additions before advancing the argument
    # cursor. The rest is unrelated camera positioning.
    args = []
    i = 0
    while len(args)<5:
        if w[i:i+2] == (5,3):
            n = w[i+2]
            args.append(n if n < 2**31 else n-2**32)
            i += 3
        elif w[i:i+2] == (6,23):
            args[-1] = -args[-1]
            i += 2
        elif w[i:i+2] == (6,16):
            rhs = args.pop()
            args[-1] += rhs
            i += 2
        elif w[i:i+len(PICK)] == PICK:
            args.append(pick)
            i += len(PICK)
        else:
            raise ValueError(("unexpected transition expression",w))
    return args


def verify(game,out):
    for name in ("WA2.exe","WA2_chs.exe"):
        check_client(game/name)
    check_shader(game/"grp.pak")
    check_shader(game/"IC/grp.pak")
    check_black_plate(game)
    check_masks(game,out)
    counts, masks, durations = Counter(), Counter(), Counter()
    waits = Counter()
    alternates, scenes = 0, 0
    for scene,records in story_calls(game,FUNCTIONS):
        scenes += 1
        actual = list(web_calls(out,scene,"img"))
        check(len(records)==len(actual),scene,"image count",len(records),len(actual))
        for (pc,op,w),rec in zip(records,actual):
            code,image,variant,fade,mode = operands(w,0)
            check(image != -1,scene,pc,"special image handler")
            blocking = True
            if op in (225,227):
                check(w[-3:-1] == (5,3) and w[-1] in (0,1),scene,pc,"wait operand",w)
                blocking = bool(w[-1])
            check(rec.get("wait",True) is blocking,scene,pc,"wait",blocking,rec)
            waits[FUNCTIONS[op][0],blocking] += 1
            check((rec["transition"],rec["fade"])==(code,fade),scene,pc,code,fade,rec)
            counts[code] += 1
            if code in (-1,12,17):
                durations[code,fade] += 1
            if code in (12,17):
                check(blocking,scene,pc,"unexpected asynchronous built-in")
            if code==17:
                check((scene,op,image,variant)==("1004",146,0,0) and rec.get("clear"),
                      scene,pc,"upward slide target")
            if code>=128:
                check(mode==0,scene,pc,"unknown shader mode",mode)
                masks["reverse" if code & 256 else "forward"] += 1
            alternate = operands(w,1)
            if alternate[2] != variant:
                check(op==148 and scene=="3904" and alternate==[code,image,variant+1,fade,mode],scene,pc,alternate)
                for field,n in (("stems",variant),("alternateStems",variant+1)):
                    name = str(image*10+n)
                    check(rec.get(field)==["v"+name,name],scene,pc,field,name,rec)
                alternates += 1
            else:
                check("alternateStems" not in rec,scene,pc,"unexpected alternate",rec)
    check(scenes==182 and sum(counts.values())==7236 and counts[1]==6912,scenes,counts)
    check(durations=={(-1,30):174,(12,30):39,(12,60):3,(12,90):3,(17,30):1},durations)
    check(masks=={"forward":91,"reverse":13} and alternates==5,masks,alternates)
    check(waits=={("B",True):4881,("BC",True):1454,("V",True):346,
                  ("B2",True):10,("B2",False):504,("V2",True):2,("V2",False):39}, waits)
    print("Native image timing verified: 6693 blocking / 543 asynchronous",dict(waits))
    print("Native transitions passed",dict(sorted(counts.items())),dict(masks),"dynamic CGs",alternates)


if __name__ == "__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
