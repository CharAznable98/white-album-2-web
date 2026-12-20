"""Build optional high-quality full-length movie streams from the original client.

python tools/film.py [GAME_DIR] [--out public/film] [--work archive/film-work]
Existing full MP4s in --work are validated and reused. Use a fresh --work
directory when changing sources or encoding settings. FFMPEG and FFPROBE may
point to executables outside PATH. No original or fallback file is modified.
"""
import argparse
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from game_paths import DEFAULT_OUT, resolve_game

MOVIES = ("020", "090", "110", "200", "220", "230")
IC = {"020", "090"}
CHUNK = 4 * 1024 * 1024
WORK = DEFAULT_OUT.parent / "archive" / "film-work"


def executable(name, sibling=None):
    configured = os.getenv(name.upper())
    path = shutil.which(configured or name)
    if not path and not configured and sibling:
        other = Path(sibling).with_name(name + Path(sibling).suffix)
        if other.is_file():
            return str(other)
    if not path:
        raise ValueError(f"Set {name.upper()} to the path of the {name} executable")
    return path


def inspect(probe, path):
    # Each input WMV and output AVC packet represents one display frame.
    # Sort movie PTS because the encoded file includes reordered B-frames.
    info = json.loads(subprocess.check_output([
        probe, "-v", "error", "-show_entries",
        "stream=codec_type,codec_name,width,height,pix_fmt,avg_frame_rate,duration,nb_frames",
        "-of", "json", str(path)
    ]))
    video, = [s for s in info["streams"] if s["codec_type"]=="video"]
    audio, = [s for s in info["streams"] if s["codec_type"]=="audio"]
    times = subprocess.check_output([
        probe, "-v", "error", "-select_streams", "v:0", "-show_entries",
        "packet=pts_time", "-of", "csv=p=0", str(path)
    ])
    pts = sorted(float(v) for v in times.splitlines() if v.strip())
    # IC/mv020 has a real 53ms frame and no constant-rate header. Preserve
    # its millisecond timestamps, even where rounding to 30 fps changes a frame.
    allowed = 1/30 if path.stem=="mv020" else 1/60
    if (not pts or any(b<=a for a,b in zip(pts,pts[1:]))
            or max(abs(t-i/30) for i,t in enumerate(pts)) >= allowed):
        raise ValueError(f"{path} is not on a complete 30 fps timeline")
    return video, audio, pts


def validate(probe, master, movie):
    source, _, before = master
    video, audio, after = inspect(probe, movie)
    if (video["codec_name"]!="h264" or audio["codec_name"]!="aac"
            or video["pix_fmt"]!="yuv420p"
            or (movie.stem!="mv020" and video["avg_frame_rate"]!="30/1")
            or any(source[k]!=video[k] for k in ("width","height"))):
        raise ValueError(f"Unexpected movie format in {movie}")
    if len(before)!=len(after) or int(video["nb_frames"])!=len(before):
        raise ValueError(f"Frame count changed for {movie}: {len(before)} -> {len(after)}")
    drift = max(abs(a-b) for a,b in zip(before,after))
    if (drift >= 1/60 or (movie.stem=="mv020" and drift>0)
            or abs(float(audio["duration"])-len(after)/30)>.1):
        raise ValueError(f"Timing mismatch in {movie}")
    with movie.open("rb") as stream:
        head = stream.read(1024*1024)
    if not (0 < head.find(b"moov") < head.find(b"mdat")):
        raise ValueError(f"Expected faststart in {movie}")
    print(f"{movie.name} verified {len(after)} frames, maximum PTS delta {drift*1000:.3f} ms",flush=True)


def encode(source, work, probe):
    target = work / (source.stem+".mp4")
    master = inspect(probe,source)
    if target.is_file():
        validate(probe,master,target)
        return target
    # The mv200 ASF header says 30000/1001, but all 3904 frames follow 30 fps.
    # Set input -r after checking every source timestamp. Never use output -r,
    # which can drop/duplicate frames and conflicts with passthrough.
    print("Encoding",source.name,flush=True)
    variable = source.stem=="mv020"
    with TemporaryDirectory(dir=work) as temp:
        movie = Path(temp) / target.name
        subprocess.run([
            executable("ffmpeg"), "-nostdin", "-v", "error", "-n",
            *([] if variable else ["-r", "30"]), "-i", str(source),
            "-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1",
            "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-threads:v", "8", "-fps_mode", "passthrough",
            *(["-enc_time_base:v","1:1000","-video_track_timescale","30000"] if variable else []),
            "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart", str(movie)
        ],check=True)
        validate(probe,master,movie)
        movie.replace(target)
    return target


def blocks(path):
    with path.open("rb") as stream:
        while chunk := stream.read(CHUNK):
            yield chunk


def write(path,data):
    if path.is_file() and path.read_bytes()==data:
        return
    with TemporaryDirectory(dir=path.parent) as folder:
        pending = Path(folder)/path.name
        pending.write_bytes(data)
        pending.replace(path)


def publish(movie,out):
    full = sha256()
    for block in blocks(movie):
        full.update(block)
    name = movie.stem+"-"+full.hexdigest()[:12]
    folder = out / name
    folder.mkdir(parents=True,exist_ok=True)
    integrity = []
    rebuilt = sha256()
    for i,block in enumerate(blocks(movie)):
        target = folder/f"{i}.bin"
        write(target,block)
        actual = target.read_bytes()
        rebuilt.update(actual)
        integrity.append("sha256-"+b64encode(sha256(actual).digest()).decode("ascii"))
    if rebuilt.digest()!=full.digest():
        raise ValueError(f"Reassembly mismatch for {movie}")
    print(name,len(integrity),"chunks",movie.stat().st_size,"bytes",flush=True)
    return dict(name=name,size=movie.stat().st_size,chunk=CHUNK,integrity=integrity)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game",nargs="?",metavar="GAME_DIR")
    parser.add_argument("--out",type=Path,default=DEFAULT_OUT/"film")
    parser.add_argument("--work",type=Path,default=WORK)
    args=parser.parse_args()
    try:
        game=resolve_game(args.game)
        probe=executable("ffprobe",os.getenv("FFMPEG"))
        sources=[(game/"IC" if key in IC else game)/f"mv{key}.pak" for key in MOVIES]
        for source in sources:
            if not source.is_file():
                parser.error(f"Missing {source}")
        args.work.mkdir(parents=True,exist_ok=True)
        with ThreadPoolExecutor(max_workers=3) as pool:
            jobs=[pool.submit(encode,src,args.work,probe) for src in sources]
            index={key:publish(job.result(),args.out) for key,job in zip(MOVIES,jobs)}
        write(args.out/"index.json",json.dumps(index,separators=(",",":")).encode())
    except (ValueError,OSError,subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__=="__main__":
    main()
