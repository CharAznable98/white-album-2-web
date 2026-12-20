"""Read the supplied clients and compare the date opcodes with each exported scene."""
from collections import Counter
from hashlib import sha256
from struct import unpack_from

from game_paths import game_args, game_parser
from verify_cast import story_calls, web_calls
from verify_routes import check
from verify_window_handlers import read_image

# CAL setup, updater and jump table, VM polling, coordinate constants and
# frame conversion in the reviewed clients. No client code is executed.
ranges = [(0x401320,0x401866), (0x40b340,0x40b7dc), (0x455d00,0x455d42),
          (0x4a1d68,0x4a1dfb), (0x40b09d,0x40b0be)]
reviewed = "cd3617fedc28ec4859954b163f118ed9a1fc84038211a266ec6e94ee49329494"


def client(path):
    data = read_image(path)
    def word(at):
        return unpack_from("<I",data,at)[0]
    check(sha256(b"".join(data[a:z] for a,z in ranges)).hexdigest()==reviewed,
          path.name, "calendar routines changed, inspect this version")
    check(word(word(0x417b31)+4*(203-128))==0x455d00, path.name, "CAL binding")
    # The fifth argument being zero jumps past all sheet and quad creation.
    check(data[0x4013dc:0x4013e0]==bytes.fromhex("39 6c 24 24") and
          0x4013e6+word(0x4013e2)==0x40180b, path.name, "silent CAL")
    check(word(0x40184c)==word(0x4be000)==60,path.name,"default frame rate")
    check(unpack_from("<6I",data,0x40b7c4)==(0x40b37b,0x40b39a,0x40b3ff,0x40b50f,0x40b536,0x40b65d),
          path.name, "setup / fade / rules / hold / leave / cleanup")
    check([word(a) for a in (0x40b6ba,0x40b6e3,0x40b70c,0x40b735,0x40b75e,0x40b787)]
          ==[276,316,356,388,428,476],path.name,"glyph x origins")
    check([unpack_from("<f",data,a)[0] for a in (0x4a23b8,0x4a2500,0x4a1da0,0x4a1d9c)]
          ==[176,192,167,235],path.name,"glyph heights and line origins")
    print(path.name,"CAL 203, 60 Hz: 30 + 30 + 60 + 60 frames, then teardown")


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    for name in ("WA2.exe","WA2_chs.exe"):
        client(args.game/name)
    modes=Counter()
    for scene,raw in story_calls(args.game,{203:("Calender",5,1)}):
        cards=list(web_calls(args.out,scene,"cal"))
        check(len(cards)==len(raw),scene,"CAL count")
        for (pc,_,words),card in zip(raw,cards):
            check(len(words)==15 and all(words[k:k+2]==(5,3) for k in range(0,15,3)),scene,pc,"CAL literals")
            values=[-1 if v==0xffffffff else v for v in words[2::3]]
            check([card[key] for key in ("y","m","d","dow","mode")]==values,scene,pc,card)
            modes[values[-1]]+=1
    check(modes=={0:43,1:189},modes)
    print("Original date calls",dict(modes))
