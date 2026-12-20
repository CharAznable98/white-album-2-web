"""Resolve LSCR music cue times without evaluating user input or route logic."""
import struct
from bnr import s32, _split


def milliseconds(words, variables):
    stack = []
    i = 0
    while i < len(words):
        tag, arg = words[i:i+2]
        if tag == 5 and arg in (3, 4):
            raw = words[i+2]
            stack.append(s32(raw) if arg == 3 else struct.unpack("<f", struct.pack("<I", raw))[0])
            i += 3
        elif tag == 2 and words[i+2:i+7] == [5,3,0,6,27]:
            stack.append(variables[arg])
            i += 7
        elif tag == 6 and arg == 23:
            stack[-1] *= -1
            i += 2
        elif tag == 6 and arg in (16,17,18,19):
            b, a = stack.pop(), stack.pop()
            if arg == 16:
                stack.append(a+b)
            elif arg == 17:
                stack.append(a-b)
            elif arg == 18:
                stack.append(a*b)
            else:
                stack.append(a/b)
            i += 2
        else:
            raise ValueError(words)
    assert len(stack) == 1, words
    return stack[0]


def timed_body(body, variables, visuals, index):
    """Split combined instructions. In four places the voice precedes the wait."""
    if body[:1] == [2] and body[1] in (0,19) and body[2:7] == [5,3,0,6,27] and body[-2:] in ([6,0],[6,1]):
        slot = body[1]
        words = body[7:-2]
        if any(op == 4 for op,_ in _split(words)[1]):
            variables.pop(slot,None)
        elif body[-1] == 0 or slot in variables:
            variables[slot] = (variables[slot] if body[-1] else 0) + milliseconds(words,variables)
    if 195 not in body and 196 not in body:
        return body
    ops = _split(body)[1]
    if (4,195) in ops:
        assert body == [4,195], body
        visuals.setdefault(index,[]).append(dict(ev="clock"))
        return []
    if (4,196) not in ops:
        return body
    end = next(i for i in range(len(body)-1) if body[i:i+2] == [4,196])
    start = body.index(138)+1 if (4,138) in _split(body[:end])[1] else 0
    value = round(milliseconds(body[start:end],variables))
    assert 0 <= value < 600000, body
    visuals.setdefault(index + int(start>0),[]).append(dict(ev="sync",ms=value))
    tail = body[end+2:]
    if tail[-2:] == [6,21]:
        tail = tail[:-2]
    return body[:start]+tail
