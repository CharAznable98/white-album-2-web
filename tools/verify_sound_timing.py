"""Read-only LSCR audit for demo timing, voice fades and grouped sound effects.

Only the independent route audit supplies LSCR delimiters and address mapping.
All audio operands and timer expressions are decoded here from ck-gal.pak.
"""
from bisect import bisect_left
from collections import Counter, defaultdict
import json
import operator
import struct

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_routes import calls, check, native, statements


AUDIO = {141:"voiceStop", 167:"seVol", 168:"waitSe", 235:"voiceVol"}
PREFIXES = {
    143:"windowClose", 233:"windowClose",
    3:"overlayWait", 146:"img", 147:"img", 152:"flash", 153:"exposure",
    156:"spr", 157:"spr", 171:"chroma", 176:"overlay", 177:"overlay", 185:"overlay",
    188:"overlay", 191:"overlay", 195:"clock", 196:"sync", 210:"pan",
    211:"scale", 225:"img", 227:"img", 231:"shake", 236:"timedWait",
}
BINARY = {16:operator.add, 17:operator.sub, 18:operator.mul, 19:operator.truediv}
SE_KEYS = ("ch", "id", "fade", "loop", "vol", "mode")


def arguments(words, registers):
    """Evaluate constant postfix subtrees right to left, preserving arg order."""
    pos = len(words)

    def operand():
        nonlocal pos
        op, value = words[pos-2:pos]
        if op==6 and value in BINARY:
            pos -= 2
            right = operand()
            return BINARY[value](operand(), right)
        if (op,value)==(6,23):
            pos -= 2
            return -operand()
        if (op,value)==(6,27):
            pos -= 7
            check(words[pos]==2 and words[pos+2:pos+5]==(5,3,0),words)
            return registers[words[pos+1]]
        pos -= 3
        check(pos>=0 and words[pos]==5 and op in (3,4),words)
        return struct.unpack("<i" if op==3 else "<f",struct.pack("<I",value))[0]

    result = []
    while pos:
        result.append(operand())
    return result[::-1]


def symbols(data):
    start, = struct.unpack_from("<I",data)
    found, pos = {}, 4
    while pos<len(data):
        name = data[pos:pos+32].split(b"\0")[0].decode("ascii")
        argc, blocking = data[pos+32:pos+34]
        found[start] = (name,argc,blocking)
        pos += 120+argc
        start += 1
    check(pos==len(data))
    for fn, sig in {
        136:("SetDemoMode",2,0), 165:("SEP",6,0), 167:("SEV",3,0), 171:("SetChromaMode",2,0),
        194:("Wait",3,1), 195:("StartTimer",0,0), 196:("WaitTimer",1,1),
        235:("VXV",3,0),
    }.items():
        check(found[fn]==sig,fn,found[fn])


def inspect(scene, data, text, web, counts):
    _, offsets, rows = native(scene,data,text,Counter())
    labels = dict(struct.iter_unpack("<II",data[12:12+8*struct.unpack_from("<I",data,8)[0]]))
    first = min(v for k,v in labels.items() if k<9990)
    demo, anchored = False, False
    lines, deadlines, registers, prepared, active = [], {}, {}, {}, set()
    timers, audio, order, se, relative = defaultdict(list), defaultdict(list), defaultdict(list), {}, {}
    starts = []
    for pc,w in statements(data,first):
        while w[:2]==(0,4):
            pc, w = pc+8,w[2:]
        if w[:2]==(0,12):
            pc, w = pc+12,w[3:]
        if not w or w[0] not in (2,3,4,5):
            continue
        if (w[0]==2 and w[1] in (0,19) and w[2:7]==(5,3,0,6,27)
                and w[-2:] in ((6,0),(6,1))):
            reg = w[1]
            if list(calls(w)):
                registers.pop(reg,None)
            elif not w[-1] or reg in registers:
                value, = arguments(w[7:-2],registers)
                if scene=="3012" and reg==0 and not w[-1]:
                    # This script converts three animation lengths to a timer
                    # offset explicitly: (180+120+860) / 60 * 1000.
                    check(abs(value-1160/60*1000)<.001,scene,pc,value)
                    counts["frameConversions"] += 1
                registers[reg] = value+(registers[reg] if w[-1] else 0)
        if 4 not in w:
            continue
        at, start = bisect_left(offsets,pc),0
        for fn,pos in calls(w):
            args, start = w[start:pos],pos+2
            # A VV and WaitTimer share a statement in four places. The
            # preceding VV occupies a web PC even without a delimiter.
            if fn==138 and (4,196) in zip(w[start:],w[start+1:]):
                at += 1
                counts["voiceBeforeSync"] += 1
            if fn in PREFIXES and (at>=len(offsets) or pc!=offsets[at] or fn in (195,196)):
                order[at].append(PREFIXES[fn])
            if fn==136:
                enable, _ = arguments(args,registers)
                check(enable in (0,1),scene,pc)
                demo = bool(enable)
                counts["mode"] += 1
            elif fn in (130,131,133) and demo:
                check(rows[at]==("line",args[1]) and web["ops"][at]["token"]==args[1],scene,pc,at)
                lines.append(at)
            elif fn==194 and demo and lines and lines[-1]+1==at:
                frames,_,_ = arguments(args,registers)
                relative[at] = frames
            elif fn==195:
                anchored = True
                timers[at].append({"ev":"clock"})
                counts["clock"] += 1
            elif fn==196:
                value, = arguments(args,registers)
                check(anchored and 0<=value<600000,scene,pc,value)
                if lines and lines[-1]+1==at and not timers[at] and demo:
                    deadlines[str(lines[-1])] = round(value)
                timers[at].append({"ev":"sync","ms":round(value)})
                counts["sync"] += 1
            elif fn==139:
                active.add(arguments(args,registers)[-1])
            elif fn==165:
                params = arguments(args,registers)
                ch, sound, fade, loop, vol, mode = params
                se[at] = dict(ev="seCh",**dict(zip(SE_KEYS,params)))
                counts["seCh"] += 1
                key = (ch,sound,loop,vol)
                if mode==1:
                    check(ch not in prepared and not fade,scene,pc,params)
                    prepared[ch] = key
                elif mode==2:
                    if not starts:
                        starts = list(prepared)
                        check(2<=len(starts)<=4,scene,pc,starts)
                        counts["groups"] += 1
                    else:
                        check(se.get(at-1,{}).get("mode")==2,scene,pc,"split launch")
                    check(starts.pop(0)==ch,scene,pc,"group order")
                    check(prepared.pop(ch,None)==key,scene,pc,params)
                    counts["pairs"] += 1
                    counts["pairedFade"] += int(bool(fade))
                else:
                    check(mode==0,scene,pc,params)
            elif fn in AUDIO:
                params = arguments(args,registers)
                rec = {"ev":AUDIO[fn]}
                if fn==235:
                    vol,fade,ch = params
                    check(ch in active,scene,pc,"VXV without VX",ch)
                    rec.update(vol=vol,fade=fade,ch=ch)
                elif fn==141:
                    fade,ch = params
                    active.discard(ch)
                    rec.update(fade=fade,ch=ch)
                elif fn==167:
                    ch,vol,fade = params
                    rec.update(ch=ch,vol=round(vol),fade=fade)
                else:
                    ch,zero = params
                    check(zero==0,scene,pc,params)
                    rec.update(ch=ch)
                audio[at].append(rec)
                order[at].append(AUDIO[fn])
                counts[AUDIO[fn]] += 1

    check(not prepared and not starts,scene,"unpaired SEP",prepared)
    check(web.get("deadlines",{})==deadlines,scene,"deadlines",deadlines,web.get("deadlines"))
    check(web.get("demoLines",[])==lines,scene,"demoLines",lines,web.get("demoLines"))
    for at in lines:
        if str(at) in deadlines:
            continue
        prev = web["ops"][at-1].get("rec",{})
        if prev.get("ev")=="voice" and prev.get("ch")==0 and prev.get("clip"):
            counts["demoVoice"] += 1
        else:
            frames = relative.get(at+1)
            check(frames in (300,360),scene,at,"unexpected relative hold")
            check(frames and web["ops"][at+1]["rec"]=={"ev":"wait","frames":frames},scene,at)
            counts["demoWait"] += 1
    counts["deadlines"] += len(deadlines)
    counts["demoLines"] += len(lines)
    cues = {int(i):a for i,a in web.get("audioBefore",{}).items()}
    visuals = {int(i):v for i,v in web.get("visuals",{}).items()}
    actual_timers = {i:[r for r in v if r["ev"] in ("clock","sync")] for i,v in visuals.items()}
    check(timers=={i:v for i,v in actual_timers.items() if v},scene,"timer order/time",timers,actual_timers)
    check(audio.keys()==cues.keys(),scene,"audio PCs",audio.keys() ^ cues.keys())
    for at,records in audio.items():
        actual = [{k:v for k,v in r.items() if k!="afterVisual"} for r in cues[at]]
        check(actual==records,scene,at,records,actual)
        merged = [r["ev"] for r in visuals.get(at,[])]
        for r in reversed(cues[at]):
            index = r.get("afterVisual",0)
            check(0<=index<=len(visuals.get(at,[])),scene,at,r)
            counts["afterVisual"] += int(index>0)
            merged.insert(index,r["ev"])
        check(merged==order[at],scene,at,"cue order",order[at],merged)
        # 3011/410 and 3210/1445 each put one mixer command after 171.
        counts["chromaWithAudio"] += order[at].count("chroma")
    actual_se = {i:o["rec"] for i,o in enumerate(web["ops"]) if o.get("rec",{}).get("ev")=="seCh"}
    check(actual_se.keys()==se.keys(),scene,"SEP PCs",actual_se.keys() ^ se.keys())
    for at,rec in se.items():
        check(rec==actual_se[at],scene,at,rec,actual_se[at])


def verify(game,out):
    buf, entries = read_kcap(game/"ck-gal.pak")
    files = {e.name:e for e in entries}
    symbols(files["LFScriptFuncEx.fnc"].payload(buf))
    counts = Counter()
    for name,entry in sorted(files.items()):
        if name[0] not in "1235" or not name.endswith(".bnr"):
            continue
        scene = name[:-4]
        web = json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        inspect(scene,entry.payload(buf),files[scene+".txt"].payload(buf),web,counts)
        counts["scenes"] += 1
    for key,value in dict(scenes=182,mode=39,clock=118,sync=231,voiceBeforeSync=4,
                          demoLines=202,deadlines=187,demoVoice=13,demoWait=2,
                          seCh=4596,pairs=37,groups=16,pairedFade=3,voiceVol=7,afterVisual=102,chromaWithAudio=2,
                          seVol=166,voiceStop=136,waitSe=1769,frameConversions=1).items():
        check(counts[key]==value,key,counts[key],value)
    print("Native dialogue, audio order and timer values verified",dict(sorted(counts.items())))


if __name__=="__main__":
    args = game_args(game_parser(__doc__))
    verify(args.game,args.out)
