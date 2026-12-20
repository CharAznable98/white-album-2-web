"""Compare all native weather calls and image retention flags with the compiled story.

Read-only static checks on the two supplied PE32 releases. This does not
simulate individual particle positions, fade-out duration or rendering.
"""
from collections import Counter
import json
import struct

from game_paths import game_parser, game_args
from verify_cast import client_section, story_calls
from verify_routes import check
from verify_transitions import FUNCTIONS as IMAGES

WEATHER = {
    173: ("SetWeather",6,0), 174: ("ChangeWeather",5,0),
    175: ("ResetWeather",0,1), 229: ("SetWeather2",7,0),
}


def check_client(game):
    read = client_section(game/"WA2_chs.exe")
    other = client_section(game/"WA2.exe")
    def number(addr):
        return struct.unpack("<I",read(addr,4))[0]
    def call(addr,dest):
        displacement, = struct.unpack("<i",read(addr+1,4))
        check(read(addr,1)==b"\xe8" and addr+5+displacement==dest,hex(addr),hex(dest))

    for addr,n in ((0x40fe50,0x208),(0x406db0,0x1a0),(0x4078b0,0x2400),
                   (0x40b8ef,0x28),(0x416ab8,0x40),(0x455860,0xa0),(0x4553f0,0xcf),
                   (0x4564b0,0x2e),(0x413f09,0xf),(0x4c2658,0x15c)):
        check(read(addr,n)==other(addr,n),hex(addr),"different weather code or data")
    for op,dest in ((173,0x455860),(174,0x455890),(175,0x4558d0),(229,0x4564b0)):
        check(number(0x4c2658+(op-146)*4)==dest,op,"weather handler")
    call(0x45587e,0x40fe50)
    call(0x4564d3,0x40fe50)
    call(0x40fe53,0x406db0)  # SetWeather first releases the previous emitter.
    check(number(0x40fe64)==256 and number(0x40fe6b)==255 and number(0x410030)==0xe00,
          "prefill, kind and variant masks")
    check(number(0x40fe87)==0x522934 and number(0x40fe8d)==0x52293c
          and number(0x40fe93)==0x5267ec,"kind / layer / persistence")
    check(number(0x40fff3)==0x5267d8 and number(0x410026)==0x5267e4
          and number(0x41002a)==400,"depth / max particles")

    # ChangeWeather also supplies a depth target. It always receives 0,
    # whereas SetWeather2 obtains the initial depth from script argument 7.
    for callsite,setter,field in (
        (0x455899,0x406e40,0x5267dc), (0x4558a2,0x406e80,0x5267e0),
        (0x4558a9,0x406e60,0x5267e8), (0x4558bb,0x406ed0,0x52293c),
        (0x4558c4,0x406ef0,0x5267ec)
    ):
        call(callsite,setter)
        check(number(setter+5)==2**32-1000 and number(setter+12)==field,
              hex(setter),"leave unchanged sentinel or target")
    check(read(0x4558a7,2)==b"\x6a\x00" and number(0x4564c1)==0x90,
          "weather depth parameter")
    call(0x4558b2,0x406ea0)
    check(number(0x406ea5)==2**32-1000 and number(0x406eb6)==400 and
          number(0x406ec3)==0x5267e4,"count sentinel and upper bound")

    # ResetWeather requests zero emissions and polls until existing particles
    # have retired. The force-clear entry is separate, used after a transition.
    call(0x4558dd,0x406db0)
    call(0x4558ec,0x406f10)
    check(read(0x4558db,2)==b"\x6a\x00" and number(0x406e27)==0x5267e4
          and number(0x406e2b)==0 and number(0x406e31)==0x5267c8,"reset request")
    call(0x406f3f,0x406db0)
    check(number(0x406db9)==0x5267ec and read(0x406dbd,1)==b"\x02",
          "mode 2 has its own forced-release path")

    # 0x4167e0's third argument is the retention flag, independent of the
    # fourth (which selects the kind of background). Account for four saved
    # registers and three arguments still on the stack after 0x4496a0.
    keep = {}
    for op,sites in ((146,[0x454f96]), (147,[0x455026]),
                     (148,[0x455124,0x45515c]), (225,[0x45617e]), (227,[0x456301])):
        for addr in sites:
            push = read(addr,2)
            check(push==other(addr,2) and push[0]==0x6a and push[1]==int(op==147),op,"retention")
            keep[op] = bool(push[1])
    check(number(0x416ace)-number(0x4167e2)-4*4-3*4 == 12, "entry stack offset")
    check(number(0x416af1)==number(0x40b900)==0x521748,"retention flag")
    check(number(0x40b908)==0x5267ec and read(0x40b904,2)==b"\x75\x11" and
          read(0x40b90c,2)==b"\x75\x09","skip cleanup for retained or persistent weather")
    call(0x40b90f,0x406db0)
    call(0x413f09,0x40b890)
    call(0x413f13,0x4078b0)
    check(number(0x4078cd)==0x5267dc and number(0x407952)==0x5267e8,
          "change targets sampled on each update")
    check(number(0x4079d3)==0x522934 and number(0x4079f1)==0x409c68,
          "weather update uses kind minus one")
    check([number(0x409c68+i*4) for i in range(6)] ==
          [0x408f63,0x4097c8,0x408828,0x4079f5,0x4083a8,0x407e7e],"particle dispatch")
    # An existing actor's C(...,mode=0,...) on the dual-target path
    # (2019 PC226) retains local snow on the expression swap. Both copies
    # have to be drawn before incrementing the current flake's age.
    check(number(0x4c2658+4*(154-146))==0x4553f0,"actor handler")
    call(0x455406,0x402560)
    call(0x455416,0x437db0)
    check(read(0x455423,4)==b"\x83\x7e\x68\x00" and read(0x455496,2)==b"\x6a\x01",
          "C mode and retention")
    call(0x45549c,0x4167e0)
    check(number(0x408b7f)==2 and number(0x408bc3)==number(0x408bd6)==0x105,
          "two scene targets")
    call(0x408bc9,0x449950)
    call(0x408bdc,0x449950)
    check(number(0x408c1b)==number(0x416af1) and read(0x408c20,2)==b"\x75\x47",
          "retained snow skips second-copy release")
    call(0x408c23,0x449860)
    check(number(0x408f17)==400 and 0x408f26+struct.unpack("<i",read(0x408f22,4))[0]==0x408c70
          and read(0x408f26,3)==b"\x66\xff\x86","snow draw loop and single age update")
    # Petals disable the second target during plate swaps regardless
    # of retention. Actor entry/removal still uses the two local depths.
    check(number(0x4094aa)==number(0x408c12) and read(0x4094af,2)==b"\x74\x47",
          "petal plate-swap exception")
    call(0x4094b2,0x449860)
    # The menu configures its own snow, outside the LSCR scripts. Direct
    # entry is prefilled; the animated background pan starts it empty.
    for addr,n in ((0x426322,67),(0x426cbc,49),(0x407190,0x408),(0x43a850,0x3e)):
        check(read(addr,n)==other(addr,n),hex(addr),"different title weather code")
    for addr,zero,prefill in ((0x426360,0x53,256),(0x426ce8,0x57,0)):
        call(addr,0x40fe50)
        for offset,count,sy,mask in ((-30,200,5,0x600),(-14,400,3,0xe00)):
            check(read(addr+offset,14)==struct.pack("<BIBBBBBI",0x68,count,zero,0x6a,sy,zero,0x68,mask|prefill|3),
                  "title snow density, speed and variant",hex(addr+offset))
    check(number(0x426328)==number(0x426cc2)==1700,"CPU clock threshold")
    for addr,mask in ((0x4072c7,0x200),(0x407335,0x400),(0x407345,0x800),(0x408ce3,0x800)):
        check(number(addr+2)==0x522944 and number(addr+6)==mask,"snow variant",hex(addr))
    check(number(0x408cf0)==192 and number(0x407454+2)==513 and
          struct.unpack("<d",read(0x4a22d0,8))[0]==5120,"dense snow alpha / speed / drift")
    call(0x408cf5,0x449d80)
    # Both UV writes address the same slot. The final call selects the
    # soft tile even after the alternate-cell calculation in dense mode.
    call(0x408eed,0x449a30)
    call(0x408f0d,0x449a30)
    check(struct.unpack("<f",read(0x4a1d84,4))[0]==32 and read(0x408f07,2)==b"\xd9\xee",
          "final title snow UV")
    return keep


def arguments(w):
    values = []
    i = 0
    while i < len(w):
        if w[i:i+2] == (5,3):
            n = w[i+2]
            values.append(n if n<2**31 else n-2**32)
            i += 3
        elif w[i:i+2] == (6,22):
            rhs = values.pop()
            values[-1] |= rhs
            i += 2
        elif w[i:i+2] == (6,23):
            values[-1] = -values[-1]
            i += 2
        else:
            raise ValueError(("unknown weather expression",w))
    return values


def web_events(out,scene):
    # Compare in execution order so weather moving across an image operation
    # cannot silently change its lifetime while preserving the event totals.
    program = json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
    before = program.get("visuals",{})
    for i,op in enumerate([*program["ops"],{}]):
        for rec in [*before.get(str(i),[]),op.get("rec",{})]:
            if rec.get("ev") in ("weather","weatherStop","img"):
                yield rec


def verify(game,out):
    keep = check_client(game)
    counts, flags, changes, kinds = Counter(),Counter(),[],Counter()
    for scene,rows in story_calls(game,{**IMAGES,**WEATHER}):
        events = list(web_events(out,scene))
        check(len(rows)==len(events),scene,"unexpected web record count",len(rows),len(events))
        for (pc,op,w),actual in zip(rows,events):
            if op in IMAGES:
                check(actual["ev"]=="img" and actual["sprClear"] is not keep[op],scene,pc,op,actual)
                flags[keep[op]] += 1
                continue
            args = arguments(w)
            check(len(args)==WEATHER[op][1],scene,pc,op,args)
            counts[op] += 1
            if op==175:
                check(actual=={"ev":"weatherStop"},scene,pc)
                continue
            if op==174:
                sx,sy,n,layer,mode = args
                expected = dict(ev="weather",set=False,sx=sx,sy=sy,count=n,layer=layer,mode=mode)
                if -1000 < sx < 0:
                    changes.append((scene,sx))
            else:
                cmd,sx,sy,n,layer,mode = args[:6]
                expected = dict(ev="weather",set=True,kind=cmd%256,filled=bool(cmd&256),
                                sx=sx,sy=sy,count=n,layer=layer,mode=mode)
                kinds[cmd%256] += 1
                if cmd & 0xe00:
                    expected["variant"] = cmd & 0xe00
                if op==229:
                    expected["depth"] = args[6]
            check(mode in (-1000,0,1),scene,pc,"unverified weather persistence",mode)
            check(actual==expected,scene,pc,expected,actual)
    check(counts=={173:108,174:136,175:3,229:35} and flags=={True:1454,False:5782},counts,flags)
    check(changes==[("2411",-30),("2411",-10)],changes)
    print("Weather 282 cues and 7236 image retention flags passed",dict(counts),dict(kinds),
          "negative changes",changes)


if __name__ == "__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
