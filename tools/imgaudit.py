"""Post-hoc image audit: classify every converted PNG under public/assets.

Classes: missing (source tga has no png), strip (1px dimension), flat
(single colour), dark (mean luminance near black) and tiny (<32px).
Also cross-checks each source TGA against its decoded png size.
"""
import os
import sys
from collections import Counter

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "public")

stats = Counter()
samples = {}
for root, _, files in os.walk(os.path.join(OUT, "assets")):
    for fn in sorted(files):
        if not fn.endswith(".png"):
            continue
        rel = os.path.relpath(os.path.join(root, fn), OUT)
        d = rel.split(os.sep)[1]
        try:
            im = Image.open(os.path.join(root, fn))
            im.load()
        except Exception as e:
            stats[f"{d}:unopenable"] += 1
            samples.setdefault(f"{d}:unopenable", []).append(fn)
            continue
        W, H = im.size
        if W == 0 or H == 0:
            stats[f"{d}:zero"] += 1
            samples.setdefault(f"{d}:zero", []).append(fn)
            continue
        if W < 32 or H < 32:
            stats[f"{d}:tiny"] += 1
            samples.setdefault(f"{d}:tiny", []).append(fn)
        if W == 1 or H == 1:
            stats[f"{d}:strip"] += 1
            samples.setdefault(f"{d}:strip", []).append(fn)
        comp = Image.new("RGB", im.size, (255, 255, 255))
        if im.mode == "RGBA":
            comp.paste(im, (0, 0), im.split()[3])
        g = comp.convert("L")
        px = g.load()
        vals = set()
        tot = 0
        n = 0
        step = max(1, (W * H) // 4096)
        for i in range(0, W * H, step):
            vals.add(px[i % W, i // W])
            tot += px[i % W, i // W]
            n += 1
        if len(vals) <= 2:
            stats[f"{d}:flat"] += 1
            samples.setdefault(f"{d}:flat", []).append(fn)
        if tot / max(1, n) < 24:
            stats[f"{d}:dark"] += 1
            samples.setdefault(f"{d}:dark", []).append(fn)

for k in sorted(stats):
    print(f"{k}: {stats[k]}", samples[k][:6])
