"""Bind a release to the exact bilingual text and branch programs it was tested with."""
from base64 import b64encode
from hashlib import sha256


def scene_integrity(data, scripts, programs=None):
    paths = {f"scripts/{scope}/{scene}.txt": data / "scripts" / scope / (scene + ".txt")
             for scope, names in scripts.items() for scene in names}
    for scene in scripts["root"]:
        paths[f"scenario/{scene}.json"] = (programs or data / "scenario") / (scene + ".json")
    return {key: "sha256-" + b64encode(sha256(path.read_bytes()).digest()).decode("ascii")
            for key, path in paths.items()}
