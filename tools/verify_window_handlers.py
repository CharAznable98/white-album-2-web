"""Verify the WR and NB presentation findings in the supplied PC clients.

Read-only comparison of specific reviewed PE32 code regions and embedded
presentation constants. The image is never loaded or executed. A different
build must be inspected on its own before applying the observations below.
"""
import hashlib
import struct

from game_paths import game_args, game_parser
from verify_routes import check

# Branches in the two cue handlers and frame updater were reviewed offline.
# Pin only those routines, not unrelated regions or the full executable.
REVIEWED = [
  (0x402890,0x4028a6), (0x402c4c,0x402ca4), (0x402cd0,0x402e0c),
  (0x40320a,0x40329b), (0x4033b0,0x40345e),
  (0x40a3d3,0x40a44d), (0x40ae90,0x40af15), (0x40e1e0,0x40e2cc),
  (0x410430,0x41055e), (0x411cae,0x411ce9), (0x411fbb,0x412126),
  (0x433318,0x433382), (0x43b4b0,0x43b575),
  (0x453d38,0x453d64), (0x453fd4,0x453ff4), (0x454332,0x45433a),
  (0x454bd0,0x454bfc), (0x454c40,0x454c6c), (0x454cc0,0x454cd5),
  (0x454e80,0x454e9a), (0x4565b0,0x4565ee),
]
DIGEST = "05e98f68fb45af7c963432eca006061a69ccf7670592975a847eecd0184cd191"


def read_image(path):
    """Map file-backed PE sections, using a fixed read-only analysis range."""
    data = path.read_bytes()
    pe, = struct.unpack_from("<I",data,60)
    check(data[pe:pe+6]==b"PE\0\0\x4c\x01",path.name,"expected x86 PE")
    sections, = struct.unpack_from("<H",data,pe+6)
    optional, = struct.unpack_from("<H",data,pe+20)
    base, = struct.unpack_from("<I",data,pe+24+28)
    check(base==0x400000,path.name,"unexpected image base")
    image = bytearray(0x500000)
    for i in range(sections):
        header = pe+24+optional+i*40
        rva,size,raw = struct.unpack_from("<III",data,header+12)
        addr = base+rva
        if not size or addr>=len(image):
            continue
        check(raw+size<=len(data),path.name,"bad section")
        length = min(size,len(image)-addr)
        image[addr:addr+length] = data[raw:raw+length]
    return bytes(image)


def verify(path):
    image = read_image(path)
    digest = hashlib.sha256(b"".join(image[a:b] for a,b in REVIEWED)).hexdigest()
    check(digest==DIGEST,path.name,"different window routines, review required")

    def integer(addr):
        return struct.unpack_from("<I",image,addr)[0]

    def direct_call(addr,target):
        check(image[addr]==0xe8 and (addr+5+integer(addr+1))&0xffffffff==target,
              path.name,"unexpected call at",hex(addr))

    def name(addr):
        return image[addr:addr+32].split(b"\0")[0].decode("ascii")

    check(name(integer(0x417b36))=="LFScriptFuncEx.fnc","function table")
    table = integer(0x417b31)
    for fn,address in {130:0x454bd0,131:0x454c40,133:0x454cc0,143:0x454e80,
                       220:0x456030,233:0x4565b0}.items():
        check(integer(table+4*(fn-128))==address,path.name,"opcode",fn)

    # 453d56..5f zeroes the callback frame. 453fe0..ee reads its first
    # word for re-entry. Returning 1 yields this VM step (454332..33a).
    # WR never writes the re-entry word. It clears the text on entry and
    # advances the window's alpha in the same updater as a simultaneous wait.
    direct_call(0x454e8c,0x40e1e0)
    direct_call(0x40e1f2,0x402890)
    direct_call(0x40289a,0x449c70)
    direct_call(0x410443,0x40ae90)
    check(integer(0x402896)==0x443 and integer(0x412002)==0x40d,"WR layer IDs")
    # 411cae..dc uses duration-counter. The 411fbb loop scales the
    # window layers, including the two primary textures at 40d/40e.
    direct_call(0x412006,0x449d80)
    direct_call(0x412021,0x449d80)

    # NB requests target 1 only once. 4565d6 polls 403280 on a nonzero
    # second argument. 4104fd..514 computes A-floor(A*step/duration).
    direct_call(0x4565c1,0x403240)
    direct_call(0x4565d6,0x403280)
    direct_call(0x4104c4,0x40ae90)
    direct_call(0x4104dc,0x449c70)
    direct_call(0x410556,0x449d80)
    check(integer(0x4104d8)==0x443 and integer(0x410552)==0x41d,"NB layer IDs")
    check(integer(0x4104ff)==0x4be084,"novel alpha source")
    for call in (0x454bdf,0x454c4f,0x454cc5):
        direct_call(call,0x403240)
        check(image[call-3]==0 and image[call-1]==30,"novel reopening")

    # Normal speed: duration * coefficient * refresh / 60. A separate
    # fast-skip path can return zero. These values describe default playback.
    refresh = integer(integer(0x40af06))
    speed, = struct.unpack_from("<f",image,integer(0x40af00))
    short,long,divisor = [struct.unpack_from("<d",image,integer(addr))[0]
                          for addr in (0x40aeb8,0x40aede,0x40af0c)]
    check((refresh,speed,short,long,divisor)==(60,1,15,30,60),"time base")
    params = {name(integer(addr+6)):integer(addr+1)
              for addr in (0x433318,0x433332,0x43334f,0x433369)}
    check(params==dict(win_alpha=207,win_alpha_vis=134,win_alpha_novel=134,
                       win_alpha_command=134),"alpha defaults")
    textures = {integer(0x40a407):name(integer(0x40a3e2))%0,
                integer(0x40a444):name(integer(0x40a41c))%0}
    plates = [textures[integer(addr)] for addr in (0x402d17,0x402d9c)]
    rect = struct.unpack_from("<4f",image,0x4a1f64)
    check(plates==["sys_00001.tga","sys_00000.tga"] and rect==(16,496,1248,208),"window art")
    print(path.name,"WR yields once, NB polls if requested",
          "default ms",{n:round((short if n==-1 else n)*1000/divisor) for n in (-1,0,15,30,60,120,180)})
    print("Window bottom to top",plates,rect,params)


if __name__=="__main__":
    args = game_args(game_parser(__doc__))
    clients = [args.game/n for n in ("WA2.exe","WA2_chs.exe") if (args.game/n).is_file()]
    check(clients,"No matching client image")
    for client in clients:
        verify(client)
