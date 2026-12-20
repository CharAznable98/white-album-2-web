"""Read-only CATCH timing and artwork audit for the two supplied 60 Hz clients.

A tick here runs LSCR and updates rendering. Durations include the successful
final poll and the child's return tick. GetTimer uses real milliseconds, so
the 5500 ms loop assumes uninterrupted 60 Hz updates without skip or stalls.
No executable is launched. No scenario compiler or browser code is used.
"""
from collections import Counter
import json
import struct

from PIL import Image

from game_paths import game_args, game_parser
from paks import read_kcap
from verify_cast import client_section
from verify_overlays import assets, compare_texture, local
from verify_routes import check, statements
from verify_transitions import check_client as check_plate, check_shader


def check_clients(game):
    read=client_section(game/"WA2_chs.exe")
    other=client_section(game/"WA2.exe")

    def u32(a):
        return struct.unpack("<I",read(a,4))[0]

    def call(a,dest):
        delta,=struct.unpack("<i",read(a+1,4))
        check(read(a,1)==b"\xe8" and a+5+delta==dest,hex(a),hex(dest))

    for name in ("WA2.exe","WA2_chs.exe"):
        check_plate(game/name)
    for a,n in ((0x41879d,95),(0x453550,43),(0x453b24,4),(0x453ca0,0x86),
                (0x453d30,0x420),(0x454170,0x25a),(0x4548b0,3),(0x4c25c0,24),
                (0x455bc0,0x204),(0x4558d0,0x2f),(0x40af20,0xe8),(0x401300,29),
                (0x4079f5,0x70),(0x408828,0x70),(0x40fe50,0x4a),(0x4c2658,0xf8),
                (0x4553a0,0x42),(0x40d240,0x145),(0x454fa5,0x1b),(0x406e25,21),
                (0x406f10,64),(0x455740,0x3e3),(0x4517b0,64),(0x474f00,28)):
        check(read(a,n)==other(a,n),hex(a),"different CATCH paths")

    # An extension call returns a yield flag in EAX. Its separate busy
    # flag controls whether the same operands are retried on the next tick.
    call(0x41879d,0x454170)
    call(0x4187f7,0x413d50)
    call(0x4542bb,0x453d30)
    check(u32(0x4543c4)==0x4542b9 and read(0x4542c0,2)==b"\x8b\xd8","call result")
    check(read(0x454334,2)==b"\x0f\x84" and
          0x45433a+struct.unpack("<i",read(0x454336,4))[0]==0x454220,"continue on EAX=0")
    call(0x453fc2,0x453ca0)  # nested label
    call(0x454363,0x454170)  # first tick is the same tick as the call
    call(0x454183,0x454170)  # parent resumes after child termination
    check(u32(0x453d1e)==1 and u32(0x453b24)==0x45356b and u32(0x45356c)==1,"child end")
    check(u32(0x4c25c0+5*4)==0x4548b0 and read(0x4548b0,3)==b"\x33\xc0\xc3","return marker")

    for op,handler in ((146,0x454f30),(153,0x4553a0),(175,0x4558d0),(194,0x455bc0),
                       (195,0x455bf0),(204,0x455d50),(205,0x455d70),(207,0x455db0)):
        check(u32(0x4c2658+4*(op-146))==handler,op,"dispatch")
    for a in (0x454fb9,0x4553db,0x4558f8,0x455be2,0x455db0):
        check(read(a,1)==b"\xb8" and u32(a+1)==1,hex(a),"yield on final poll")
    check(u32(0x455db6)==0x4c223c,"runEX redraw")
    call(0x4553ce,0x401e60)
    check(u32(0x40d261)==u32(0x40d2df)==0x521848 and read(0x40d314,1)==b"\x41",
          "FB compares before increment")
    call(0x455bd3,0x40af20)
    check(u32(0x40af32)==u32(0x40afc6)==0x4be070 and u32(0x40af36)==1 and
          read(0x40afc4,1)==b"\x40" and u32(0x40aff1)==0x4be074,"Wait frame count")
    call(0x455bf2,0x401300)
    call(0x455d50,0x401310)
    # Assigning a floating-point result to locals 0..25 truncates it.
    check(u32(0x4517bc)==26 and read(0x4517c6,2)==b"\x74\x15","integer locals")
    call(0x4517dd,0x474f00)
    check(read(0x474f15,4)==b"\xf2\x0f\x2c\x04","truncate to integer")
    check(u32(0x401302)==u32(0x401312)==0x4a137c and
          u32(0x40130b)==u32(0x401318)==0xa391ac,"same timer epoch")
    # Both SetWeather commands request a filled field. The signed
    # high multiply followed by >>1 computes trunc(count*4/5).
    check(u32(0x40fe64)==256 and u32(0x40fe71)==u32(0x4079f7)==u32(0x40882a)==0x522938,
          "prefill flag")
    for a,spawn in ((0x407a09,0x4075a0),(0x40883c,0x407190)):
        check(read(a,3)==b"\x8d\x0c\xbd" and u32(a+8)==0x66666667
              and read(a+14,2)==b"\xd1\xfa","prefill ratio",hex(a))
        call(a+(0x21 if a==0x407a09 else 0x26),spawn)
    call(0x4558dd,0x406db0)
    call(0x4558ec,0x406f10)
    check(u32(0x406e31)==0x5267c8 and u32(0x406e35)==1 and
          u32(0x406f36)==0x5267c8,"ResetWeather on empty field")


def check_images(game,out,manifest):
    for prefix,scope in (("","root"),("IC/","ic")):
        check_shader(game/(prefix+"grp.pak"))
        for bank,names in (
            ("grp.pak",{"catch_H.tga","catch_V.tga","catch_WA2.tga","catch_IC.tga","f0078.bmp"}),
            ("bak.pak",{"b106002.tga","B980100.tga"}),
        ):
            for filename,data in assets(game/(prefix+bank),names):
                names.remove(filename)
                name=filename[:-4]
                target="bak" if bank=="bak.pak" else "root" if name=="f0078" else scope
                path=out/"assets/bgs"/target/(name+".png")
                check(name in manifest["bgs"][target],scope,name,"missing index")
                if name=="f0078":
                    offset,=struct.unpack_from("<I",data,10)
                    check(struct.unpack_from("<iiHHI",data,18)==(1280,720,1,32,0),name)
                    alpha=data[offset+3:offset+1280*720*4:4]
                    with Image.open(path) as png:
                        check(png.size==(1280,720) and png.mode=="L" and
                              png.transpose(Image.Transpose.FLIP_TOP_BOTTOM).tobytes()==alpha,
                              scope,"mask alpha")
                else:
                    compare_texture(data,path)
            check(not names,scope,names)


def labels(data):
    count,=struct.unpack_from("<I",data,8)
    return dict(struct.iter_unpack("<II",data[12:12+8*count]))


def inputs(game,out):
    buf,entries=read_kcap(game/"ck-gal.pak")
    members={e.name:e for e in entries}
    load=lambda n:members[n].payload(buf)
    calls=Counter()
    prefixes=Counter()
    for e in entries:
        if e.name[0] not in "1235" or not e.name.endswith(".bnr"):
            continue
        s=e.name[:-4]
        data=e.payload(buf)
        text=load(s+".txt").split(b",")
        start=min(v for k,v in labels(data).items() if k<9990)
        actual=[]
        previous=None
        for pc,w in statements(data,start):
            if w[:1]==(3,) and w[-2:]==(4,1) and text[w[1]].lower().startswith(b"catch"):
                check(len(w)==7 and w[2:4]==(5,3),s,pc,w)
                actual.append((text[w[1]].decode("ascii").lower(),w[4],previous))
            previous=w
        p=json.loads((out/"data/scenario"/(s+".json")).read_bytes())
        for (idx,r),(name,label,prev) in zip(sorted(p.get("interludes",{}).items(),key=lambda x:int(x[0])),
                                             actual,strict=True):
            check((r["script"],r["label"])==(name,label),s,idx,name,label)
            calls[name,label]+=1
            # These same-PC actions must be the instruction immediately
            # BEFORE the nested call. Neither the renderer nor Runner can
            # safely reorder them after the child returns.
            visual=p.get("visuals",{}).get(idx,[])
            audio=p.get("audioBefore",{}).get(idx,[])
            if prev and prev[-2:] in ((4,180),(4,153),(4,141)):
                code=prev[-1]
                args=evaluate(prev[:-2],{},text)
                prefixes[code]+=1
                if code==180:
                    check(visual==[dict(ev="overlay",slot=args[0],action="hide")] and not audio,s,idx)
                elif code==153:
                    duration,r,g,b=args
                    check(r==g==b and visual==[dict(ev="exposure",frames=duration,value=r)] and not audio,s,idx)
                else:
                    check(audio==[dict(ev="voiceStop",ch=args[1],fade=args[0])] and not visual,s,idx)
            else:
                check(not visual and not audio,s,idx,"unverified CATCH prefixes")
    check(prefixes=={180:1,153:1,141:3},prefixes)
    print("Same-PC cues before CATCH2/3",dict(prefixes))
    check(calls=={("catch",0):1,("catch",1):9,("catch",100):32,("catch",101):1,("catch",102):1,
                  ("catch2",100):109,("catch3",100):64,("catch3",1):2},calls)
    print("219 story calls matched",dict(calls))
    for n in ("catch","catch2","catch3"):
        yield n,load(n+".bnr"),load(n+".txt").split(b",")


def evaluate(w,env,text):
    """Evaluate only the LSCR operators seen in these card instructions."""
    stack=[]
    i=0
    while i<len(w):
        tag,op=w[i:i+2]
        i+=2
        if tag==5:
            raw=struct.pack("<I",w[i])
            stack.append(struct.unpack({3:"<i",4:"<f"}[op],raw)[0])
            i+=1
        elif tag==3:
            stack.append(text[op].decode("cp932"))
        elif tag==2 and w[i:i+5]==local(op)[2:]:
            stack.append(env[op])
            i+=5
        elif tag==6:
            b,a=stack.pop(),stack.pop()
            if op==19:
                stack.append(a//b if isinstance(a,int) and isinstance(b,int) else a/b)
            else:
                stack.append({16:lambda:a+b,17:lambda:a-b,18:lambda:a*b,22:lambda:a|b}[op]())
        else:
            raise ValueError(("unsupported card expression",w))
    return stack


def logo_loop(body,text):
    # Entry, skip, timer, exit and back edge. Normal speed uses no skip.
    check(body[3584]==local(18)+(5,3,0,6,0) and body[3640]==(4,195) and
          body[3656][4:]==(4,205,0,13) and body[3696]==local(18)+(5,3,1000,6,1)
          and body[3752]==local(8)+(4,204)+local(18)+(6,16,6,0)
          and body[3840][4:]==local(8)+local(19)+(6,12,0,13) and body[3936]==(0,12,7000)
          and body[6972]==(4,207) and body[6988][:3]==(0,12,3656),"logo clock")
    duration,=evaluate(body[3508][7:-2],{},text)
    duration=int(duration)
    check(duration==5500 and body[3956][4:]==local(8)+(5,3,1000,6,9,0,13)
          and body[4148][6:]==local(8)+local(19)+(5,3,1000,6,17,6,10,0,13),"alpha boundaries")
    for t in (0,1,999,1000,1250,2499,2500,4500,4501,5499):
        env={8:t,19:duration}
        source=body[4036] if t<1000 else body[4272] if t>4500 else body[4460][2:]
        env[1],=evaluate(source[7:-2],env,text)
        alpha=255*t//1000 if t<1000 else 255-255*(t-4500)//1000 if t>4500 else 255
        for slot in range(4):
            w=body[4524+80*slot]
            check(w[-2:]==(4,185) and evaluate(w[:-2],env,text)==[slot,1,alpha,0],slot,t,"alpha")
        moves=[]
        for pc,w in body.items():
            if not 4844<=pc<6972:
                continue
            if w[:2]==(0,2):  # X or Y is clamped to zero after frame 150.
                check(w[4:]==local(w[5])+(5,3,0,6,9,0,13),pc,"clamp test")
                continue
            if not w or (pc in (5096,5600) and env[w[1]]>=0):
                continue
            if w[-2:]==(6,0):
                value,=evaluate(w[7:-2],env,text)
                env[w[1]]=int(value)
            else:
                check(w[-2:]==(4,188 if len(moves)<2 else 190),pc,"position / scale")
                moves.append(evaluate(w[:-2],env,text))
        a,b=0.9+0.2*t/5500,1.1-0.2*t/5500
        expected=[[0,max(0,800-800*t//2500),237],[1,167,max(0,720-720*t//2500)],
                  [2,186,224-int(256*a),int(512*a),int(256*a)],[3,129,243,int(512*b),int(256*b)]]
        check(moves==expected,t,moves,expected)
    return int(duration*60/1000)


def command_list(data,text,label):
    body={}
    for pc,w in statements(data,labels(data)[label]):
        if w[:2]==(0,1):
            break
        body[pc]=w
    result=[]
    for pc,w in body.items():
        if not w:
            continue
        if label==99 and 3508<=pc<=6988:
            if pc!=6988:
                continue
            result.append(("timer",logo_loop(body,text)))
            w=w[3:]
        check(w[-2]==4,label,pc,w)
        result.append((w[-1],*evaluate(w[:-2],{},text)))
    return result


def expected_calls():
    fb=lambda n,c:(153,n,c,c,c)
    plate=lambda n,t:(146,206 if n==9801 else 1,n,0,t,0,0,0,1280,720)
    wait=lambda t:(194,t,0,0)
    sound=lambda n:(165,3,n,0,0,255,0)
    mode=lambda n:(174,-1000,-1000,-1000,-1000,n)
    end=[(166,3,60),(5,)]
    layers=("H","V","WA2","IC")
    positions=((0,237),(167,0),(186,186),(129,243))
    cards={
        0:[fb(0,255),plate(0,0),(2,99),(5,)],
        1:[fb(0,0),plate(0,0),(2,99),(5,)],
        99:[*((176,i,"catch_"+n+".tga",5,0,"",256,"grp",0) for i,n in enumerate(layers)),
            *((188,i,*pt) for i,pt in enumerate(positions)),
            *((185,i,1,0,0) for i in range(4)),
            sound(9800),(173,259,12,12,128,2,0),(207,),fb(60,128),("timer",330),
            fb(120,0),wait(120),mode(0),plate(0,0),(175,),wait(120),
            *((180,i) for i in range(4)),fb(0,128),*end],
        199:[fb(0,0),(170,2),plate(1060,0),(170,0),plate(9801,0),plate(0,0),fb(0,128),(5,)]
    }
    for i in (100,101,102):
        snow=i==102
        start=[fb(0,0),(170,2),plate(1060,0),(173,260,10,10,128,2,0),fb(120,128),mode(1)] \
              if snow else [(170,2),plate(1060,120)]
        cards[i]=[(2,199),sound(9801),*start,wait(30),(170,0),plate(9801,135),wait(60),
                  *([mode(0)] if snow else []),plate(0,180 if i==101 else 90),
                  wait(240 if i==101 else 180),*end]
    return cards


def ticks(commands,label):
    elapsed=0
    for op,*args in commands[label]:
        if op==2:
            elapsed+=ticks(commands,args[0])
        elif op==5:
            return elapsed+1  # child's END consumes the tick before parent resumes
        elif op==146:
            elapsed+=max(1,args[3])+1
        elif op==153:
            elapsed+=args[0]+2
        elif op in (175,207):
            elapsed+=1  # ResetWeather here follows a full plate clear
        elif op in (194,"timer"):
            elapsed+=args[0]
    raise ValueError(("no return",label))


def verify(game,out):
    check_clients(game)
    manifest=json.loads((out/"data/manifest.json").read_bytes())
    check_images(game,out,manifest)
    print("Matched both sets of CATCH logos, both sky plates and f0078")
    for name,data,text in inputs(game,out):
        cards=expected_calls() if name=="catch" else {n:[(194,60,0,0),(5,)] for n in (0,1,100,101,102)}
        actual={k:command_list(data,text,k) for k in cards}
        for k in cards:
            check(actual[k]==cards[k],name,k,actual[k],cards[k])
        durations={k:ticks(actual,k) for k in sorted(actual)}
        if name=="catch":
            check(durations=={0:766,1:766,99:761,100:630,101:780,102:635,199:11},durations)
        print(name,"nominal ticks at 60 Hz including return",durations)


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
