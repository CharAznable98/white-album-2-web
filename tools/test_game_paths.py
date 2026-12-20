"""Exercise game path priority and CLI diagnostics without loading game data."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch
import os
import subprocess
import sys

from game_paths import ARCHIVE, resolve_game


class GamePathsTest(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = patch.dict(os.environ, {"WA2_GAME":""})
        env.start()
        self.addCleanup(env.stop)

    def fixture(self, name):
        game = self.root / name
        game.mkdir()
        (game / ARCHIVE).touch()
        return game.resolve()

    def resolve(self, explicit=None):
        return resolve_game(explicit, search_root=self.root)

    def test_missing_single_and_multiple(self):
        (self.root / "WHITE ALBUM2 closing chapter incomplete").mkdir()
        with self.assertRaisesRegex(ValueError, "No game installation.*WA2_GAME"):
            self.resolve()
        one = self.fixture("WHITE ALBUM2 closing chapter A")
        self.assertEqual(self.resolve(), one)
        two = self.fixture("WHITE ALBUM2 closing chapter B")
        with self.assertRaisesRegex(ValueError, "Multiple game installations.*WA2_GAME") as err:
            self.resolve()
        for folder in (one,two):
            self.assertIn(str(folder),str(err.exception))

    def test_priority_and_invalid_override(self):
        self.fixture("WHITE ALBUM2 closing chapter")
        env = self.fixture("资料 副本")
        explicit = self.fixture("第二个路径")
        os.environ["WA2_GAME"] = str(env)
        self.assertEqual(self.resolve(),env)
        self.assertEqual(self.resolve(explicit),explicit)
        with self.assertRaisesRegex(ValueError, "GAME_DIR.*ck-gal.pak"):
            self.resolve(self.root/"missing")
        os.environ["WA2_GAME"] = str(self.root/"missing")
        with self.assertRaisesRegex(ValueError, "WA2_GAME.*ck-gal.pak"):
            self.resolve()
        self.assertEqual(self.resolve(explicit),explicit)

    def test_cli_invalid_override_stops_before_writes(self):
        # Each command has an explicit nonexistent input and a private output.
        os.environ["WA2_GAME"] = str(self.fixture("environment"))
        out = self.root / "unused"
        for task in ("extract","extract2","recompile","verify_script","verify_audio",
                     "verify_routes","verify_extract"):
            with self.subTest(task=task):
                path = Path(__file__).resolve().with_name(task+".py")
                result = subprocess.run([sys.executable,"-B","-X","utf8",str(path),
                                         str(self.root/"missing"),str(out)],
                                        capture_output=True,encoding="utf8")
                self.assertEqual(result.returncode,2,result.stderr)
                self.assertIn("GAME_DIR must point to a directory containing ck-gal.pak",result.stderr)
                self.assertFalse(out.exists())


if __name__ == "__main__":
    main()
