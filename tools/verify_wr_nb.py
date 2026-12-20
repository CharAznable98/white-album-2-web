"""Read-only WR/NB inventory and compiled cue audit in story LSCR order.

Use --scene 5000 or --positive for individual sites, --json for every location.
Addresses are byte offsets in the unpacked .bnr. webPC is the stable
instruction preceded by the windowClose cue in public/data/scenario.
Neighbors refer to lexical order, which can cross branch or jump boundaries.
"""
from bisect import bisect_left
from collections import Counter, defaultdict
import json
import struct

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_routes import calls, check, native, statements, web_record
from verify_sound_timing import arguments


TARGETS = {143:"WR",233:"NB"}
MESSAGES = {130,131,133}
WAITS = {134,140,168,194,196,213,236}
EXPECTED = {(143,-1,0):3039, (143,60,0):13, (143,120,0):11, (143,180,0):3,
            (233,0,1):113, (233,15,1):124, (233,30,1):9}
# Only commands sharing a WR/NB address. A command owning an ordinary
# instruction at this byte offset is not a prefix.
PREFIXES = {
    141:"voiceStop",143:"windowClose",146:"img",147:"img",150:"shake",
    153:"exposure",156:"spr",157:"spr",167:"seVol",168:"waitSe",171:"chroma",
    176:"overlay",185:"overlay",190:"overlay",195:"clock",196:"sync",
    210:"pan",211:"scale",225:"img",233:"windowClose",236:"timedWait",
}


def symbols(data):
    code, = struct.unpack_from("<I",data)
    names, pos = {}, 4
    while pos<len(data):
        name = data[pos:pos+32].split(b"\0")[0].decode("ascii")
        argc, flag = data[pos+32:pos+34]
        names[code] = name
        if code in TARGETS:
            check((name,argc,flag)==(TARGETS[code],2,1),code,name,argc,flag)
        pos += 120+argc
        code += 1
    check(pos==len(data) and TARGETS.items()<=names.items(),"unexpected function table")
    return names


def stream(data):
    n, = struct.unpack_from("<I",data,8)
    labels = struct.iter_unpack("<II",data[12:12+8*n])
    for stmt,w in statements(data,min(v for k,v in labels if k<9990)):
        # Compound statements may include a control prefix and multiple calls.
        skip = 0
        while w[skip:skip+2]==(0,4):
            skip += 2
        if w[skip:skip+2]==(0,12):
            skip += 3
        body = w[skip:]
        if not body or body[0] not in (2,3,4,5):
            continue
        begin = 0
        for fn,i in calls(body):
            # ELSE occupies its own stable branch PC. WR after ELSE belongs
            # to the next instruction, e.g. 2003 PCs 1229 and 2200.
            yield stmt+4*skip,stmt+4*(skip+i),fn,body[begin:i]
            begin = i+2


def literals(args):
    if len(args)%3 or any(args[n:n+2]!=(5,3) for n in range(0,len(args),3)):
        return None
    return tuple(n if n<2**31 else n-2**32 for n in args[2::3])


def check_prefixes(scene,events,offsets,web):
    expected = defaultdict(list)
    expected_order = defaultdict(list)
    for i,(stmt,addr,fn,args) in enumerate(events):
        if fn not in PREFIXES:
            continue
        pc = bisect_left(offsets,stmt)
        if fn==196:
            # A single original statement can contain VV then WaitTimer.
            if i and events[i-1][0]==stmt and events[i-1][2]==138:
                pc += 1
        elif pc<len(offsets) and offsets[pc]==stmt:
            continue
        expected_order[pc].append(PREFIXES[fn])
        if fn in TARGETS:
            first,second = literals(args)
            expected[pc].append(dict(ev="windowClose",novel=fn==233,frames=first,wait=bool(second)))

    visuals = {int(k):rs for k,rs in web.get("visuals",{}).items()}
    found = {pc:[r for r in rs if r["ev"]=="windowClose"] for pc,rs in visuals.items()
             if any(r["ev"]=="windowClose" for r in rs)}
    check(found.keys()==expected.keys(),scene,"windowClose PCs",found.keys() ^ expected.keys())
    result = {}
    for pc,records in expected.items():
        check(found[pc]==records,scene,pc,"WR/NB arguments",records,found[pc])
        order = [r["ev"] for r in visuals[pc]]
        cues = web.get("audioBefore",{}).get(str(pc),[])
        for cue in reversed(cues):
            offset = cue.get("afterVisual",0)
            check(0<=offset<=len(visuals[pc]),scene,pc,cue)
            order.insert(offset,cue["ev"])
        check(order==expected_order[pc],scene,pc,"ordered cues",expected_order[pc],order)
        result[pc] = order
    return result


def inspect(scene,data,text,web,names):
    _,offsets,rows = native(scene,data,text,Counter())
    check(len(rows)==len(web["ops"]),scene,"stable instruction count")
    events = list(stream(data))
    orders = check_prefixes(scene,events,offsets,web)
    lines = [i for i,e in enumerate(events) if e[2] in MESSAGES]
    waits = [i for i,e in enumerate(events) if e[2] in WAITS]
    def describe(i):
        if i<0 or i>=len(events):
            return None
        stmt,addr,fn,args = events[i]
        pc = bisect_left(offsets,stmt)
        note = dict(fn=fn,name=names.get(fn,str(fn)),statement=stmt,call=addr,webPC=pc)
        if fn in MESSAGES:
            check(args[0]==3 and rows[pc]==("line",args[1]),scene,addr,"dialogue")
            check(web_record(web["ops"][pc])==rows[pc],scene,addr,"dialogue token")
            note["token"] = args[1]
        elif fn in WAITS or fn==132:
            values = literals(args)
            if values is None:
                note["rawExpression"] = args
            else:
                note["args"] = values
        return note

    def surrounding(indices,i):
        j = bisect_left(indices,i)
        return [describe(indices[j-1]) if j else None,
                describe(indices[j]) if j<len(indices) else None]

    for i,(stmt,addr,fn,args) in enumerate(events):
        if fn not in TARGETS:
            continue
        values = literals(args)
        check(values is not None and len(values)==2,scene,addr,args)
        check(struct.unpack_from("<II",data,addr)==(4,fn),scene,addr,"call offset")
        site = describe(i)
        pc = site["webPC"]
        # Verify the stable operations on both sides independently of the
        # scenario compiler. The two combined 196/143 sites also have a
        # preceding sync at the same web PC.
        for j in (pc-1,pc):
            if 0<=j<len(rows):
                check(web_record(web["ops"][j])==rows[j],scene,addr,j,"web alignment")
        prefix = [r["ev"] for r in web.get("visuals",{}).get(str(pc),[])]
        if i and events[i-1][0]==stmt and events[i-1][2]==196:
            ms, = arguments(events[i-1][3],{})
            pos = prefix.index("windowClose")
            check(pos>0 and web["visuals"][str(pc)][pos-1]=={"ev":"sync","ms":round(ms)},
                  scene,addr,"misplaced co-located WaitTimer",ms)
            site["precedingSyncMs"] = round(ms)
        site.update(scene=scene,args=values,visuals=prefix,orderedCues=orders[pc],
                    before=describe(i-1),after=describe(i+1),
                    dialogue=surrounding(lines,i),wait=surrounding(waits,i))
        yield site


def label(note):
    if not note:
        return "-"
    suffix = "#"+str(note["token"]) if "token" in note else ""
    if "args" in note:
        suffix = str(note["args"])
    if "rawExpression" in note:
        suffix = "(expr)"
    return note["name"]+suffix+"@"+str(note["statement"])


def location(site):
    s = site
    return (f'{s["scene"]} stmt={s["statement"]} call={s["call"]} webPC={s["webPC"]} '
            f'{label(s["before"])} -> {s["name"]}{s["args"]} -> {label(s["after"])} '
            f'line=[{", ".join(map(label,s["dialogue"]))}] '
            f'wait=[{", ".join(map(label,s["wait"]))}]')


def verify(args):
    buf, entries = read_kcap(args.game/"ck-gal.pak")
    files = {e.name:e for e in entries}
    names = symbols(files["LFScriptFuncEx.fnc"].payload(buf))
    scenes = {n[:-4] for n in files if n.endswith(".bnr") and n[0] in "1235"}
    data = args.out/"data"
    manifest = json.loads((data/"manifest.json").read_bytes())
    check(scenes=={s for s in manifest["scripts"]["root"] if s[0] in "1235"},"scene list")
    check(not args.scene or args.scene in scenes,"unknown scene",args.scene)
    inventory = {}
    for scene in sorted(scenes):
        web = json.loads((data/"scenario"/(scene+".json")).read_bytes())
        inventory[scene] = list(inspect(scene,files[scene+".bnr"].payload(buf),
                                        files[scene+".txt"].payload(buf),web,names))
    sites = [r for records in inventory.values() for r in records]
    counts = Counter((r["fn"],*r["args"]) for r in sites)
    check(counts==EXPECTED,"WR/NB inventory changed",counts)
    selected = {s:[r for r in rs if not args.positive or r["args"][0]>0]
                for s,rs in inventory.items() if not args.scene or s==args.scene}
    if args.json:
        print(json.dumps(selected,separators=(",",":")))
        return
    if args.scene or args.positive:
        for records in selected.values():
            for site in records:
                print(location(site))
        return
    print("Story scenes checked",len(scenes),"compiled sites and cue orders verified",len(sites),
          "positive first operands",sum(r["args"][0]>0 for r in sites))
    print("Statement/call offsets are bytes. PC is the next web instruction. Neighbors are lexical.")
    for key in sorted(counts):
        group = [r for r in sites if (r["fn"],*r["args"])==key]
        print(f'{len(group)} sites in {len({r["scene"] for r in group})} scenes. First',location(group[0]))
    for fn,name in TARGETS.items():
        group = [r for r in sites if r["fn"]==fn]
        print(name,"preceded by EndMessage",sum(r["before"]["fn"]==132 for r in group),
              "immediate next wait",sum(r["after"]["fn"] in WAITS for r in group),
              "same-statement WaitTimer",sum(r["before"]["statement"]==r["statement"] and
                                              r["before"]["fn"]==196 for r in group))


if __name__=="__main__":
    parser = game_parser(__doc__)
    parser.add_argument("--scene",help="print every WR/NB site in this scene")
    parser.add_argument("--positive",action="store_true",help="show only positive first operands")
    parser.add_argument("--json",action="store_true",help="print the selected inventory as JSON")
    verify(game_args(parser))
