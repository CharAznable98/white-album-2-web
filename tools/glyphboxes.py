"""Per-glyph ink boxes from the proportional font atlas.

Vertical-only dilation merges a glyph's strokes without fusing horizontal
neighbours; nearby components are then merged and boxes sorted row-major,
which reproduces the font's code order.
"""
import json
import os
import sys
from collections import deque

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "public")
im = Image.open(os.path.join(OUT, "assets", "fonts", "fnt.png")).convert("L")
px = im.load()
W, H = im.size
mask = bytearray(W * H)
for y in range(H):
    base = y * W
    for x in range(W):
        mask[base + x] = 1 if px[x, y] > 60 else 0

# vertical dilation radius 2
vd = bytearray(W * H)
for y in range(H):
    base = y * W
    for x in range(W):
        if mask[base + x]:
            for dy in range(-3, 4):
                yy = y + dy
                if 0 <= yy < H:
                    vd[yy * W + x] = 1

seen = bytearray(W * H)
comps = []
for i in range(W * H):
    if vd[i] and not seen[i]:
        q = deque([i])
        seen[i] = 1
        pts = []
        while q:
            p = q.popleft()
            pts.append(p)
            x = p % W
            y = p // W
            for dy in (0, 1, -1, 2, -2):
                for dx in (0,):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < W and 0 <= ny < H:
                        r = ny * W + nx
                        if vd[r] and not seen[r]:
                            seen[r] = 1
                            q.append(r)
        xs = [p % W for p in pts]
        ys = [p // W for p in pts]
        comps.append((min(xs), min(ys), max(xs) + 1, max(ys) + 1, len(pts)))
comps = [c for c in comps if c[4] >= 12]
print("components:", len(comps))

# merge nearby components (gap <= 3 px) via spatial buckets
buckets = {}
for i, (x0, y0, x1, y1, n) in enumerate(comps):
    buckets.setdefault((y0 // 24, x0 // 24), []).append(i)
merged_idx = list(range(len(comps)))
for a in range(len(comps)):
    if merged_idx[a] != a:
        continue
    x0, y0, x1, y1, n = comps[a]
    for gy in range(y0 // 24 - 1, y0 // 24 + 2):
        for gx in range(x0 // 24 - 1, x0 // 24 + 2):
            for b in buckets.get((gy, gx), []):
                if b == a or merged_idx[b] != b:
                    continue
                X0, Y0, X1, Y1, m = comps[b]
                if X0 <= x1 + 3 and x0 <= X1 + 3 and Y0 <= y1 + 3 and y0 <= Y1 + 3:
                    merged_idx[b] = a
                    comps[a] = (min(x0, X0), min(y0, Y0), max(x1, X1), max(y1, Y1), n + m)
                    x0, y0, x1, y1 = comps[a][:4]
comps = [comps[i] for i in range(len(comps)) if merged_idx[i] == i]

# row-major order
comps.sort(key=lambda c: (c[1], c[0]))
boxes = [(c[0], c[1], c[2] - c[0], c[3] - c[1]) for c in comps]
print("glyph boxes:", len(boxes))
from collections import Counter
hw = Counter((w // 8) * 8 for _, _, w, _ in boxes)
hh = Counter((h // 8) * 8 for _, _, _, h in boxes)
print("width hist:", sorted(hw.items())[:8])
print("height hist:", sorted(hh.items())[:8])
with open(os.path.join(OUT, "data", "glyphboxes.json"), "w", encoding="utf-8") as f:
    json.dump([list(b) for b in boxes], f)
print("wrote glyphboxes.json")
