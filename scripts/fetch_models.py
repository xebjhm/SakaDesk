"""Download the face models into ``models/`` and verify their pinned SHA-256 (spec §10).

    uv run python scripts/fetch_models.py           fetch what is missing or wrong, verify
    uv run python scripts/fetch_models.py --check   verify only, no network

Exit 0 when both files are present and match ``model_files.SHA256``, else 1.
A download is written to ``<name>.part`` and renamed only after its hash
matches, so a broken download never leaves a file that looks complete; a
failed download (network error or wrong bytes) deletes its ``.part``, logs
one line and goes on with the other file. ``--check`` writes nothing and
opens no connection.
"""

from __future__ import annotations

import argparse
import http.client
import logging
import sys
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.services.memories.faces import model_files as mf  # noqa: E402

log = logging.getLogger("fetch_models")
TIMEOUT_S = 120.0


def _fetch(name: str, dest: Path, opener: Callable[..., Any]) -> bool:
    target = dest / name
    part = dest / (name + ".part")
    try:
        with opener(mf.url(name), timeout=TIMEOUT_S) as resp, part.open("wb") as out:
            while chunk := resp.read(1 << 20):
                out.write(chunk)
    except (OSError, http.client.HTTPException) as exc:  # URLError, timeouts, resets
        part.unlink(missing_ok=True)
        log.error("%s: download failed (%s)", name, type(exc).__name__)
        return False
    if mf.sha256_of(part) != mf.SHA256[name]:
        part.unlink()
        log.error("%s: downloaded bytes do not match the pinned SHA-256", name)
        return False
    part.replace(target)
    log.info("%s: fetched and verified", name)
    return True


def main(
    argv: list[str] | None = None,
    *,
    opener: Callable[..., Any] | None = urllib.request.urlopen,
) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="verify only")
    parser.add_argument("--dest", type=Path, default=None)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    dest: Path = args.dest if args.dest is not None else mf.model_dir()
    ok = True
    for name, want in mf.SHA256.items():
        path = dest / name
        if path.is_file() and mf.sha256_of(path) == want:
            continue
        if args.check or opener is None:
            log.error("%s: missing or not the pinned file", name)
            ok = False
            continue
        dest.mkdir(parents=True, exist_ok=True)  # only when a download starts
        ok = _fetch(name, dest, opener) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
