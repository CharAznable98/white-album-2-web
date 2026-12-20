"""Independent client layer, LSCR, INAS timeline and source-to-PNG checks.

Read-only. No client execution or scenario compilation.
"""
from collections import Counter
from hashlib import sha256
from io import BytesIO
import json
from math import isclose, radians, sin
from mmap import ACCESS_READ, mmap
from struct import iter_unpack, pack, unpack, unpack_from

from PIL import Image

from game_paths import game_args, game_parser
from paks import Entry, read_kcap
from verify_cast import client_section, story_calls
from verify_routes import check, statements


FUNCTIONS = {176:("LoadBmp",8,0), 177:("LoadBmpAnime",7,0), 180:("ReleaseBmp",1,0),
             185:("SetBmpParam",4,0), 188:("SetBmpMove",3,0), 190:("SetBmpZoom",5,0),
             191:("SetBmpZoom2",4,0)}
ANIMATIONS = {"ライブシーン":10, "スポットライト":10, "湯煙":10, "煙":6, "雨640x360":6}


def check_clients(game):
    read = client_section(game/"WA2_chs.exe")
    other = client_section(game/"WA2.exe")

    def u32(at):
        return unpack("<I",read(at,4))[0]

    def edge(at,dest,opcode=b"\xe8",short=False):
        n = 1 if short else 4
        end = at+len(opcode)+n
        offset = int.from_bytes(read(at+len(opcode),n),"little",signed=True)
        check(read(at,len(opcode))==opcode and end+offset==dest,hex(at),hex(dest))

    for at,size in ((0x455900,0x6e),(0x425130,0x536),(0x401880,0xa0),(0x455820,0x38),
                    (0x44224b,0x157),(0x442a62,0x16),(0x4088fa,0x12),(0x408b65,0xe4),
                    (0x43a680,0x34),(0x449950,0x25),(0x4c26bc,0x1c)):
        check(read(at,size)==other(at,size),hex(at),"client layer mismatch")
    for op,handler in ((171,0x455820),(172,0x455840),(176,0x455900),(177,0x455940)):
        check(u32(0x4c2658+4*(op-146))==handler,op,"layer dispatch")
    edge(0x45592c,0x425130)
    edge(0x455963,0x425470)
    edge(0x45582c,0x401880)
    edge(0x45584c,0x4018c0)
    # Only LoadBmp has the fourth numeric operand. Its handler inserts
    # an extra constant before the mode. Mode 0 selects the background
    # SetChromaMode / SetEffctMode state; 2 uses the supplied parameters.
    check(read(0x45591b,1)==b"\x54" and read(0x455924,2)==b"\x6a\x02" and
          read(0x425190,1)==b"\x2c", "LoadBmp mode")
    edge(0x425197,0x425220,b"\x0f\x84")
    check(u32(0x4018a3)==u32(0x425225)==0x521910 and
          u32(0x401904)==u32(0x425239)==0x5218d0, "background grade")
    check([read(p,1)[0] for p in (0x4251a5,0x4251a9,0x4251ad)]==[0x34,0x30,0x2c],
          "explicit archive, chroma and filter")
    edge(0x425247,0x449610)

    # Both loaders create a foreground drawable first. A zero final
    # argument rewrites its priority and mirrors it on the other plate.
    for offset,slot,second,test,arg,branch,end in (
            (0x425254,0x42525d,0x4252a8,0x42527c,0x38,0x425281,0x4252e5),
            (0x4254b4,0x4254bf,0x425515,0x4254dd,0x2c,0x4254ed,0x425552)):
        check(u32(offset)==0x1035 and read(slot,1)==b"\x11" and read(second,1)==b"\x31",
              hex(offset),"foreground and plate slots")
        check(read(test,5)==bytes((0x83,0x7c,0x24,arg,0)),hex(test),"last argument")
        edge(branch,end,b"\x75",True)
    for at in (0x425289,0x4252c6,0x4254f5,0x425532):
        edge(at,0x449970)
    for at in (0x42529a,0x4252dd,0x425508,0x42554a):
        edge(at,0x449950)
    edge(0x449970,0x43a6a0,b"\xe9")
    edge(0x449950,0x43a680,b"\xe9")
    check(u32(0x43a68f)==0xab4000 and u32(0x43a6af)==0xab3fba, "target / priority")
    check(all(u32(p)==0x5216d8 for p in (0x42528f,0x4252cf,0x4254fc,0x42553b))
          and all(u32(p)==0x105 for p in (0x425294,0x4252d7,0x425502,0x425544)),
          "paired scene targets")

    # Local snow falls between the two 1010_030 plates (z 0 and 5) or
    # above both. Persistent snow ties the z=14 steam at 0x1035+14.
    check(u32(0x408b67)==0x5267ec and u32(0x408b73)==240, "snow mode and depth threshold")
    edge(0x408b6c,0x408c32,b"\x0f\x85")
    edge(0x408b85,0x408b97,b"\x7e",True)
    check([read(p,2) for p in (0x408b87,0x408b93,0x408b97,0x408ba3)]
          ==[b"\x6a\x01"]*2+[b"\x6a\x0a"]*2, "local snow layers")
    for at in (0x408b8c,0x408b9c,0x408bae,0x408c47):
        edge(at,0x449870)
    check(u32(0x4088fe)==0x51 and u32(0x408c40)==0x1043, "snow IDs and foreground priority")

    # Visit IDs in increasing order. Insert before the first existing
    # priority >= the new priority, then draw the list forwards. For a tie,
    # snow (IDs starting at 0x51) precedes steam (slot zero, ID 0x11).
    check(u32(0x442284)+1==u32(0x43a6af) and read(0x4422e3,4)==b"\x66\x3b\x50\x01",
          "compare existing with incoming priority")
    edge(0x4422e7,0x4422f0,b"\x7d",True)
    check(read(0x44235b,1)==b"\x43" and u32(0x44235d)==256 and
          u32(0x442353)==u32(0x44238a)==0x1438 and read(0x442a68,1)==b"\x40",
          "ID scan, sorted index and forward draw")
    edge(0x44236e,0x442290,b"\x0f\x8c")
    edge(0x442a72,0x442380,b"\x0f\x8c")
    print("Both clients matched on layer targets, grading, snow depth and equal-priority order")


def assets(path, wanted):
    """Map just the requested members, particularly in the large bak pack."""
    with path.open("rb") as f, mmap(f.fileno(),0,access=ACCESS_READ) as data:
        check(data[:4]==b"KCAP",path.name)
        index = {n.encode("cp932"):n for n in wanted}
        for i in range(unpack_from("<I",data,12)[0]):
            flag,name,q,r = unpack_from("<I20s12xII",data,16+44*i)
            key = name.rstrip(b"\0")
            if key in index:
                yield index[key], Entry(index[key],q,r,flag).payload(data)


def compare_texture(data,path):
    with Image.open(path) as image:
        check(image.format=="PNG",path.name)
        actual = image.convert("RGBA")
    if data[1:3]==b"\1\1":
        # Decode each BGRA palette independently, including all transparent
        # entries. Pillow's direct TGA reader can discard the alpha channel.
        width,height,depth,flags = unpack_from("<HHBB",data,12)
        first,n,bits = unpack_from("<HHB",data,3)
        check((first,n,depth)==(0,256,8) and bits in (24,32),path.name,"palette")
        stride = bits//8
        start = 18+data[0]
        plane = start+stride*n
        indices = Image.frombytes("L",(width,height),data[plane:plane+width*height])
        if not flags & 32:
            indices = indices.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
        bands = [indices.point(list(data[start+i:plane:stride])) for i in (2,1,0)]
        bands.append(indices.point(list(data[start+3:plane:4])) if stride==4 else Image.new("L",indices.size,255))
        source = Image.merge("RGBA",bands)
    else:
        with Image.open(BytesIO(data)) as image:
            check(image.format in ("TGA","BMP"),path.name)
            # BI_RGB eyelid mask has opaque luminance, not a transparency channel.
            source = image.convert("RGBA")
    check(actual.size==source.size and actual.tobytes()==source.tobytes(),path.name,"RGBA mismatch")
    return actual.size


def animation(name,data,expected,size):
    magic,fps,count,tracks,images = unpack_from("<4s16x4I",data)
    check((magic,fps,tracks,images)==(b"INAS",60,1,1),name,"INAS")
    table = 36+count*64
    track,ncmd = unpack_from("<B3xI",data,table)
    check(track==1 and ncmd==count+2,name,ncmd)
    code = data[table+8:table+8+8*ncmd]
    commands = list(iter_unpack("<HHI",code))
    check(commands[0]==(2,0,ANIMATIONS[name]) and commands[-1]==(3,0,0),name,"loop markers")
    check(data[table+8+len(code):]==bytes(8)+(name+".tga").encode("cp932")+b"\0",name,"texture link")
    frames = []
    for kind,index,ticks in commands[1:-1]:
        check(kind==1 and index<count and ticks>0,name,index,ticks)
        x,y,w,h,dx,dy = unpack_from("<6h",data,36+index*64+48)
        check(0<=x<x+w<=size[0] and 0<=y<y+h<=size[1],name,index,"outside texture")
        frames.append([x,y,w,h,dx,dy,ticks])
    total = sum(f[-1] for f in frames)
    check(expected==dict(fps=fps,ticks=total,frames=frames),name,"timeline mismatch")
    return len(frames),total


def verify_images(game,out,manifest,names):
    check(set(manifest["animations"])==set(ANIMATIONS),"animation index")
    banks = {
        "ic":("IC/grp.pak",names-{"f0040","煙","湯煙","雨640x360","b105300"}),
        "root":("grp.pak",{"f0040","煙","湯煙","雨640x360"}),
        "bak":("bak.pak",{"b105300"}),
    }
    clips = {}
    shared = {}
    for bank,(archive,items) in banks.items():
        files = {n+(".bmp" if n=="f0040" else ".tga") for n in items}
        files.update(n+".ani" for n in items if n in ANIMATIONS)
        sizes,tracks = {},{}
        for filename,data in assets(game/archive,files):
            files.remove(filename)
            if filename in ("湯煙.tga","湯煙.ani","b105300.tga"):
                shared[filename]=sha256(data).digest()
            name,ext = filename.rsplit(".",1)
            check(name in manifest["bgs"][bank],bank,name)
            if ext=="ani":
                tracks[name]=data
            else:
                sizes[name]=compare_texture(data,out/"assets/bgs"/bank/(name+".png"))
        check(not files,archive,"missing",files)
        for n,track in tracks.items():
            clips[n]=animation(n,track,manifest["animations"][n],sizes[n])
    # 1007 and 1010_030 share root textures. Confirm that deduplication
    # preserved both episodes' source bytes, including the animation.
    for archive in ("IC/grp.pak","IC/bak.pak"):
        for filename,data in assets(game/archive,shared):
            check(shared.pop(filename)==sha256(data).digest(),archive,filename,"not identical")
    check(not shared,"missing IC duplicates",shared)
    check(len(names)==22 and set(clips)==set(ANIMATIONS),names,clips)
    check(sum(v[0] for v in clips.values())==270,clips)
    print("22 RGBA textures matched; INAS frames and ticks",dict(sorted(clips.items())))


def local(k):
    return (2,k,5,3,0,6,27)


def evaluate(w,env,text):
    """Evaluate one postfix expression at a particular instant."""
    stack=[]
    i=0
    while i<len(w):
        tag,v=w[i:i+2]
        i+=2
        if tag==5:
            raw=pack("<I",w[i])
            i+=1
            stack.append(unpack({3:"<i",4:"<f"}[v],raw)[0])
        elif tag==3:
            stack.append(text[v].decode("cp932"))
        elif tag==2 and w[i:i+5]==local(v)[2:]:
            stack.append(env[v])
            i+=5
        elif (tag,v)==(4,9):
            stack[-1]=sin(radians(stack[-1]))
        elif (tag,v)==(6,23):
            stack[-1]=-stack[-1]
        elif tag==6:
            b,a=stack.pop(),stack.pop()
            stack.append({16:lambda:a+b,17:lambda:a-b,18:lambda:a*b,19:lambda:a/b}[v]())
        else:
            raise ValueError(("unexpected overlay expression",w))
    return stack


def layer_calls(scene,data,text,rows):
    count,=unpack_from("<I",data,8)
    start=min(v for k,v in iter_unpack("<II",data[12:12+8*count]) if k<9990)
    calls={pc:(op,w) for pc,op,w in rows}
    envs=[{} for _ in range(3)]
    loop=delay=release=0
    duration=0
    moved=False
    body=list(statements(data,start))
    for index,(pc,w) in enumerate(body):
        if w[:2]==(2,19) and w[7:9]==(5,3) and len(w)==12 and w[-2:]==(6,0):
            duration=w[9]
            for e in envs:
                e[19]=duration
        if w[:2]==(0,5) and w[6:]==local(8)+(5,3,0,6,0):
            loop=duration
            for i,e in enumerate(envs):
                e[8]=loop*i/2
        if w[:2]==(0,2) and w[4:11]==local(8) and w[-4:]==(6,10,0,13) and moved:
            delay,=evaluate(w[11:-4],envs[0],text)
        if w[:1]==(2,) and w[1] in (29,33,43,44,48,49,50,26) and w[:7]==local(w[1]) and w[-2:]==(6,0):
            k=w[1]
            if k==26 and not (moved and w[7:9]==(5,4)):
                continue
            for e in envs:
                try:
                    e[k],=evaluate(w[7:-2],e,text)
                except (ValueError,KeyError,ZeroDivisionError):
                    e.pop(k,None)
            if k==26:
                a,_,b=[e[k] for e in envs]
                release=round(loop*(a-128)/(a-b))
        if moved and (w==(4,3) or w[-2:]==(4,153)):
            check(bool(release)==(w[-2:]==(4,153)),scene,pc,"loop barrier")
            yield pc,dict(ev="overlayWait",frames=loop,release=release)
            moved=False
            loop=release=0
        if pc not in calls:
            continue
        op,args=calls[pc]
        timer=op==185 and args[6:13]==local(9)
        if timer:
            # StartTimer, GetTimer and GetSkip control the loop. The client
            # emits individual SetBmpParam calls, finally releasing the slot.
            start_timer,read,skip,clamp,alpha=[r for _,r in body[index-5:index]]
            check(start_timer==(4,195) and read==local(8)+(4,204,6,0)
                  and skip[4:]==(4,205)+local(8)+local(19)+(6,12,6,14,0,13)
                  and clamp==local(8)+local(19)+(6,0)
                  and body[index+1][1]==(4,207)
                  and body[index+4][1]==(0,12,body[index-4][0]),scene,pc,"timer loop")
            check(alpha==local(9)+(5,3,255,5,3,255)+local(8)+(6,18)+local(19)+(6,19,6,17,6,0),
                  scene,pc,"timer alpha")
            for e in envs:
                e[9],=evaluate(alpha[7:-2],{8:duration,19:duration},text)
        samples=[evaluate(args,e,text) for e in envs]
        slot,*values=samples[0]
        cue=dict(ev="overlay",slot=slot)
        if op in (176,177):
            filename,z,*tail=values
            name,ext=filename.rsplit(".",1)
            # The two 1010_030 plates inherit the background grade. Other
            # LoadBmp calls specify an empty filter and full chroma. Anime
            # omits the numeric mode. Only the foreground uses z >= 12 in
            # these scripts, so verify the final flag against that grouping.
            mode=0 if name in ("v101204_bg","v101204_chr") else 2
            check((ext=="ani")== (op==177) and tail==([mode] if op==176 else [])+
                  ["",256,"bak" if name=="b105300" else "grp",int(z>=12)],scene,pc,tail)
            cue.update(action="show",name=name,z=z,atlas=op==177)
        elif op==180:
            cue.update(action="hide")
        elif op==185:
            blend,alpha,frames=values
            cue.update(action="fade",blend=blend,alpha=alpha,frames=frames,delay=delay)
            delay=0
            if timer:
                check(duration in (1600,2100) and frames==0,scene,pc,duration)
                cue.update(frames=duration*60//1000,wait=True,timerMs=duration)
        elif op==191:
            x,y,s=values
            cue.update(action="scale",cx=x,cy=y,scale=s)
        elif op==188 and args[3]==5:
            x,y=values
            cue.update(action="anchor",x=x,y=y)
        else:
            sine=False
            end=samples[2][1:]
            moved=values!=end
            if moved:
                check(loop>0,scene,pc,"motion outside loop")
                sine=any(not isclose((a+b)/2,mid,abs_tol=1e-6)
                         for a,b,mid in zip(values,end,samples[1][1:]))
                t=sin(radians(45)) if sine else .5
                for a,b,mid in zip(values,end,samples[1][1:]):
                    check(isclose(a+(b-a)*t,mid,abs_tol=1e-6),scene,pc,"motion curve",mid)
            cue.update(action="move",start=values,target=end,frames=loop if moved else 0,sine=sine)
        yield pc,cue


def verify(game,out):
    check_clients(game)
    manifest=json.loads((out/"data/manifest.json").read_bytes())
    buf,entries=read_kcap(game/"ck-gal.pak")
    table={e.name:e for e in entries}
    names={"雨640x360"}
    counts=Counter()
    for scene,rows in story_calls(game,FUNCTIONS):
        p=json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
        web=[r for i,op in enumerate([*p["ops"],{}])
             for r in [*p.get("visuals",{}).get(str(i),[]),op.get("rec",{})]
             if r.get("ev") in ("overlay","overlayWait")]
        check(rows or not web,scene,"unexpected layers")
        if not rows:
            continue
        text=table[scene+".txt"].payload(buf).split(b",")
        records=list(layer_calls(scene,table[scene+".bnr"].payload(buf),text,rows))
        check(len(web)==len(records),scene,len(records),len(web))
        active=set()
        for (pc,expected),cue in zip(records,web):
            check(expected==cue,scene,pc,expected,cue)
            action=cue.get("action","wait")
            counts[action]+=1
            if action=="show":
                names.add(cue["name"])
                active.add(cue["slot"])
            elif action!="wait":
                check(cue["slot"] in active,scene,pc,"unused slot")
                if action=="hide":
                    active.remove(cue["slot"])
        check(not active,scene,"unreleased layers")
    check(counts==dict(show=29,hide=29,move=19,scale=9,anchor=7,fade=87,wait=12),counts)
    print("180 ordered layer calls and 12 waits",dict(counts))
    verify_images(game,out,manifest,names)


if __name__=="__main__":
    args=game_args(game_parser(__doc__))
    verify(args.game,args.out)
