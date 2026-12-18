"""Write THIRD_PARTY_LICENSES.txt: the licence texts of every bundled package.

Run on the build machine, where everything PyInstaller bundles is installed:

    uv run python tooling/third_party.py --out THIRD_PARTY_LICENSES.txt

Python side: the distributions ``uv.lock`` reaches from the project's runtime
dependencies (extras followed, platform markers ignored), plus the build-group
tools that end up inside the app (``SHIPPED_WITH_DEPS``, ``SHIPPED_ALONE``).
Only those installed in the running environment are written: a package for
another platform is not installed on the build machine and is not bundled;
when any were left out this way, the run prints how many.
Frontend side: every package of ``frontend/package-lock.json`` that is not
marked ``dev``, its licence files read from ``frontend/node_modules`` (the run
stops with exit code 1 when that folder is missing). A package with no
licence file is written with the licence its own metadata declares; one with
neither stops the run with exit code 1. The file is written as UTF-8 with LF
line ends on every platform, and the size printed is the size on disk.
"""

from __future__ import annotations

import argparse
import importlib.metadata as md
import json
import re
import sys
import tomllib
from collections.abc import Iterable
from pathlib import Path
from typing import NamedTuple

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = "THIRD_PARTY_LICENSES.txt"

# Build-group tools that are part of the shipped app: pywebview is the window
# (imported at run time, with its own dependencies); PyInstaller's bootloader
# is the first code of SakaDesk.exe (its dependencies are build tools only).
SHIPPED_WITH_DEPS = ("pywebview",)
SHIPPED_ALONE = ("pyinstaller",)

_LICENCE_NAME = re.compile(r"^(licen[cs]e|copying|notice|authors|ofl)", re.IGNORECASE)
RULE = "=" * 78


class Entry(NamedTuple):
    """One bundled package: its name, version, declared licence and licence texts."""

    name: str
    version: str
    declared: str
    texts: tuple[tuple[str, str], ...]


def normalise(name: str) -> str:
    """A distribution name as the lockfile and the metadata both spell it."""
    return re.sub(r"[-_.]+", "-", name).lower()


def shipped_distributions(lock_text: str) -> set[str]:
    """Names of the distributions the app can bundle, from ``uv.lock``."""
    lock = tomllib.loads(lock_text)
    packages = {normalise(p["name"]): p for p in lock["package"]}
    project = next(p for p in lock["package"] if p.get("source", {}).get("virtual"))
    todo = [
        (normalise(d["name"]), tuple(d.get("extra", ())))
        for d in project.get("dependencies", [])
    ]
    todo += [(normalise(n), ()) for n in SHIPPED_WITH_DEPS]
    seen: set[tuple[str, tuple[str, ...]]] = set()
    while todo:
        item = todo.pop()
        if item in seen or item[0] not in packages:
            continue
        seen.add(item)
        pkg = packages[item[0]]
        deps = list(pkg.get("dependencies", []))
        for extra in item[1]:
            deps += pkg.get("optional-dependencies", {}).get(extra, [])
        todo += [(normalise(d["name"]), tuple(d.get("extra", ()))) for d in deps]
    names = {name for name, _ in seen}
    return names | {normalise(n) for n in SHIPPED_ALONE if normalise(n) in packages}


def _declared(meta: md.PackageMetadata) -> str:
    """The licence a distribution declares: expression, short field or classifiers."""
    expression = (meta.get("License-Expression") or "").strip()
    if expression:
        return expression
    short = (meta.get("License") or "").strip()
    if short and "\n" not in short and len(short) <= 80:
        return short
    classifiers = [
        c.rsplit("::", 1)[-1].strip()
        for c in meta.get_all("Classifier") or []
        if c.startswith("License ::")
    ]
    return ", ".join(classifiers)


def _dist_texts(dist: md.Distribution) -> tuple[tuple[str, str], ...]:
    """The licence files inside a distribution's ``.dist-info`` folder."""
    found = []
    for f in dist.files or []:
        parts = f.parts
        if len(parts) < 2 or not parts[0].endswith(".dist-info"):
            continue
        inside = parts[1:]
        nested = inside[0] in ("licenses", "license_files")
        if nested or (len(inside) == 1 and _LICENCE_NAME.match(inside[0])):
            path = Path(str(dist.locate_file(f)))
            if path.is_file():
                text = path.read_text(encoding="utf-8", errors="replace")
                found.append(("/".join(inside), text))
    return tuple(sorted(found))


def python_entries(
    lock_text: str, distributions: Iterable[md.Distribution]
) -> list[Entry]:
    """An entry for each shipped distribution that is installed, by name."""
    wanted = shipped_distributions(lock_text)
    entries: dict[str, Entry] = {}
    for dist in distributions:
        name = normalise(dist.metadata["Name"] or "")
        if name in wanted and name not in entries:
            entries[name] = Entry(
                name, dist.version, _declared(dist.metadata), _dist_texts(dist)
            )
    return [entries[name] for name in sorted(entries)]


def npm_entries(package_lock: dict, frontend: Path) -> list[Entry]:
    """An entry for each package of the lockfile that is not a dev dependency."""
    entries = []
    for key, info in sorted(package_lock.get("packages", {}).items()):
        if not key or info.get("dev") or info.get("devOptional"):
            continue
        folder = frontend / key
        texts = tuple(
            (f.name, f.read_text(encoding="utf-8", errors="replace"))
            for f in sorted(folder.iterdir() if folder.is_dir() else [])
            if f.is_file() and _LICENCE_NAME.match(f.name)
        )
        name = key.rsplit("node_modules/", 1)[-1]
        entries.append(
            Entry(
                name,
                str(info.get("version", "")),
                str(info.get("license") or ""),
                texts,
            )
        )
    return entries


def undeclared(entries: Iterable[Entry]) -> list[str]:
    """Packages with neither a licence file nor a declared licence."""
    return [e.name for e in entries if not e.texts and not e.declared]


def render(python: list[Entry], npm: list[Entry]) -> str:
    """The whole file: a header, then one block per package."""
    lines = [
        "SakaDesk: licences of the bundled third-party packages",
        "",
        "Generated when the app is built, from the packages in the build.",
        "The face models and the notes on OpenCV and numpy are in",
        "THIRD_PARTY_NOTICES.md, next to this file.",
        "",
    ]
    for title, entries in (("Python packages", python), ("Interface packages", npm)):
        lines += [RULE, f"{title} ({len(entries)})", RULE, ""]
        for e in entries:
            lines += [RULE, f"{e.name} {e.version}".rstrip()]
            lines += [f"Licence: {e.declared}"] if e.declared else []
            lines += [RULE, ""]
            for file_name, text in e.texts:
                lines += [f"--- {file_name} ---", "", text.rstrip("\n"), ""]
    return "\n".join(lines) + "\n"


class Build(NamedTuple):
    """The file's text, the packages that stop the run and those left out."""

    text: str
    bad: list[str]
    skipped: list[str]


class MissingNodeModules(Exception):
    """``frontend/node_modules`` is not installed: no interface licence texts."""


def build(
    root: Path | None = None, distributions: Iterable[md.Distribution] | None = None
) -> Build:
    """Build the file from the lockfiles and what is installed.

    ``bad`` lists the packages that stop the run (see :func:`undeclared`);
    ``skipped`` the shipped Python distributions ``uv.lock`` names that are
    not installed here (another platform's, or a broken environment). Raises
    :class:`MissingNodeModules` when ``frontend/node_modules`` is missing,
    since every interface package would then ship without its licence text.
    """
    root = ROOT if root is None else root
    frontend = root / "frontend"
    if not (frontend / "node_modules").is_dir():
        raise MissingNodeModules(str(frontend / "node_modules"))
    lock_text = (root / "uv.lock").read_text(encoding="utf-8")
    python = python_entries(
        lock_text, md.distributions() if distributions is None else distributions
    )
    skipped = sorted(shipped_distributions(lock_text) - {e.name for e in python})
    package_lock = json.loads(
        (frontend / "package-lock.json").read_text(encoding="utf-8")
    )
    npm = npm_entries(package_lock, frontend)
    return Build(render(python, npm), undeclared([*python, *npm]), skipped)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=ROOT / OUTPUT)
    args = parser.parse_args(argv)
    try:
        result = build()
    except MissingNodeModules:
        sys.stdout.write(
            "ERROR: frontend/node_modules is missing: run npm ci in frontend first "
            "(without it the list has no licence texts of the interface packages)\n"
        )
        return 1
    if result.bad:
        sys.stdout.write(
            "ERROR: no licence file and no declared licence for: "
            + ", ".join(sorted(result.bad))
            + "\n"
        )
        return 1
    # LF on every platform, so the file is the same bytes wherever it is built.
    with args.out.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(result.text)
    sys.stdout.write(f"wrote {args.out.name} ({args.out.stat().st_size} bytes)\n")
    count = len(result.skipped)
    if count == 1:
        sys.stdout.write(
            "1 locked Python package is not installed here and was left out\n"
        )
    elif count > 1:
        sys.stdout.write(
            f"{count} locked Python packages are not installed here and were left out\n"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
