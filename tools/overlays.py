"""LSCR story overlays and their INAS frame tables. Excludes the catch scripts."""
from pathlib import Path
import struct
from PIL import Image
from bnr import _split
from timing import milliseconds
from paks import read_kcap
from visual_assets import write_png
from transitions import export_masks


def _atlas(data):
    assert data[:4] == b"INAS"
    fps, count = struct.unpack_from("<II", data, 20)
    offset = 36 + 64 * count
    commands = struct.unpack_from("<I", data, offset+4)[0]
    frames = []
    for i in range(commands-2):
        kind, frame, ticks = struct.unpack_from("<HHI", data, offset+16+8*i)
        assert kind == 1 and frame < count and ticks
        rect = struct.unpack_from("<6h", data, 84+64*frame)
        frames.append([*rect, ticks])
    return dict(fps=fps, frames=frames, ticks=sum(f[-1] for f in frames))


def _extra_png(path, data):
    if data[:2] == b"BM":
        start = struct.unpack_from("<I", data, 10)[0]
        w, h, planes, depth, mode = struct.unpack_from("<iiHHI", data, 18)
        assert (planes, depth, mode) == (1, 32, 0)
        # Mode 6 is the eyelid overlay in scene 2001. Its separate alpha
        # plane is used only by pattern wipes, not RGB multiplication.
        image = Image.frombytes("RGB", (w,h), data[start:], "raw", "BGRX", 0, -1)
    elif data[1:3] == b"\1\1":
        w,h,depth,flags = struct.unpack_from("<HHBB", data, 12)
        assert depth == 8 and data[3:7] == b"\0\0\0\1" and data[7] in (24,32)
        start = 18 + data[0]
        end = start + 256 * data[7]//8
        palette = data[start:end]
        plane = data[end:end+w*h]
        image = Image.frombytes("P", (w,h), plane, "raw", "P", 0, 1 if flags&32 else -1)
        image.putpalette(palette, "BGRA" if data[7] == 32 else "BGR")
        image = image.convert("RGBA")
    else:
        return write_png(path, data)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    image.save(temp, "PNG")
    temp.replace(path)


def supplement(game: Path, out: Path, manifest):
    tables = {}
    for scope, archive, animated in (
        ("ic", "IC/grp.pak", ("スポットライト", "ライブシーン")),
        ("root", "grp.pak", ("煙", "湯煙", "雨640x360")),
    ):
        buf, entries = read_kcap(game / archive)
        files = {e.name: e for e in entries}
        for name in animated:
            tables[name] = _atlas(files[name+".ani"].payload(buf))
            source = name+".tga"
            path = out / "assets" / "bgs" / scope / (name+".png")
            # Also repair legacy indexed PNGs whose TGA palettes were decoded
            # without respecting their BGRA entry widths (notably 湯煙).
            _extra_png(path, files[source].payload(buf))
            bank = manifest["bgs"][scope]
            if name not in bank:
                bank.append(name)
        if scope=="root":
            export_masks(out,manifest,buf,files)
        del buf
    manifest["animations"] = tables


def _variables(body, state):
    """Sample each endpoint of the affine rect formula in a frame loop.
    L8 is elapsed frames; L43 is duration * sin(90 degrees * elapsed/duration).
    All downstream assignments use either L8 or L43, never both.
    """
    if body[:2] == [0,5]:
        state.pop("loop", None)
        state.pop("delay", None)
    if body[:2] == [0,2] and state.get("loop") == 3200 and body[4:6] == [2,8]:
        state["delay"] = milliseconds(body[11:-4], {19:state["loop"]})
    if body[:1] != [2] or body[2:7] != [5,3,0,6,27] or body[-2:] != [6,0]:
        return
    slot, words = body[1], body[7:-2]
    if slot == 19 and words[:2] == [5,3] and len(words) == 3:
        state[19] = (words[2], words[2])
        state[8] = state[43] = (0, words[2])
        state.pop("loop", None)
    elif slot == 26 and state.get("loop") and words[:2] == [5,4]:
        # A simultaneous exposure sweep starts at white and clamps to neutral.
        duration = state["loop"]
        start, end = (milliseconds(words,{19:duration,8:i}) for i in (0,duration))
        if start > 128 >= end:
            state["release"] = round(duration*(start-128)/(start-end))
    elif slot in (29,33,44,48,49,50):
        if slot in (33,48):
            # In the eyelid sequence only the initial zoom uses L43.
            # The subsequent eight adjustments read the linear L8 counter.
            state["sine",slot] = any(words[i:i+7] == [2,43,5,3,0,6,27]
                                     for i in range(len(words)-6))
        try:
            state[slot] = tuple(milliseconds(words, {k:v[i] for k,v in state.items()
                                                    if isinstance(k,int)}) for i in (0,1))
        except (AssertionError, KeyError, IndexError, ValueError, ZeroDivisionError):
            # Unrelated scripts reuse the same locals. Only rect calls require them.
            state.pop(slot, None)


def overlay(body, tokens, state):
    _variables(body, state)
    if state.get("loop") and (body == [4,3] or body[-2:] == [4,153]):
        return dict(ev="overlayWait", frames=state.pop("loop"), release=state.pop("release",0))
    if len(body) < 2 or body[-2] != 4 or body[-1] not in (176,177,180,185,188,190,191):
        return
    fn = body[-1]
    pushes, _ = _split(body)
    slot = pushes[0]
    rec = dict(ev="overlay", slot=slot)
    if fn in (176,177):
        assert body[3] == 3
        name = tokens[body[4]].rsplit(".",1)[0]
        if name == "牽煙":
            name = "湯煙"
        return dict(rec, action="show", name=name, z=pushes[1], atlas=fn==177)
    if fn == 180:
        return dict(rec, action="hide")
    if fn == 185:
        # 3013 and 3905 compute L9 = 255 - 255*GetTimer()/L19
        # on every video update. The zeros are local array indices.
        if body[6:13] == [2,9,5,3,0,6,27]:
            duration = state[19][0]
            assert duration in (2100,1600) and pushes == [0,4,0,0]
            return dict(rec, action="fade", blend=4, alpha=0, delay=0,
                        frames=duration*60//1000, wait=True, timerMs=duration)
        _, blend, alpha, frames = pushes
        return dict(rec, action="fade", blend=blend, alpha=alpha, frames=frames,
                    delay=state.pop("delay", 0))
    if fn == 191:
        _, w, dw, h, dh, scale = pushes
        return dict(rec, action="scale", cx=w/dw, cy=h/dh, scale=scale)
    if fn == 188 and body[3] == 5:
        _, w, dw, x, h, dh, y = pushes
        return dict(rec, action="anchor", x=w/dw+x, y=h/dh+y)
    fields = [49,50,48,33] if fn == 190 else [49,50]
    assert [body[i] for i in range(4,len(body)-2,7)] == fields
    start, target = zip(*(state[key] for key in fields))
    frames = 0
    if start != target:
        frames = state["loop"] = state[19][0]
    if fn==190:
        assert state["sine",33] == state["sine",48]
    return dict(rec, action="move", start=start, target=target, frames=frames,
                sine=fn==190 and state["sine",48])
