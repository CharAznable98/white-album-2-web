"""Cross-check every extracted clip against the client's original LAC directory and payload.
Run at the workspace root. No writes to client or public data.
"""
from pathlib import Path
from game_paths import game_args, game_parser
import json
import math
import os
import subprocess
import array
from collections import Counter
from soundbank import directory, stem
from extract2 import read_scripts
from bnr import statements, _split

args = game_args(game_parser(__doc__))
game, out = args.game, args.out
manifest = json.loads((out / "data/manifest.json").read_bytes())
voices = {}
seen = Counter()


def check_transcode(raw, converted):
    # Seven PCM effects were transcoded to meet the deployment limit.
    ffmpeg = os.environ.get("FFMPEG", "ffmpeg")
    def envelope(blob):
        result = subprocess.run([ffmpeg,"-v","error","-i","pipe:0","-ac","1","-ar","8000",
                                 "-f","s16le","pipe:1"],input=blob,stdout=subprocess.PIPE,check=True)
        x = array.array("h", result.stdout)
        return [math.sqrt(sum(a*a for a in x[i:i+400])) for i in range(0,len(x),400)]
    left, right = envelope(raw), envelope(converted)
    assert abs(len(left)-len(right))<=2, (len(left),len(right))
    score=sum(a*b for a,b in zip(left,right))/math.sqrt(sum(a*a for a in left)*sum(b*b for b in right))
    assert score > .98, score
    print("  Transcode envelope", name, round(score,4))
    seen["transcoded"]+=1


for scope, folder in (("ic","IC"),("root","")):
    for kind in ("voice","se","bgm"):
        path = game / folder / (kind.upper()+".PAK")
        entries = list(directory(path))
        with path.open("rb") as f:
            for i, (name,offset,size) in enumerate(entries):
                asset = stem(kind,i)
                target = out / "assets/audio" / kind / scope / (asset+".ogg")
                f.seek(offset)
                raw = f.read(size)
                converted = target.read_bytes()
                if raw != converted:
                    if kind=="se" and size>20*1024*1024 and converted[:4]==b"OggS":
                        check_transcode(raw, converted)
                    else:
                        raise ValueError(f"{name} differs from {target}")
                if kind=="voice":
                    voices[name]=f"{scope}/{asset}"
                else:
                    fields=name.split(".")[0].split("_")
                    match=manifest["sound"][kind][scope][str(int(fields[1]))]
                    if kind=="bgm":
                        match=match[int(fields[-1]=="B")]
                    assert asset == match, (path, name, match, asset)
                seen[kind]+=1
        print(scope,kind,len(entries),"verified",flush=True)

native = read_scripts(game/"ck-gal.pak")
for scene in manifest["scripts"]["root"]:
    if scene[0] not in "1235":
        continue
    compiled=json.loads((out/"data/scenario"/(scene+".json")).read_bytes())
    events=[o["rec"] for o in compiled["ops"] if o.get("rec",{}).get("ev")=="voice"]
    original=[]
    for body in statements(native[scene+".bnr"]):
        if 138 not in body and 139 not in body:
            continue
        _,ops=_split(body)
        for code,width in ((138,5),(139,6)):
            if (4,code) not in ops:
                continue
            end=next(i for i in range(len(body)-1) if body[i:i+2]==[4,code])
            words=body[end-3*width:end]
            assert len(words)==width*3 and all(words[k:k+2]==[5,3] for k in range(0,len(words),3)),(scene,words)
            args=words[2::3]
            group=scene[:4] if code==138 or args[2]==0xffffffff else str(args[2])
            number=args[-1] if code==138 else args[1]
            name=f"{group}_{number:04}_{args[0]:02}.OGG"
            original.append(voices[name])
    actual=[r["clip"] for r in events]
    assert original==actual,(scene,len(original),len(actual))
    seen["voice_ops"]+=len(actual)
assert seen["voice_ops"]==46012
print(dict(seen))
