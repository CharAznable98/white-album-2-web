"""Read-only 720p client vs web audit. Stdout is one JSON object.

Usage: python tools/verify_movie_quality.py [GAME_DIR] [--samples 72] [--jobs 2]
Pass --prefer-dir archive/film-work to test the available HD replacements.
Pass --published to verify and assemble public/film chunks in temporary storage.
WA2_GAME, FFMPEG and FFPROBE can supply the local inputs and executables.
No decoded frames leave FFmpeg. All metric records are read from pipes.
"""
import argparse
from base64 import b64encode
from bisect import bisect_left
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from math import log10
import os
from pathlib import Path
import re
import shutil
from statistics import fmean, median
import subprocess
import sys
from tempfile import TemporaryDirectory

from game_paths import DEFAULT_OUT as PUBLIC, resolve_game


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def sources(game, movies_dir, prefer_dir):
    manifest = json.loads((PUBLIC / "data/manifest.json").read_bytes())
    calls = {"000": "startup"}
    for scene in manifest["scripts"]["root"]:
        if scene[0] not in "1235":
            continue
        program = json.loads((PUBLIC / "data/scenario" / (scene + ".json")).read_bytes())
        for op in program["ops"]:
            if op["t"] == "movie":
                calls[f"{op['id']*10:03}"] = scene
    require(len(calls) == 16, "Expected startup and 15 distinct story movies")
    for key, scene in sorted(calls.items()):
        name = manifest["movies"].get(key) or manifest["movies"].get("ic" + key)
        require(name and re.fullmatch(r"assets/movies/mv" + key + r"\.mp4", name, re.I), key)
        client = game / ("IC" if "ic" + key in manifest["movies"] else "") / (Path(name).stem + ".pak")
        # IC source filenames include uppercase MV. A Linux build can also
        # contain normalized lowercase HD replacements.
        candidates = (Path(name).name, "mv"+key+".mp4")
        web = next((folder / filename for folder in (prefer_dir,movies_dir) if folder
                    for filename in candidates if (folder / filename).is_file()), None)
        yield key, scene, client, web


def reassemble(key, entry, temp):
    """Verify each published chunk and the complete digest before probing."""
    base = (PUBLIC / "film").resolve()
    name = entry["name"]
    require(re.fullmatch("mv"+key+"-[0-9a-f]{12}", name, re.I), "Invalid film ID "+key)
    size, chunk, hashes = entry["size"], entry["chunk"], entry["integrity"]
    require(type(size) is int and size > 0 and type(chunk) is int and chunk > 0
            and isinstance(hashes, list) and len(hashes) == (size+chunk-1)//chunk,
            "Invalid film chunk index "+key)
    target = temp / ("mv"+key+".mp4")
    digest = sha256()
    with target.open("xb") as f:
        for i, expected in enumerate(hashes):
            path = (base / name / f"{i}.bin").resolve()
            length = min(chunk, size-i*chunk)
            require(path.is_relative_to(base) and path.is_file() and path.stat().st_size == length,
                    f"Invalid or missing chunk {key}/{i}")
            part = sha256()
            with path.open("rb") as src:
                while block := src.read(1024*1024):
                    digest.update(block)
                    part.update(block)
                    f.write(block)
            require(expected == "sha256-"+b64encode(part.digest()).decode("ascii"),
                    f"Checksum mismatch for chunk {key}/{i}")
    require(target.stat().st_size == size and name.endswith(digest.hexdigest()[:12]),
            f"Reassembled film {key} differs from its published index")
    return target


def measure(args, pair):
    key, scene, native, web = pair
    if key in args.published_index:
        # Only materialize the requested movie for the duration of its audit.
        with TemporaryDirectory(prefix="wa2-film-quality-") as work:
            movie = reassemble(key, args.published_index[key], Path(work))
            return audit(args, (key, scene, native, movie))
    require(web is not None, "Missing movie "+key)
    return audit(args, pair)


def run(*args):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=240)
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf8", "replace")[-1200:])
    return result.stdout.decode("utf8", "replace")


def probe(exe, path, codec):
    # Packet order can be decode order (H.264 B-frames). Sort by presentation
    # time, not DTS; some ASF inputs advertise an unusable nominal 1000 fps.
    raw = run(exe, "-v", "error", "-select_streams", "v:0", "-show_packets",
              "-show_entries", "stream=codec_name,width,height,pix_fmt,r_frame_rate:packet=pts_time",
              "-of", "json", path)
    info = json.loads(raw)
    v, = info["streams"]
    require((v["codec_name"], v["width"], v["height"], v["pix_fmt"]) ==
            (codec, 1280, 720, "yuv420p"), (path.name, v))
    pts = sorted(float(p["pts_time"]) for p in info["packets"])
    require(len(pts) > 12 and len(set(pts)) == len(pts), path.name + " timestamps")
    return pts, v["r_frame_rate"]


def select(indices):
    require(sorted(set(indices)) == indices, "Non-monotonic selection")
    expression = "+".join(f"eq(n,{i})" for i in indices)
    # After selecting original presentation-frame numbers, make the pair's
    # synthetic PTS identical so framesync cannot choose a neighbouring frame.
    return f"select='{expression}',settb=1/1000,setpts=N*40"


def compare(exe, native, web, indices, mapped):
    graph = (f"[0:v]{select(indices)},signalstats,blackframe=amount=0:threshold=24[src];"
             f"[1:v]{select(mapped)},split=2[w1][w2];"
             "[src][w1]ssim=shortest=1[pass];"
             "[pass][w2]psnr=shortest=1,metadata=print:file=-")
    text = run(exe, "-nostdin", "-hide_banner", "-nostats", "-v", "error", "-xerror",
               "-filter_complex_threads", "1", "-threads", "1", "-i", native,
               "-threads", "1", "-i", web, "-filter_complex", graph, "-an", "-f", "null", "-")
    result = []
    for line in text.splitlines():
        if line.startswith("frame:"):
            result.append({})
        elif line.startswith("lavfi."):
            key, value = line.split("=", 1)
            result[-1][key[6:]] = float(value)
    require(len(result) == len(indices), f"{web.name} missing compared frames")
    return result


def summarize(rows):
    if not rows:
        return None
    ssim = sorted(x["ssim.All"] for x in rows)
    mse = fmean(x["psnr.mse_avg"] for x in rows)
    return dict(n=len(rows), ssim=round(fmean(ssim), 6), ssim_y=round(fmean(x["ssim.Y"] for x in rows), 6),
                p05_ssim=ssim[int((len(ssim)-1)*0.05)], min_ssim=ssim[0],
                below_095=sum(x < .95 for x in ssim),
                psnr_db=round(10*log10(255**2/mse), 3) if mse > 0 else None)


def cadence(exe, native, web, a, b):
    """Find missing source frames independently of the quality samples.

    For web frame n compare all possible original frames n..n+gap in one
    FFmpeg pass. Interleave per-offset SSIM results by synthetic timestamps,
    then find the globally best path with nondecreasing cumulative drops.
    This estimates positions in motion; exact duplicates can be ambiguous.
    """
    gap = len(a)-len(b)
    require(0 < gap <= 4, "Unexpected frame gap; inspect cadence manually")
    width = gap + 1
    offsets = range(width)
    graph = []
    for side, name in enumerate("sw"):
        graph.append(f"[{side}:v]scale=320:180:flags=area,format=yuv420p,split={width}" +
                     "".join(f"[{name}{j}]" for j in offsets))
    for j in offsets:
        for name in "sw":
            skip = j if name == "s" else 0
            graph.append(f"[{name}{j}]trim=start_frame={skip},settb=1/1000,setpts=N*{width}+{j}[p{name}{j}]")
        graph.append(f"[ps{j}][pw{j}]ssim=shortest=1[m{j}]")
    graph.append("".join(f"[m{j}]" for j in offsets) +
                 f"interleave=nb_inputs={width}:duration=longest,metadata=print:key=lavfi.ssim.Y:file=-")
    text = run(exe, "-nostdin", "-v", "error", "-xerror", "-filter_complex_threads", "1",
               "-threads", "1", "-i", native, "-threads", "1", "-i", web,
               "-filter_complex", ";".join(graph), "-an", "-f", "null", "-")
    values = [float(v) for v in re.findall(r"lavfi.ssim.Y=([.0-9-]+)", text)]
    require(len(values) == len(b)*width, "Missing frame in cadence analysis")
    paths = [(0., [])] + [(float("inf"), [])]*gap
    for n in range(len(b)):
        prev = paths
        paths = []
        for j in offsets:
            k = min(range(j+1), key=lambda i: prev[i][0])
            cost, missing = prev[k]
            paths.append((cost + 1-values[n*width+j], missing+list(range(n+k, n+j))))
    cost, missing = paths[-1]
    return dict(method="monotonic 320x180 luma SSIM over all web frames",
                pairs=len(b), mean_ssim_y=round(1-cost/len(b), 6),
                estimated_missing_native_frames_0_based=missing, native_pts_seconds=[a[i] for i in missing])


def audit(args, pair):
    key, scene, native, web = pair
    a, native_rate = probe(args.ffprobe, native, "wmv3")
    b, web_rate = probe(args.ffprobe, web, "h264")
    period = median(y-x for x, y in zip(a, a[1:]))
    count = min(args.samples, len(a)//4)
    indices = [int((i+.5)*len(a)/count) for i in range(count)]
    same = len(a) == len(b)
    def nearest(t):
        j = bisect_left(b, t)
        return min((max(0, j-1), min(j, len(b)-1)), key=lambda k: abs(b[k]-t))
    mapped = indices[:] if same else [nearest(a[i]) for i in indices]
    errors = [abs(a[i]-b[j]) for i, j in zip(indices, mapped)]
    require(max(errors) < 2*period, f"Timeline differs in {key}: {max(errors)}")
    primary = compare(args.ffmpeg, native, web, indices, mapped)
    # For frame-count conversion, expose the unadjusted PTS score too.
    # Neighbours are a diagnostic upper bound, never used for equal counts.
    candidates = [(0, primary)]
    if not same:
        for delta in (-1, 1):
            candidates.append((delta, compare(args.ffmpeg, native, web, indices, [j+delta for j in mapped])))
    chosen, raw, details, pairs = [], [], [], []
    for n, frame in enumerate(primary):
        if frame["blackframe.pblack"] >= 99 or frame["signalstats.YMAX"]-frame["signalstats.YMIN"] < 16:
            continue
        delta, best = max(((d, data[n]) for d, data in candidates), key=lambda x: x[1]["ssim.Y"])
        chosen.append(best)
        raw.append(frame)
        if frame["signalstats.YHIGH"]-frame["signalstats.YLOW"] >= 32:
            details.append(best)
        pairs.append(dict(native_frame=indices[n], web_frame=mapped[n]+delta, shift=delta,
                          seconds=round(a[indices[n]], 3), ssim=best["ssim.All"], ssim_y=best["ssim.Y"]))
    require(len(chosen) >= 3, key + " insufficient nonblank samples")
    result = dict(id=key, scene=scene, frames=[len(a), len(b)], size_bytes=[native.stat().st_size, web.stat().st_size],
                  alignment="same_index" if same else "nearest_pts_plus_minus_one",
                  max_initial_pts_delta_ms=round(max(errors)*1000, 3),
                  selected=count, rejected_blank=count-len(chosen), shifted=sum(p["shift"] != 0 for p in pairs),
                  initial=summarize(raw), aligned=summarize(chosen), contrast=summarize(details),
                  worst=min(pairs, key=lambda x: x["ssim"]))
    if not same:
        result["cadence"] = cadence(args.ffmpeg, native, web, a, b)
        result["cadence"]["declared_rates"] = [native_rate, web_rate]
        result["cadence"]["measured_fps"] = [round((len(t)-1)/(t[-1]-t[0]),6) for t in (a,b)]
    if args.frames:
        result["samples"] = pairs
    print(f"{key} n={len(chosen)}/{count} SSIM={result['aligned']['ssim']} "
          f"PSNR={result['aligned']['psnr_db']}", file=sys.stderr, flush=True)
    return result, chosen, raw, details


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", nargs="?", metavar="GAME_DIR")
    parser.add_argument("--jobs", type=int, choices=(1, 2), default=2)
    parser.add_argument("--samples", type=int, default=72)
    parser.add_argument("--frames", action="store_true", help="Include retained sample frame numbers")
    parser.add_argument("--id", action="append", help="Restrict to a three-digit movie ID")
    parser.add_argument("--movies-dir",type=Path,default=PUBLIC/"assets/movies",
                        help="Directory of replacement MP4s with the original filenames")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--prefer-dir", type=Path,
                           help="Prefer HD replacements present here, otherwise use --movies-dir")
    selection.add_argument("--published", action="store_true",
                           help="Verify public/film chunks in temp space, fallback only for unlisted movies")
    args = parser.parse_args()
    try:
        args.game = resolve_game(args.game)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    if not 16 <= args.samples <= 160:
        parser.error("Use 16..160 samples")
    args.ffmpeg = shutil.which(os.getenv("FFMPEG") or "ffmpeg")
    if not args.ffmpeg:
        parser.error("Install FFmpeg or set FFMPEG")
    args.ffprobe = os.getenv("FFPROBE") or str(Path(args.ffmpeg).with_stem("ffprobe"))
    args.published_index = json.loads((PUBLIC/"film/index.json").read_bytes()) if args.published else {}
    require(isinstance(args.published_index, dict) and (not args.published or args.published_index),
            "Expected a non-empty published film index")
    pairs = [x for x in sources(args.game,args.movies_dir,args.prefer_dir) if not args.id or x[0] in args.id]
    require(not args.id or len(pairs) == len(set(args.id)), "Unknown movie ID")
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        results = list(pool.map(lambda pair: measure(args, pair), pairs))
    totals = [summarize([row for item in results for row in item[i]]) for i in (1, 2, 3)]
    print(json.dumps(dict(format="1280x720 yuv420p", movies=len(results), samples_per_movie=args.samples,
                          filter="source <99% Y<24 and Y range >=16; contrast subset Y90-Y10 >=32",
                          aggregate="per retained sample, pooled PSNR from YUV mean squared error",
                          aligned=totals[0], initial=totals[1], contrast=totals[2],
                          results=[x[0] for x in results]), allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
