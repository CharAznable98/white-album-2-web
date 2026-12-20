"""Read-only, independent comparison of story control with the native LSCR.

Read the pack directly and retain the native postfix expressions verbatim.
Encode only the web side back to LSCR. No parser, condition evaluator, offset
map or expected route is imported from the scenario compiler.
"""
from bisect import bisect_left
from collections import Counter
from game_paths import game_args, game_parser
import json
import struct

from paks import read_kcap


PICK = (2, 0, 5, 3, 0, 6, 27)  # L[0][0]
BINARY = {"eq":8, "lt":9, "gt":10, "ge":12, "or":14, "add":16}
# Only the event category is used to count positions occupied by presentation
# commands in the stable web address space. No presentation values are read.
EFFECTS = {
    138:"voice", 139:"voice", 140:"waitVoice", 146:"img", 147:"img", 148:"img",
    150:"shake", 154:"spr", 155:"spr", 158:"bgm", 159:"bgmStop", 161:"bgmVol",
    164:"se", 165:"seCh", 166:"seChEnd", 170:"tod", 173:"weather", 174:"weather",
    175:"weatherStop", 194:"wait", 203:"cal", 220:"novel", 221:"novel",
}


def check(ok, *detail):
    if not ok:
        raise ValueError(detail)


def postfix(expr):
    if type(expr) is int:
        return (5, 3, expr)
    kind, *args = expr
    if kind == "pick" and not args:
        return PICK
    if kind == "g" and len(args) == 1:
        return (1, args[0])
    if kind == "flag" and len(args) == 1:
        return (*postfix(args[0]), 4, 198)
    left, right = args
    return (*postfix(left), *postfix(right), 6, BINARY[kind])


def web_record(op):
    """Represent control records in the bytecode domain of the input pack."""
    kind = op["t"]
    if kind == "branch":
        return kind, postfix(op["test"]) if "test" in op else None, op["to"]
    if kind == "choice":
        return kind, tuple((o["token"],o["flag"],postfix(o["lock"])) for o in op["options"])
    if kind == "set":
        return kind, (1,op["key"],*postfix(op["value"]),6,int(op["add"]))
    if kind == "flag":
        return kind, (*postfix(op["key"]),5,3,op["value"],4,199)
    if kind in ("call","goto"):
        return kind, op["scene"], op["label"]
    if kind in ("line","speaker","filter"):
        return kind, op["token"]
    if kind == "effect":
        return kind, op["rec"]["ev"]
    if kind in ("movie","return","decrement","end"):
        return (kind,)
    raise ValueError(op)


def statements(data, start):
    """Return byte offsets and complete statements from the word stream."""
    raw = struct.unpack_from("<%dI" % ((len(data)-start)//4), data, start)
    first = 0
    for i, v in enumerate(raw):
        if v == 30 and i > first and raw[i-1] == 6:
            yield start + first*4, raw[first:i-1]
            first = i+1
    # A trailing un-delimited RETURN is the end-of-stream destination.
    check(raw[first:] in ((),(0,1)), "unexpected LSCR trailer",raw[first:first+8])
    yield start + first*4, ()


def calls(words):
    """Inspect typed operands so that a literal 4 is never a function call."""
    i = 0
    while i+1 < len(words):
        kind, value = words[i:i+2]
        if kind == 4:
            yield value, i
        i += 3 if kind == 5 else 2


def native(scene, data, text, counts):
    signature, _, n = struct.unpack_from("<4sII", data)
    check(signature==b"LSCR", scene, "header")
    labels = dict(struct.iter_unpack("<II", data[12:12+8*n]))
    # 999x are the shared subroutines before the story, e.g. timer functions.
    entries = {k:v for k,v in labels.items() if k<9990}
    check(0 in entries, scene, "missing story entry")
    tokens = text.split(b",")
    rows, addresses, choices, alternates = [], [], [], {}
    boundaries = set(entries.values())
    switch = False
    group = 0

    def emit(*record):
        addresses.append(pc)
        rows.append(record)

    def conditional(test, other, end):
        if other:
            alternates[other] = end
        # The story stream excludes replay, frame-loop and skip handlers.
        # Keep these explicitly separate from verified story predicates.
        if test[:2] in ((4,222),(4,205),(4,238)) or (test[0]==2 and test[1] in (5,6,7,8,26)):
            counts["non_story_tests"] += 1
            test = (5,3,0)
        else:
            counts["story_tests"] += 1
        emit("branch",test,other+8 if other else end)

    for pc,w in statements(data,min(entries.values())):
        boundaries.add(pc)
        while w[:2] in ((0,4),(0,3)):
            end = alternates.pop(pc)
            emit("branch",None,end)
            pc += 8
            boundaries.add(pc)
            if w[1]==3:
                check(w[-2:]==(0,13),scene,pc,"else-if")
                conditional(w[3:-2],w[2],end)
                w = ()
            else:
                w = w[2:]
        if not w:
            continue
        if w[:2]==(0,2):
            check(w[-2:]==(0,13),scene,pc,"if")
            conditional(w[4:-2],w[2],w[3])
            continue
        if w[:2] in ((0,7),(0,8),(0,10)):
            switch = w[1]!=10
            continue
        if w[:2]==(0,12):
            if w[2]>pc and not switch:
                emit("branch",None,w[2])
            pc += 12
            boundaries.add(pc)
            w = w[3:]
        if not w:
            continue
        if w[:2]==(0,1):
            emit("return")
        elif w[0]==1 and w[1]>=5:
            emit("set",w)
        elif w[-2:]==(4,199):
            emit("flag",w)
        elif w[-2:]==(4,208):
            check(w[0]==3 and w[2:4]==(5,3) and w[-5:-3]==(5,3),scene,pc,"option")
            lock = w[5:-5]
            check(w[-3]==int(lock!=(5,3,0)),scene,pc,"native lock marker",w)
            check(tokens[w[1]].strip(),scene,pc,"empty label")
            choices.append((w[1],w[4],lock))
            counts["options"] += 1
        elif w[:7]==PICK and w[10:12]==(4,209):
            # The client assigns the zero-based SetSelect result + 1 to L[0].
            check(choices and w[7:]==(5,3,group,4,209,5,3,1,6,16,6,0),scene,pc,"choice",w)
            emit("choice",tuple(choices))
            choices.clear()
            group += 1
        elif w==(*PICK,5,3,1,6,2):
            emit("decrement")
        elif w[0]==3 and w[-2:] in ((4,0),(4,1)):
            target = tokens[w[1]].decode("ascii").lower()
            if target not in ("catch","catch2","catch3"):
                emit("call" if w[-1] else "goto",target,w[4])
        elif w[-2:] in ((4,5),(4,197)):
            emit("return" if w[-1]==5 else "end")
        elif w[0] in (2,3,4,5):
            start = 0
            for fn,index in calls(w):
                command = w[start:index]
                start = index+2
                if fn in (130,131,133,144,172):
                    token = command[1] if command[:1]==(3,) else 0
                    emit({144:"speaker",172:"filter"}.get(fn,"line"),token)
                elif fn==193:
                    emit("movie")
                elif fn in EFFECTS:
                    # Staged refresh / special camera calls and the extra
                    # shake family are visual prefixes with no PC of their own.
                    if fn in (146,147) and (command[5:6]==(0xfffffffe,) or command[-2:]==(6,18)):
                        continue
                    if fn==150 and command[2] not in (1,9):
                        continue
                    emit("effect",EFFECTS[fn])
    check(not choices and not alternates,scene,"unterminated controls",alternates)
    for i,row in enumerate(rows):
        if row[0]=="branch":
            target = row[2]
            check(target in boundaries,scene,addresses[i],"unaligned target",target)
            rows[i] = (*row[:2],bisect_left(addresses,target))
    return {str(k):bisect_left(addresses,v) for k,v in entries.items()}, addresses, rows


def verify(game, out):
    buf, entries = read_kcap(game / "ck-gal.pak")
    files = {entry.name:entry for entry in entries}
    scenes = {name[:-4] for name in files if name.endswith(".bnr") and name[0] in "1235"}
    data = out / "data"
    listed = {s for s in json.loads((data/"manifest.json").read_bytes())["scripts"]["root"] if s[0] in "1235"}
    check(scenes==listed, "scene inventory",sorted(scenes ^ listed))
    counts = Counter()
    targets = []
    native_entries = {}
    for scene in sorted(scenes):
        entries, offsets, rows = native(scene,files[scene+".bnr"].payload(buf),
                                        files[scene+".txt"].payload(buf),counts)
        native_entries[scene] = entries
        web = json.loads((data/"scenario"/(scene+".json")).read_bytes())
        check(web["entry"]==entries,scene,"entry",entries,web["entry"])
        original=files[scene+".bnr"].payload(buf)
        skip=[]
        for i,pos in enumerate(offsets):
            if rows[i][0]!="branch" or original[pos:pos+8]!=struct.pack("<II",0,2):
                continue
            kind,query=struct.unpack_from("<II",original,pos+16)
            if kind==4 and query==238:
                skip.append(i)
                counts["skip_paths"]+=1
            elif kind==4 and query==205:
                # These only set loop counters, folded into overlay animations.
                check(rows[i][2]==i+1,scene,pos,"unhandled skip target")
                counts["skip_loops"]+=1
        check(skip==web.get("skipBranches",[]),scene,"skip branch PCs",skip)
        for i,(expected,op) in enumerate(zip(rows,web["ops"])):
            actual = web_record(op)
            check(actual==expected,scene,"LSCR",offsets[i],"web",i,"native",expected,"web",actual)
            counts[expected[0]] += 1
            if expected[0] in ("goto","call"):
                targets.append((scene,expected[1],expected[2]))
        check(len(rows)==len(web["ops"]),scene,"row count",len(rows),len(web["ops"]))
        counts["scenes"]+=1
        counts["entries"]+=len(entries)
    for scene,target,label in targets:
        check(str(label) in native_entries.get(target,{}),
              scene,"missing destination",target,label)
    check((counts["choice"],counts["options"])==(32,65),"choice inventory",counts)
    check(counts["skip_paths"]==1 and counts["skip_loops"]==11,"skip inventory",counts)
    print("Native route control and destination offsets verified",dict(sorted(counts.items())))


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
