"""Check camera controls, chroma PCs and the original grayscale/sepia pairing."""
from bisect import bisect_left
from collections import Counter
import json
import struct
from game_paths import game_parser, game_args
from paks import read_kcap
from verify_routes import check, native, statements


def verify(game, out):
    buf, entries = read_kcap(game/"ck-gal.pak")
    files = {e.name:e for e in entries}
    functions = files["LFScriptFuncEx.fnc"].payload(buf)
    opcode, = struct.unpack_from("<I",functions)
    pos = 4
    symbols = {}
    while pos < len(functions):
        argc, blocking = functions[pos+32:pos+34]
        name = functions[pos:pos+32].split(b"\0",1)[0].decode("ascii")
        symbols[opcode] = (name,argc,blocking)
        opcode += 1
        pos += 120+argc
    check(pos==len(functions), "function table length")
    check(symbols[171]==("SetChromaMode",2,0) and symbols[213]==("WSZ",0,1)
          and symbols[214]==("StopSZR",2,0), "unexpected visual opcodes")

    values = Counter()
    controls = Counter()
    modes = Counter()
    for name,entry in files.items():
        if name[0] not in "1235" or not name.endswith(".bnr"):
            continue
        scene = name[:-4]
        data = entry.payload(buf)
        labels = dict(struct.iter_unpack("<II",data[12:12+8*struct.unpack_from("<I",data,8)[0]]))
        text = files[scene+".txt"].payload(buf)
        tokens = text.split(b",")
        chroma, tone = 255,b""
        expected = []
        changes = []
        for pc,w in statements(data,min(v for k,v in labels.items() if k<9990)):
            if w[-2:]==(4,171):
                check(w[:2]==(5,3) and w[3:6]==(5,3,0),scene,pc,w)
                chroma = w[2]
                values[chroma] += 1
                changes.append((pc, {"ev":"chroma", "v":chroma}))
            elif w[-2:]==(4,172):
                tone = tokens[w[1]].lower()
            elif w[-2:] in ((4,146),(4,147),(4,148),(4,154),(4,225),(4,227),(4,131)):
                # Pairing in source order is separate from the actual 171
                # command, which must survive even at the end of a filter.
                check(chroma==(0 if tone==b"sepia.amp" else 255),scene,pc,chroma,tone)
                modes[(chroma,tone)] += 1
            elif w[-2:]==(4,213):
                expected.append({"ev":"waitCamera"})
                controls["WSZ"] += 1
            elif w[-2:]==(4,214):
                check(w[:2]==w[3:5]==(5,3) and w[2] in (0,1),scene,pc,w)
                expected.append({"ev":"pauseCamera","paused":bool(w[2]),"param":w[5]})
                controls["pause" if w[2] else "resume"] += 1
        program = json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        actual = [r for rs in program.get("visuals",{}).values() for r in rs
                  if r["ev"] in ("waitCamera","pauseCamera")]
        check(actual==expected,scene,expected,actual)
        observed = [(int(pc),r) for pc,rs in program.get("visuals",{}).items()
                    for r in rs if r["ev"]=="chroma"]
        if changes or observed:
            # Original statement addresses, independent of the web compiler.
            # A prefix belongs to the first stable PC after the command.
            _, offsets, _ = native(scene,data,text,Counter())
            targets = [(bisect_left(offsets,addr),record) for addr,record in changes]
            check(observed==targets,scene,"chroma PC or operand mismatch",targets,observed)
    check(values=={0:207,255:211} and controls=={"WSZ":5,"pause":7,"resume":2},values,controls)
    print("Native camera controls and chroma verified",dict(controls),dict(values),dict(modes))


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
