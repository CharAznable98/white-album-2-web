"""Compile LSCR story control and presentation into a single indexed stream."""
import json
import struct
from bnr import statements, presentation
from timing import timed_body
from overlays import overlay

LOCAL = [2, 0, 5, 3, 0, 6, 27]


def expression(words):
    """Postfix operators used in story tests. L[0] holds the last selection."""
    stack = []
    i = 0
    while i < len(words):
        kind, arg = words[i:i+2]
        if kind == 5 and arg == 3:
            stack.append(words[i+2])
            i += 3
        elif kind == 1:
            stack.append(["g", arg])
            i += 2
        elif words[i:i+7] == LOCAL:
            stack.append(["pick"])
            i += 7
        elif (kind, arg) == (4, 198):
            stack.append(["flag", stack.pop()])
            i += 2
        elif kind == 6:
            op = {8: "eq", 9: "lt", 10: "gt", 12: "ge", 14: "or", 16: "add"}[arg]
            right, left = stack.pop(), stack.pop()
            stack.append([op, left, right])
            i += 2
        else:
            raise ValueError(words)
    assert len(stack) == 1, words
    return stack[0]


def resolve_backgrounds(program):
    """Propagate time of day along actual control flow, not source order.

    A branch may jump over a lighting change in the other arm. All story
    jumps are forward within a program, so each PC needs just one visit.
    """
    ops = program["ops"]
    times = [set() for _ in range(len(ops)+1)]
    for entry in program["entry"].values():
        times[entry].add(None)
    for i, op in enumerate(ops):
        current = times[i]
        if not current:
            continue
        for rec in [*program.get("visuals",{}).get(i,[]), op.get("rec",{})]:
            if rec.get("ev") == "tod":
                current = {rec["v"]}
            elif rec.get("layer") == "bak" and rec.get("stems"):
                if len(current)>1:
                    raise ValueError(("Ambiguous lighting at PC", i, current))
                time = next(iter(current))
                if time is not None:
                    rec["stems"] = [rec["stems"][0][:-1]+str(time)]
        if op["t"] == "branch":
            assert op["to"]>i, (i,op)
            times[op["to"]].update(current)
            if "test" not in op:
                continue
        if op["t"] not in ("goto","return","end"):
            times[i+1].update(current)




def compile_scene(scene, payload, text, out, sound):
    if not scene[0].isdigit() or scene == "9999":
        dest = out / "data/scenario"
        dest.mkdir(exist_ok=True, parents=True)
        (dest / (scene + ".json")).write_text('{"entry":{"0":0},"ops":[{"t":"end"}]}')
        return
    assert payload[:4] == b"LSCR"
    labels = dict(struct.iter_unpack("<II", payload[12:12+8*struct.unpack_from("<I",payload,8)[0]]))
    tokens = text.split(",")
    ops, offsets, ends, options = [], {}, {}, []
    visuals = {}
    pc = labels.get(10, labels[0]) if scene == "1012_030_2" else labels[0]
    # The 10 entry in 1012_030_2 precedes its ordinary entry.
    # Keep transition calls at their original PC without renumbering saves.
    interludes = {}

    replay_switch = False
    tod = 0
    local_tracks = {}
    audio_before = {}
    clock_vars = {}
    overlay_vars = {}
    pages, prior = {}, []
    demo, demo_lines = False, []
    skip_branches = []
    novel = False
    inserted = []
    for body in statements(payload, pc):
        pos = pc
        pc += 4 * (len(body)+2)
        offsets[pos] = len(ops)
        while body[:2] in ([0, 4], [0, 3]):
            # ELSE/ELSEIF can prefix another instruction, even another ELSE.
            end = ends[pos]
            ops.append(dict(t="branch", to=end))
            pos += 8
            offsets[pos] = len(ops)
            if body[1] == 3:
                body = [0, 2, body[2], end] + body[3:]
            else:
                body = body[2:]
        if not body:
            continue
        if body[-2:]==[4,136]:
            # SetDemoMode brackets lines paced by a timer, voice or plain wait.
            demo = bool(body[2])
            continue
        # A compiler statement may contain a second command after a timing
        # expression or after the back edge of a completed animation loop.
        old = body
        if body[:2] == [0,12] and body[2] < pos and len(body)>3:
            body = body[3:]
            offsets[pos+12] = len(ops)
        body = timed_body(body, clock_vars, visuals, len(ops))
        if not body:
            continue
        layer = overlay(body, tokens, overlay_vars)
        if layer:
            visuals.setdefault(len(ops), []).append(layer)
        if body[-2:] == [4,153] and len(body)>14:
            # FB takes three channel values. In these sequences the zeros
            # inside the register operands are subscripts, not black.
            slot = body[4]
            assert body[3:-2] == [2,slot,5,3,0,6,27]*3, (scene,pos,body)
            if slot == 26:
                # The zoom loop's release already runs this FB on each tick.
                assert layer and layer["ev"]=="overlayWait" and layer["release"]
                continue
            assert slot == 0 and slot in clock_vars, (scene,pos,slot)
            level = int(clock_vars[slot])
            assert 0 <= level <= 255
            body = body[:3] + [5,3,level]*3 + [4,153]
        if body != old and old[-2:] != [4,144] and body[-1] in (130,131,133,144) and body[-2] == 4:
            inserted.append(len(ops))
        pair = body[:2]
        if pair in ([0, 7], [0, 8]):
            # Scene replay entry dispatch. Story play always uses mode 0.
            replay_switch = True
        elif pair == [0, 10]:
            replay_switch = False
        elif pair == [0, 2]:
            other, end = body[2:4]
            if other:
                ends[other] = end
            test = body[4:-2]
            # GetSkip2 selects a shorter mix/transition during fast-forward.
            # Its normal-play predicate stays false at the same save address.
            if test == [4,238]:
                skip_branches.append(len(ops))
            # Frame-loop and replay predicates have no story-mode side effects.
            if test[:1] == [4] or (test[0] == 2 and test[1] != 0):
                test = [5, 3, 0]
            ops.append(dict(t="branch", test=expression(test), to=other+8 if other else end))
        elif pair == [0, 12] and not replay_switch and body[2] > pos:
            ops.append(dict(t="branch", to=body[2]))
        elif pair == [0, 1]:
            ops.append(dict(t="return"))
            offsets[pos + 16] = len(ops)  # next label may begin at the delimiter
        elif body[0] == 1 and 5 <= body[1] <= 28:
            assert body[-2:] in ([6,0], [6,1]), body
            ops.append(dict(t="set", key=body[1], add=bool(body[-1]), value=expression(body[2:-2])))
        elif body[:1] == [2] and body[2:9] == [5,3,0,6,27,5,3] and body[10:] == [6,0]:
            # Scene 3008 puts constant track numbers in two local slots.
            local_tracks[body[1]] = body[9]
        elif body[-2:] == [4, 199]:
            ops.append(dict(t="flag", key=expression(body[:-5]), value=body[-3]))
        elif body[-2:] == [4, 208]:
            assert body[:1] == [3] and body[2:4] == [5,3]
            options.append(dict(token=body[1], flag=body[4], lock=expression(body[5:-5])))
        elif body[:7] == LOCAL and body[10:12] == [4,209]:
            assert options and body[10:] == [4,209,5,3,1,6,16,6,0], body
            ops.append(dict(t="choice", options=options))
            options = []
        elif body[:7] == LOCAL and body[7:] == [5,3,1,6,2]:
            ops.append(dict(t="decrement"))
        elif body[0] == 3:
            token, fn = body[1], body[-1]
            assert token < len(tokens), (scene, pos, token)
            if fn in (130, 131, 133):
                # Last argument 0 appends this string to the previous text
                # window, sometimes after a sprite or voice change.
                if body[-3] != 0:
                    prior = []
                if novel or prior:
                    pages[len(ops)] = dict(novel=novel, before=list(prior))
                prior.append(token)
                if demo:
                    demo_lines.append(len(ops))
                ops.append(dict(t="line", token=token))
            elif fn == 144:
                ops.append(dict(t="speaker", token=token))
            elif fn == 172:
                ops.append(dict(t="filter", token=token))
            elif fn == 193:
                ops.append(dict(t="movie", id=int(tokens[token][2:])))
            elif fn in (0, 1):
                dest = tokens[token].lower()
                if dest in ("catch", "catch2", "catch3"):
                    assert len(ops) not in interludes
                    interludes[len(ops)] = dict(script=dest,label=body[4])
                else:
                    ops.append(dict(t="call" if fn else "goto", scene=dest, label=body[4]))
        elif body[-2:] == [4,144]:
            ops.append(dict(t="speaker", token=0))
        elif body[-2:] in ([4,5], [4,197]):
            ops.append(dict(t="return" if body[-1] == 5 else "end"))
        else:
            if body[:1] == [2] and body[2:7] == [5,3,0,6,27] and body[-2:] == [4,158]:
                body = [5,3,local_tracks[body[1]]] + body[7:]
            for rec in presentation([body], tod):
                if rec.pop("_audio", False):
                    # Multiple waits and mixer commands can share one save PC.
                    # Retain their source order even if the first wait yields.
                    if len(ops) in visuals:
                        rec["afterVisual"] = len(visuals[len(ops)])
                    audio_before.setdefault(len(ops), []).append(rec)
                    continue
                if rec.pop("_visual", False):
                    # Supplement the following instruction without changing the
                    # absolute offsets used by existing saves and branch labels.
                    visuals.setdefault(len(ops), []).append(rec)
                    continue
                sound.bind(scene, rec)
                if rec["ev"] == "tod":
                    tod = rec["v"]
                if rec["ev"] == "novel" and not rec["ero"]:
                    novel = bool(rec["flag"])
                    prior = []
                if rec["ev"] != "line":
                    ops.append(dict(t="effect", rec=rec))
    assert not options, (scene, options)
    offsets[pc] = len(ops)
    for op in ops:
        if op["t"] == "branch":
            assert op["to"] in offsets, (scene, op)
            op["to"] = offsets[op["to"]]
    dest = out / "data/scenario"
    dest.mkdir(exist_ok=True, parents=True)
    obj = dict(entry={k: offsets[v] for k,v in labels.items() if v in offsets}, ops=ops)
    if visuals:
        obj["visuals"] = visuals
    if pages:
        obj["pages"] = pages
    if audio_before:
        obj["audioBefore"] = audio_before
    if interludes:
        obj["interludes"] = interludes
    if inserted:
        assert not any(o["t"]=="call" for o in ops), scene
        obj["inserted"] = inserted
    resolve_backgrounds(obj)
    if skip_branches:
        obj["skipBranches"] = skip_branches
    if demo_lines:
        obj["demoLines"] = demo_lines
    deadlines = {}
    for i in demo_lines:
        # A non-blocking WR may precede the next timer (2001 PC 46).
        following = [r for r in visuals.get(i+1, [])
                     if r["ev"]!="windowClose" or r["wait"]]
        if following and following[0]["ev"]=="sync":
            deadlines[i] = following[0]["ms"]
    if deadlines:
        obj["deadlines"] = deadlines
    (dest / (scene + ".json")).write_text(json.dumps(obj,separators=(",",":")),encoding="utf8")
