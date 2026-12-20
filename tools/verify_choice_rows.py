"""Pin the reviewed selection handlers and their script/data contracts."""
import hashlib
import json
import struct

from game_paths import game_args, game_parser
from verify_routes import check
from verify_window_handlers import read_image


def verify(path, prompts):
    image = read_image(path)
    def word(address):
        return struct.unpack_from("<I",image,address)[0]

    # 208 registers (label, flag, expected, keep-if-locked). 209 shows
    # the prompt and returns the original slot, independent of row order.
    regions = [(0x401200,0x40120c),(0x4044e0,0x4045c5),(0x404650,0x404ca6),
               (0x404cc0,0x404cf4),(0x405100,0x405106),(0x40a4c5,0x40a501),
               (0x4137ac,0x413901),(0x455dc0,0x455e46)]
    digest = hashlib.sha256(b"".join(image[a:b] for a,b in regions)).hexdigest()
    check(digest=="032dffe4f14ab99f16d578dfa2aed5d728cd741e860588b537eb696e1c93b029",
          path.name,"choice implementation changed, review required")
    table=word(0x417b31)
    check([word(table+4*(fn-128)) for fn in (208,209)]==[0x455dc0,0x455de0],path.name,"choices")
    # 40475f tests the actual flag against the expression. On mismatch
    # 404a01 skips only an unmarked option. The marked row is drawn grey
    # by 404a35..404a76. The input loop 413851 rejects these rows before
    # storing the selected index (4138d7) and setting the seen bit (4138f5).
    check(word(0x4be498)==0xffa0a0a0 and word(0x4be48c)==0xffffffff,"choice colours")
    check(image[0x4a1fb4:0x4a1fb7]==b"%s\0","label format")
    check(image[0x4a2468:].split(b"\0",1)[0]==b"sys_%01d0011.tga","selection mark")
    rect=[struct.unpack_from("<f",image,i)[0] for i in [0x4a1f70,0x4a1f48,0x4a1d94]]
    check(rect==[208,64,40],"selection mark rectangle",rect)
    # 4046d2 chooses a persistent mask by scene index and local group.
    check([word(0x4be4d0+4*i) for i in range(23)]==sorted(prompts),"prompt inventory")
    print(path.name,"choice rows, disabled input, original numbering and prior picks verified")


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    prompts={}
    total=0
    for file in (args.out/"data"/"scenario").glob("[1235]*.json"):
        for op in json.loads(file.read_bytes())["ops"]:
            if op["t"]!="choice":
                continue
            tokens=prompts.setdefault(int(file.stem),set())
            key=op["options"][0]["token"]
            check(key not in tokens,file,"ambiguous saved prompt",key)
            tokens.add(key)
            for opt in op["options"]:
                # verify_routes.py checks keep-if-locked is 1 for every
                # nonzero lock expression, including register references.
                check(opt["flag"]==99 or (opt["flag"],opt["lock"])==(1,1),file,opt)
                total+=1
    check(total==65 and sum(map(len,prompts.values()))==32,"prompt count")
    for name in ("WA2.exe","WA2_chs.exe"):
        verify(args.game/name,prompts)
