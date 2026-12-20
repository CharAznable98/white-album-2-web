"""Decode WA2 .bnr (LSCR bytecode) presentation records to JSON.

Statement stream = u32 words split on (6,30); within a body:
  (5,3,X) int push, (5,4,F) float push, (2|3|4|6,N) opcode.
Proven op semantics (exe WA2.exe handlers, see wa2-web PARSING.md):
  (4,158) BGM play  [track, fade, mode, vol]
  (4,159) BGM stop  [fade ms]
  (4,161) BGM volume [vol, fade]
  (4,164) SE play   [se, 255]
  (4,165) channel SE [ch, se, fade_ms, loop, vol, mode]
  (4,166) channel end [ch, V]
  (4,154)/(4,155) sprite show/stage [char_id, face, base, slot, ...]
  (4,156)/(4,157) sprite removal
  (4,173)/(4,174)/(4,175)/(4,229) weather set/change/reset/extended set
  (4,150)/(4,231) shake [type, strength, frames, direction, ...]
  (4,170) time-of-day [v]
  (4,171) chroma [0 or 255, target 0 = background and actors]
  (4,203) calendar [y, m, d, dow, _]
  (4,194) wait [frames, 0, 0]
  (4,220)/(4,221) novel/ero mode [flag]
"""
from __future__ import annotations

import json
import struct

PREFIX = {
    0: "har", 1: "kaz", 2: "set", 3: "koh", 4: "izu", 5: "mar", 10: "tak",
    11: "ioo", 12: "chi", 13: "pap", 14: "mam", 15: "oto", 16: "you",
    17: "tan", 18: "shi", 19: "tom", 20: "sat", 21: "hon", 22: "nak",
    23: "say", 24: "aco", 25: "mih", 26: "mhh", 27: "ueh", 28: "yos",
    29: "tan", 30: "ham", 31: "mat", 32: "kiz", 33: "suz", 34: "saw",
    35: "miy", 36: "yan",
}


def s32(u: int) -> int:
    return u - 0x100000000 if u >= 0x80000000 else u


def code_off(payload: bytes) -> int:
    if len(payload) > 8 and payload[4] == 0x44:
        nsec = struct.unpack_from("<I", payload, 8)[0]
        if 0 < nsec <= 64:
            off = struct.unpack_from("<I", payload, 12 + (nsec - 1) * 8 + 4)[0]
            if off <= len(payload):
                return off
    return 28


def statements(payload: bytes, base=None):
    if base is None:
        base = code_off(payload)
    code = payload[base:]
    n = len(code) // 4
    if n == 0:
        return
    vals = list(struct.unpack_from(f"<{n}I", code, 0))
    cur: list[int] = []
    for v in vals:
        cur.append(v)
        if len(cur) >= 2 and cur[-2] == 6 and cur[-1] == 30:
            yield cur[:-2]
            cur = []


def _split(body: list[int]):
    pushes: list[int] = []
    ops: list[tuple[int, int]] = []
    i = 0
    while i < len(body):
        w = body[i]
        if w == 5 and i + 2 < len(body) and body[i + 1] == 3:
            pushes.append(s32(body[i + 2]))
            i += 3
        elif w == 5 and i + 2 < len(body) and body[i + 1] == 4:
            pushes.append(struct.unpack("<f", struct.pack("<I", body[i + 2]))[0])
            i += 3
        elif w in (2, 3, 4, 6) and i + 1 < len(body):
            ops.append((w, body[i + 1]))
            i += 2
        else:
            i += 1
    return pushes, ops


def _img_args(pushes: list, ops: list) -> tuple:
    """(x, y, fade, spr_clear) for (4,146..148); None when absent."""
    args = list(pushes)
    if any(o == 4 and a == 132 for o, a in ops) or (6, 0) in ops:
        if args:
            args = args[:-1]
    has146 = any(o == 4 and a == 146 for o, a in ops)
    has147 = any(o == 4 and a == 147 for o, a in ops)
    has148 = any(o == 4 and a == 148 for o, a in ops)
    if not (has146 or has147 or has148):
        return None
    # Prior frame-time expressions or combined effect flags can add pushes
    # before the actual image ID. Anchor on the viewport arguments.
    if len(args) >= 9 and (6, 27) in ops and has148:
        x, y, fade = args[1], args[2], args[-6]
    elif len(args) >= 8 and args[-2:] == [1280, 720]:
        x, y, fade = args[-8], args[-7], args[-6]
    elif len(args) == 11 and args[-4:] == [1280, 1.5, 720, 1.5]:
        x, y, fade = args[1:4]
    elif len(args) >= 6:
        x, y, fade = args[-6], args[-5], args[-4]
    else:
        return None
    op = 146 if has146 else (147 if has147 else 148)
    return int(x), int(y), int(fade or 0), op in (146, 148)


def decode_bnr(payload: bytes) -> list[dict]:
    return presentation(statements(payload))


def _operands(body, opcode):
    # Camera coordinates, volumes and frame counts use postfix operations.
    # Keeping only pushes loses the direction of e.g. -80 -> +80 pans.
    values = []
    i = 0
    while i < len(body):
        kind, arg = body[i:i+2]
        if kind == 5 and arg in (3,4):
            values.append(_split(body[i:i+3])[0][0])
            i += 3
            continue
        if kind == 6 and arg == 23:
            values[-1] *= -1
        elif kind == 6 and arg == 22:
            rhs = values.pop()
            values[-1] |= rhs
        elif kind == 6 and arg in (16,17,18,19):
            rhs = values.pop()
            if arg == 16:
                values[-1] += rhs
            elif arg == 17:
                values[-1] -= rhs
            elif arg == 18:
                values[-1] *= rhs
            else:
                values[-1] /= rhs
        elif kind == 4 and arg == opcode:
            break
        else:
            raise ValueError(("Unexpected presentation expression", body))
        i += 2
    return values


def _camera(body, opcode, tod):
    values = _operands(body, opcode)
    if opcode == 210:
        x,y,frames,_,_ = values
        return dict(ev="pan", x=x, y=y, frames=frames, _visual=True)
    if opcode == 211:
        scale,sy,frames,_,cx,cy,_ = values
        assert scale == sy and (cx,cy) == (640,360)
        return dict(ev="scale", zoom=round(scale,5), frames=frames, _visual=True)
    transition,image,variant,fade,_,x,y,sx,sy,_,wait = values
    assert sx == sy
    layer = "grp" if opcode == 227 else "bak"
    stem = f"v{image}{variant}" if layer == "grp" else f"b{image:04d}{variant}{tod}"
    record = dict(ev="img", layer=layer, sprClear=True, fade=fade,
                  transition=transition, _visual=True)
    if not wait:
        record["wait"] = False
    if not image:
        record["clear"] = True
    else:
        record["stems"] = [stem]
    if (x,y,sx,sy) == (10000,)*4:
        record["keepCamera"] = True
    else:
        record.update(offsetX=x, offsetY=y, zoom=round(sx,5))
    return record


def presentation(bodies, tod=0):
    recs: list[dict] = []
    for body in bodies:
        pushes, ops = _split(body)
        if any(o == 4 and a == 132 for o, a in ops):
            recs.append({"ev": "line"})
        for op, arg in ops:
            if op != 4:
                continue
            r = None
            if arg == 158 and len(pushes) >= 1:
                r = {"ev": "bgm", "track": pushes[0],
                     "fade": pushes[1] if len(pushes) > 1 else -2,
                     "loop": pushes[2] if len(pushes) > 2 else 1,
                     "vol": pushes[3] if len(pushes) > 3 else 255}
            elif arg == 159 and len(pushes) >= 1:
                r = {"ev": "bgmStop", "fade": pushes[0]}
            elif arg == 161 and len(pushes) >= 2:
                r = {"ev": "bgmVol", "vol": pushes[0], "fade": pushes[1]}
            elif arg == 164 and len(pushes) >= 1:
                r = {"ev": "se", "id": pushes[0]}
            elif arg == 165 and len(pushes) >= 6:
                r = {"ev": "seCh", "ch": pushes[0], "id": pushes[1],
                     "fade": pushes[2], "loop": pushes[3],
                     "vol": pushes[4], "mode": pushes[5]}
            elif arg == 166 and len(pushes) >= 2:
                r = {"ev": "seChEnd", "ch": pushes[0], "fade": pushes[1]}
            elif arg == 138 and len(pushes) >= 5:
                # Scene 1008 combines clock expressions and voice in either order.
                end = next(i for i in range(len(body)-1) if body[i:i+2] == [4, 138])
                char, volume, loop, channel, ordinal = _split(body[:end])[0][-5:]
                r = {"ev": "voice", "chr": char, "id": ordinal, "group": -1,
                     "loop": loop, "ch": channel, "vol": volume}
            elif arg == 139 and len(pushes) >= 6:
                r = {"ev": "voice", "chr": pushes[0], "id": pushes[1],
                     "group": pushes[2], "vol": pushes[3],
                     "loop": pushes[4], "ch": pushes[5]}
            elif arg == 140:
                r = {"ev": "waitVoice", "ch": pushes[0] if pushes else 0}
            elif arg == 141 and len(pushes) >= 2:
                r = {"ev": "voiceStop", "fade": pushes[0], "ch": pushes[1], "_audio": True}
            elif arg == 235 and len(pushes) >= 3:
                r = {"ev":"voiceVol", "vol":pushes[0], "fade":pushes[1], "ch":pushes[2], "_audio":True}
            elif arg == 167 and len(pushes) >= 3:
                ch,vol,fade = _operands(body, arg)
                r = {"ev": "seVol", "ch": ch, "vol": int(vol), "fade": fade, "_audio": True}
            elif arg == 168 and len(pushes) >= 2:
                r = {"ev":"waitSe", "ch":pushes[0], "_audio":True}
            elif arg == 152 and len(pushes) >= 5:
                attack, release, red, green, blue = pushes[-5:]
                r = {"ev":"flash", "attack":attack, "frames":release,
                     "rgb":[red,green,blue], "_visual":True}
            elif arg == 153 and len(pushes) >= 4:
                # All story calls set equal R, G, B values. 128 is neutral.
                frames, red, green, blue = pushes[-4:]
                if red == green == blue:
                    r = {"ev":"exposure", "frames":frames, "value":red, "_visual":True}
            elif arg in (143,233):
                frames, wait = pushes[-2:]
                r = dict(ev="windowClose",novel=arg==233,frames=frames,
                         wait=bool(wait),_visual=True)
            elif arg in (154, 155) and len(pushes) >= 3:
                # C/CW take a single postfix image number. 74 calls add
                # another 100000 to select a different, usually closer pose.
                start = next((i+2 for i in range(len(body)-1)
                              if body[i:i+2]==[4,196]),0)
                args = _operands(body[start:],arg)
                cid, image, slot, layer = args[:4]
                face, base = image%1000, image-image%1000
                prefix = PREFIX.get(cid, str(cid))
                r = {"ev": "spr", "show": True, "prefix": prefix,
                     "slot": slot, "fade": args[-3] if arg == 154 else 0,
                     "face": face, "base": base,
                     "file": f"{prefix}{image:06d}.tga"}
                if args[-2]!=256:
                    r["alpha"] = args[-2]
                if layer:
                    r["priority"] = layer
                if arg==154 and args[4]:
                    r["mode"] = args[4]
            elif arg in (156,157) and pushes:
                r = {"ev":"spr", "show":False, "prefix":PREFIX.get(pushes[0], str(pushes[0])),
                     "fade":pushes[-1] if arg == 156 else 0, "_visual":True}
            elif arg in (173,229) and len(pushes) >= 6:
                code,sx,sy,count,layer,mode,*extra = _operands(body,arg)
                r = dict(ev="weather", set=True, kind=code & 255, sx=sx, sy=sy,
                         count=count, mode=mode, layer=layer, filled=bool(code & 256))
                if code & 0xe00:
                    r["variant"] = code & 0xe00
                if arg == 229:
                    r.update(_visual=True, depth=extra[0])
            elif arg == 174 and len(pushes) >= 4:
                sx,sy,count,layer,mode = _operands(body,arg)
                r = dict(ev="weather", set=False, sx=sx, sy=sy, count=count,
                         layer=layer, mode=mode)
            elif arg == 175:
                r = {"ev": "weatherStop"}
            elif arg in (150,231) and len(pushes) >= 5:
                code,strength,frames,direction,amount,*extra = _operands(body,arg)
                kind = code & 255
                r = dict(ev="shake", type=kind, strength=strength, frames=frames,
                         direction=direction, amount=amount)
                if arg == 231:
                    r["flags"] = code & ~255
                    if not extra[0]:
                        r["wait"] = False
                if arg == 231 or kind not in (1,9):
                    r["_visual"] = True  # Keep legacy scenario addresses.
            elif arg == 170 and len(pushes) >= 1:
                r = {"ev": "tod", "v": pushes[-1]}
                tod = int(pushes[-1])
            elif arg == 171:
                assert len(pushes) == 2 and pushes[0] in (0, 255) and pushes[1] == 0, body
                # Keep old saves, call frames and choice destinations at their PCs.
                r = dict(ev="chroma", v=pushes[0], _visual=True)
            elif arg in (210, 211, 225, 227):
                r = _camera(body, arg, tod)
            elif arg == 213:
                # LFScriptFuncEx WSZ waits for the current pan/zoom, including
                # motion which started before intervening lines (scene 2033).
                r = dict(ev="waitCamera", _visual=True)
            elif arg == 214:
                # StopSZR(1,n) has no wait flag in LFScriptFuncEx.fnc.
                # 0x40c359 increments the hold counter before position and
                # zoom resume. StopSZR(0,0) also clears the hold explicitly.
                paused, param = pushes
                r = dict(ev="pauseCamera", paused=bool(paused), param=param, _visual=True)
            elif arg in (146, 147, 148):
                ia = _img_args(pushes, ops)
                if ia:
                    x, y, fade, spr_clear = ia
                    if x == 0 and y == 0 and arg in (146, 147):
                        r = {"ev": "img", "layer": "bak", "clear": True,
                             "fade": fade, "sprClear": spr_clear}
                    elif x > 0:
                        stem = f"{x:04d}{y}{tod}"
                        if arg == 148:
                            base = (str(x) + str(y)).ljust(6, "0")[:6]
                            stems = [f"v{base}", base]
                        else:
                            stems = [f"b{stem}"]
                        r = {"ev": "img", "layer": "grp" if arg == 148 else "bak",
                             "stems": stems, "fade": fade, "sprClear": spr_clear}
                        if arg==148 and (6,27) in ops:
                            # Variant is base + L[0][0]. The choice result
                            # has already been decremented to a zero-based index.
                            assert body[9:18]==[2,0,5,3,0,6,27,6,16], body
                            other=(str(x)+str(y+1)).ljust(6,"0")[:6]
                            r["alternateStems"] = [f"v{other}",other]
                        if pushes[-4:] == [1280, 1.5, 720, 1.5]:
                            r.update(zoom=1.5, offsetY=-100, _visual=True)
                    elif x == -2:
                        # Commit the staged characters without replacing the backdrop.
                        r = {"ev":"img", "fade":fade, "sprClear":spr_clear, "_visual":True}
                    if r:
                        # The first field selects the wipe. Releases encode
                        # reverse order as 128 + mask index + 256 in postfix.
                        # Variant 3909 also spells the base as 50 + 128.
                        start = next((i+2 for i in range(len(body)-1)
                                      if body[i:i+2] == [4,196]), 0) if (4,196) in ops else 0
                        if body[start:start+2] == [5,3]:
                            code = body[start+2]
                            if body[start+3:start+5]==[6,23]:
                                code = -code
                            if body[start+3:start+5] == [5,3] and body[start+6:start+8] in ([6,16],[6,22]):
                                code += body[start+5]
                            r["transition"] = code
            elif arg == 203 and len(pushes) == 5:
                r = {"ev": "cal", "y": pushes[0], "m": pushes[1],
                     "d": pushes[2], "dow": pushes[3], "mode": pushes[4]}
            elif arg in (194,236) and pushes:
                # Most waits are frame constants. A few are postfix products
                # (60 * seconds); 3111 subtracts adjacent millisecond cues.
                values = pushes
                if len(pushes)>=3 and body[6:7] == [6] and body[7] in (16,17,18):
                    a,b = pushes[:2]
                    values = [{16:a+b,17:a-b,18:a*b}[body[7]],*pushes[2:]]
                duration = values[0]
                if len(values)>1 and values[1]==1:
                    duration = duration*60//1000
                r = {"ev":"wait", "frames":duration}
                if arg == 236:
                    r.update(ev="timedWait", _visual=True)
            elif arg in (220, 221) and len(pushes) >= 1:
                r = {"ev": "novel", "ero": arg == 221, "flag": pushes[0]}
            if r:
                recs.append(r)
    return recs
