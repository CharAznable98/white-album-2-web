"""Rebuild scenario metadata without converting unchanged media or overwriting text."""
import json
from bisect import bisect_left
from pathlib import Path
from tempfile import TemporaryDirectory
from extract2 import read_scripts
from game_paths import game_args, game_parser
from scenario import compile_scene
from soundbank import SoundBank
from overlays import supplement
import transitions
from integrity import scene_integrity


def rebuild(game, out, refresh_overlays=False):
    bank = SoundBank(game)
    data = out / "data"
    manifest = data / "manifest.json"
    m = json.loads(manifest.read_text(encoding="utf8"))
    scripts = read_scripts(game / "ck-gal.pak")
    with TemporaryDirectory(dir=out.parent) as folder:
        stage = Path(folder)
        for scene in m["scripts"]["root"]:
            text = (data / "scripts/root" / (scene + ".txt")).read_text(encoding="utf8")
            compile_scene(scene, scripts[scene + ".bnr"], text, stage, bank)
        files = list((stage / "data/scenario").glob("*.json"))
        for path in files:
            original = json.loads((data / "scenario" / path.name).read_bytes())
            result = json.loads(path.read_bytes())
            # Existing saves store the raw instruction offset. Never shift it silently.
            def addresses(obj):
                return obj["entry"], [op if op["t"] != "effect" else op["rec"]["ev"] for op in obj["ops"]]
            before, after = addresses(original), addresses(result)
            if before != after and result.get("inserted") and not original.get("inserted"):
                # Mirror resumeIndex: only these new line/speaker commands can
                # change an old index. All previous branch destinations survive.
                extra = result["inserted"]
                assert all(result["ops"][i]["t"] in ("line","speaker") for i in extra)
                def old(i):
                    return i-bisect_left(extra,i)
                after = ({k:old(i) for k,i in after[0].items()},
                         [dict(op,to=old(op["to"])) if isinstance(op,dict) and op["t"]=="branch"
                          else dict(t="speaker",token=0) if path.stem=="2001" and op==dict(t="speaker",token=595) else op
                          for i,op in enumerate(after[1]) if i not in extra])
            if before != after:
                raise ValueError(f"Save offset or story change in {path.name} requires migration")
        m.pop("audio", None)
        m["integrity"] = scene_integrity(data, m["scripts"], stage / "data/scenario")
        m["sound"] = bank.catalog
        if refresh_overlays or not m.get("animations") or any(
            name not in m["bgs"]["root"] or not (out / f"assets/bgs/root/{name}.png").is_file()
            for name in ["f0040", *map(transitions.mask_name, transitions.MASKS)]
        ):
            supplement(game, out, m)
        for path in files:
            path.replace(data / "scenario" / path.name)
        tmp = stage / "manifest.json"
        tmp.write_text(json.dumps(m, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
        tmp.replace(manifest)
    print(f"Compiled {len(files)} programs, save offsets verified, {len(bank.voices)} voice names")


if __name__ == "__main__":
    parser=game_parser(__doc__)
    parser.add_argument("--refresh-overlays", action="store_true")
    args=game_args(parser)
    rebuild(args.game, args.out, args.refresh_overlays)
