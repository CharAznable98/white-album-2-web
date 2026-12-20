"""Shared native game directory selection for extraction and verification."""
from argparse import ArgumentParser
import os
from pathlib import Path

DEFAULT_OUT = Path(__file__).resolve().parents[1] / "public"
SEARCH_ROOT = Path.home() / "Games"
ARCHIVE = "ck-gal.pak"


def resolve_game(explicit=None, *, search_root=SEARCH_ROOT):
    """Invalid explicit paths fail immediately, even with a valid fallback."""
    env = os.getenv("WA2_GAME")
    if explicit is not None or env:
        source = "GAME_DIR" if explicit is not None else "WA2_GAME"
        game = Path(explicit if explicit is not None else env).expanduser().resolve()
        if not (game / ARCHIVE).is_file():
            raise ValueError(f"{source} must point to a directory containing {ARCHIVE}. Got {game}")
        return game
    matches = sorted({folder.resolve() for folder in search_root.glob("*WHITE ALBUM2*closing chapter*")
                      if (folder / ARCHIVE).is_file()})
    if len(matches) == 1:
        return matches[0]
    hint = f"Pass GAME_DIR or set WA2_GAME to the directory containing {ARCHIVE}."
    if not matches:
        raise ValueError(f"No game installation found under {search_root}. {hint}")
    listing = "\n".join(f"  {path}" for path in matches)
    raise ValueError(f"Multiple game installations found. {hint}\n{listing}")


def game_parser(description):
    parser = ArgumentParser(description=description)
    parser.add_argument("game", nargs="?", metavar="GAME_DIR",
                        help=f"Client directory with {ARCHIVE}. Defaults to WA2_GAME, then a single match under {SEARCH_ROOT}.")
    parser.add_argument("out", nargs="?", type=Path, default=DEFAULT_OUT,
                        metavar="OUT_DIR", help="Web assets directory (default: project public/)")
    return parser


def game_args(parser, *, allow_archive=False):
    args = parser.parse_args()
    # test_chinese --archive historically accepts the .pak itself.
    if allow_archive and args.game is not None:
        path = Path(args.game).expanduser()
        if path.is_file():
            args.archive = path.resolve()
            return args
    try:
        args.game = resolve_game(args.game)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    if allow_archive:
        args.archive = args.game / ARCHIVE
    return args
