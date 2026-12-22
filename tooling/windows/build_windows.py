import ast
import os
import re
import subprocess
import shutil
import sys
import tomllib
from pathlib import Path

# Paths
PROJECT_ROOT = Path(__file__).parent.parent.parent.resolve()
DIST_DIR = PROJECT_ROOT / "dist"
BUILD_DIR = PROJECT_ROOT / "build"
ISS_SCRIPT = PROJECT_ROOT / "tooling" / "windows" / "setup.iss"
PYPROJECT_TOML = PROJECT_ROOT / "pyproject.toml"
# The table of the modules PyInstaller compiles into the app's PYZ archive, written
# beside the build (its work folder is named after the spec): a Python literal.
PYZ_TOC = BUILD_DIR / "build_windows" / "PYZ-00.toc"
# Modules the app must never ship, matched as a name or a dotted prefix: the packager
# itself and numpy's packaging hook, which imports it, and the developer tools the spec
# excludes (the mypy type checker, the pytest test runner). playwright's own
# `playwright._impl.__pyinstaller` hook package is another name: harmless (never imported
# at run time) and not matched; so is `mypy_extensions`, a run-time package.
FORBIDDEN_MODULES = ("PyInstaller", "numpy._pyinstaller", "mypy", "pytest", "_pytest")

# Everything in frontend/dist is bundled into the installer and served by the app
# (a real paid-message export once shipped this way; security audit 2026-11-13).
# frontend/public's allowlist (tests/test_release_hygiene.py) lacks index.html,
# which Vite builds from frontend/index.html.
DIST_ALLOWED_FILES = frozenset({"index.html", "logo-192.png", "logo-32.png"})
DIST_ALLOWED_DIRS = frozenset({"assets"})


def get_version() -> str:
    """Extract version from pyproject.toml."""
    with open(PYPROJECT_TOML, "rb") as f:
        data = tomllib.load(f)
    version: str = data["project"]["version"]
    return version


def run_command(cmd, cwd=None):
    print(f"Running: {' '.join(cmd)}")
    subprocess.check_call(cmd, cwd=cwd)


def find_iscc():
    """Find Inno Setup Compiler executable."""
    # Check PATH first
    iscc = shutil.which("ISCC")
    if iscc:
        return iscc

    # Check standard locations
    possible_paths = [
        r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
        r"C:\Program Files\Inno Setup 6\ISCC.exe",
    ]

    for p in possible_paths:
        if os.path.exists(p):
            return p

    return None


def verify_frontend_dist(dist: Path) -> None:
    """Stop the build when frontend/dist holds anything but the UI build.

    Allowed: the files in DIST_ALLOWED_FILES and the directories in
    DIST_ALLOWED_DIRS. Anything else is named and the build exits with code 1
    before PyInstaller bundles it.
    """
    unexpected = sorted(
        entry.name
        for entry in dist.iterdir()
        if not (
            (entry.is_file() and entry.name in DIST_ALLOWED_FILES)
            or (entry.is_dir() and entry.name in DIST_ALLOWED_DIRS)
        )
    )
    if unexpected:
        sys.stdout.write(
            f"ERROR: unexpected entries in frontend/dist: {', '.join(unexpected)}\n"
            "Only the UI build may ship (index.html, logo-192.png, logo-32.png, "
            "assets/). Remove them (check frontend/public) and rebuild.\n"
        )
        sys.exit(1)


# The recap's design gallery (frontend/src/design/DesignPage.tsx and what only it imports) is
# loaded behind `import.meta.env.DEV`, so a production build drops it. Finding either marker
# in the UI build means the guard broke: the test id of the gallery's single page, and an
# invented roster name that only the gallery's fixtures hold (openingRoster.ts,
# personalVariants.ts), so a fixture imported without the gallery page is caught too. A
# marker is found as written or with its non-ASCII characters as \uXXXX escapes.
DEV_GALLERY_MARKERS = ("recap-gallery-single", "雲井 つばさ")


def _marker_forms(marker: str) -> tuple[str, ...]:
    """``marker`` as written and with each non-ASCII character as ``\\uXXXX``
    (lower- and upper-case hex), the forms a bundler may emit."""
    lower = "".join(c if ord(c) < 128 else f"\\u{ord(c):04x}" for c in marker)
    upper = "".join(c if ord(c) < 128 else f"\\u{ord(c):04X}" for c in marker)
    return tuple(dict.fromkeys((marker, lower, upper)))


def _holds_dev_gallery(text: str) -> bool:
    return any(
        form in text for marker in DEV_GALLERY_MARKERS for form in _marker_forms(marker)
    )


def verify_no_dev_gallery(dist: Path) -> None:
    """Stop the build when the UI build contains the dev-only recap gallery.

    A UI build whose ``assets`` folder is missing or holds no ``.js`` file
    stops the build too: there is nothing to search, so it is not a pass.
    """
    scripts = sorted((dist / "assets").glob("*.js"))
    if not scripts:
        sys.stdout.write(
            "ERROR: the UI build has no scripts in assets/; "
            "the dev gallery check cannot run.\n"
        )
        sys.exit(1)
    hits = sorted(
        script.name
        for script in scripts
        if _holds_dev_gallery(script.read_text(encoding="utf-8", errors="replace"))
    )
    if hits:
        sys.stdout.write(
            "ERROR: the UI build contains the dev-only recap gallery "
            f"({', '.join(hits)}); it must stay behind import.meta.env.DEV.\n"
        )
        sys.exit(1)


# The in-app updater checks release signatures with cryptography, imported
# lazily (backend/services/release_signing.py), so a build without it would
# only fail when an update is offered. Stop the build instead.
UPDATE_VERIFIER_BINDINGS = Path("cryptography") / "hazmat" / "bindings"


def verify_update_verifier_bundled(app_dir: Path) -> None:
    """Stop the build when the frozen app lacks cryptography's compiled bindings."""
    bindings = app_dir / "_internal" / UPDATE_VERIFIER_BINDINGS
    if not any(bindings.glob("_rust*")):
        sys.stdout.write(
            "ERROR: the update signature checker (cryptography) is missing from "
            f"{app_dir.name}; check the PyInstaller analysis.\n"
        )
        sys.exit(1)


SELF_CHECK_TIMEOUT_S = 120


def run_updater_self_check(app_dir: Path) -> None:
    """Stop the build when the built app cannot verify update signatures.

    Runs ``SakaDesk.exe --self-check-updater`` from ``app_dir``: the frozen app
    verifies a built-in Ed25519 test vector and exits 0 on success, before it
    opens a window or does anything else. A non-zero exit, or no answer within
    ``SELF_CHECK_TIMEOUT_S`` seconds, ends the build with code 1.
    """
    try:
        done = subprocess.run(
            [str(app_dir / "SakaDesk.exe"), "--self-check-updater"],
            timeout=SELF_CHECK_TIMEOUT_S,
        )
        failed = done.returncode != 0
    except subprocess.TimeoutExpired:
        failed = True
    if failed:
        sys.stdout.write(
            "ERROR: the update signature checker failed its self-check in the "
            "built app\n"
        )
        sys.exit(1)
    sys.stdout.write("Update signature checker self-check passed\n")


# The recap's face stack (spec §10): two pinned model files, OpenCV (imported
# lazily by backend/services/memories/faces/detector.py) and the licence texts.
# Each slip would only show when a user opens a recap, so stop the build.
FACES_SELF_CHECK_TIMEOUT_S = 300
NOTICES = "THIRD_PARTY_NOTICES.md"
LICENSES = "THIRD_PARTY_LICENSES.txt"


def _model_files():
    """backend/services/memories/faces/model_files.py loaded by path (stdlib only)."""
    import importlib.util

    path = (
        PROJECT_ROOT / "backend" / "services" / "memories" / "faces" / "model_files.py"
    )
    spec = importlib.util.spec_from_file_location("model_files", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fetch_face_models():
    """Download (or verify) the face models before PyInstaller bundles them.

    ``scripts/fetch_models.py`` downloads only a missing or wrong file and
    checks both pinned SHA-256 hashes. It logs one line per failed file; a
    non-zero exit then ends the build with code 1 and one more line, no traceback.
    """
    try:
        run_command(
            [sys.executable, str(PROJECT_ROOT / "scripts" / "fetch_models.py")],
            cwd=PROJECT_ROOT,
        )
    except subprocess.CalledProcessError:
        sys.stdout.write(
            "ERROR: the face models could not be fetched; see the line above.\n"
        )
        sys.exit(1)


def generate_third_party_licenses():
    """Write THIRD_PARTY_LICENSES.txt before PyInstaller bundles it.

    ``tooling/third_party.py`` runs with the build's own interpreter, where
    everything that gets bundled is installed. It prints one line naming any
    package with no licence and exits non-zero; that ends the build with
    code 1 and one more line, no traceback.
    """
    try:
        run_command(
            [
                sys.executable,
                str(PROJECT_ROOT / "tooling" / "third_party.py"),
                "--out",
                str(PROJECT_ROOT / LICENSES),
            ],
            cwd=PROJECT_ROOT,
        )
    except subprocess.CalledProcessError:
        sys.stdout.write(
            "ERROR: the third-party licence list could not be written; "
            "see the line above.\n"
        )
        sys.exit(1)


def verify_face_models_bundled(app_dir: Path) -> None:
    """Stop the build when the frozen app lacks the pinned face models."""
    mf = _model_files()
    if mf.problem(app_dir / "_internal" / mf.BUNDLE_DIR) is not None:
        sys.stdout.write(
            f"ERROR: the face models are missing or damaged in {app_dir.name}; "
            "run scripts/fetch_models.py.\n"
        )
        sys.exit(1)


def verify_notices_bundled(app_dir: Path) -> None:
    """Stop the build unless the frozen app holds the repository's notices file."""
    bundled = app_dir / "_internal" / NOTICES
    source = PROJECT_ROOT / NOTICES
    if not bundled.is_file() or bundled.read_bytes() != source.read_bytes():
        sys.stdout.write(
            f"ERROR: {NOTICES} is missing or out of date in {app_dir.name}; "
            "check the PyInstaller spec.\n"
        )
        sys.exit(1)


def verify_licenses_bundled(app_dir: Path) -> None:
    """Stop the build unless the frozen app holds the licence list written for this build."""
    bundled = app_dir / "_internal" / LICENSES
    source = PROJECT_ROOT / LICENSES
    if (
        not source.is_file()
        or not bundled.is_file()
        or bundled.read_bytes() != source.read_bytes()
    ):
        sys.stdout.write(
            f"ERROR: {LICENSES} is missing or out of date in {app_dir.name}; "
            "build through main() and check the PyInstaller spec.\n"
        )
        sys.exit(1)


def _module_entries(table: object) -> tuple[list[str], int]:
    """Every module name of a PyInstaller table and how many entries have none.

    An entry is a ``(name, source, type)`` tuple holding no list or tuple, at
    any depth of the literal; its name is its first item whatever the other
    two hold. An entry whose name is not a string is counted, never passed
    over, so the gate can stop on it.
    """
    if isinstance(table, tuple) and len(table) == 3:
        if not any(isinstance(item, (list, tuple)) for item in table):
            return ([table[0]], 0) if isinstance(table[0], str) else ([], 1)
    names: list[str] = []
    bad = 0
    if isinstance(table, (list, tuple)):
        for item in table:
            found, unnamed = _module_entries(item)
            names += found
            bad += unnamed
    return names, bad


def _forbidden_modules(names: list[str]) -> list[str]:
    """The names that are, or lie below, one of ``FORBIDDEN_MODULES``."""
    return sorted(
        name
        for name in set(names)
        if any(name == top or name.startswith(f"{top}.") for top in FORBIDDEN_MODULES)
    )


def _pyz_findings(module_table: Path) -> list[str]:
    """The module table gate's error lines (none for a clean table): a table
    that is missing, unreadable, has an entry whose module name is not a
    string or lists no module, or the modules it names that are, or lie
    below, one of ``FORBIDDEN_MODULES``."""
    try:
        table = ast.literal_eval(module_table.read_text(encoding="utf-8"))
    except (OSError, ValueError, SyntaxError, MemoryError, RecursionError):
        return [
            f"ERROR: the module table {module_table.name} is missing or unreadable; "
            "the bundle's modules cannot be checked.\n"
        ]
    names, unnamed = _module_entries(table)
    if unnamed:
        plural = "entry" if unnamed == 1 else "entries"
        return [
            f"ERROR: the module table {module_table.name} has {unnamed} {plural} "
            "whose module name is not a string; the bundle's modules cannot be "
            "checked.\n"
        ]
    if not names:
        return [
            f"ERROR: the module table {module_table.name} lists no module; "
            "the bundle's modules cannot be checked.\n"
        ]
    found = _forbidden_modules(names)
    if found:
        return [
            "ERROR: the bundle compiles modules the app must not ship: "
            f"{', '.join(found)}; check the excludes in the PyInstaller spec.\n"
        ]
    return []


def _stop_on(findings: list[str]) -> None:
    """Write every finding, then end the build with exit code 1 if there is one."""
    if findings:
        sys.stdout.write("".join(findings))
        sys.exit(1)


def verify_pyz_is_lean(module_table: Path = PYZ_TOC) -> None:
    """Stop the build when the PYZ archive holds a module the app must not ship.

    ``module_table`` is the archive's table that PyInstaller writes beside the
    build (a Python literal, read with ``ast.literal_eval``, never run). A
    module named in ``FORBIDDEN_MODULES``, or below one, ends the build with
    exit code 1, and so does a table that is missing, unreadable or lists no
    module: an unchecked table is not a pass.
    """
    _stop_on(_pyz_findings(module_table))


# What stops working when the bundle lacks the folder, said in its missing-folder line.
MISSING_BREAKS = {
    "cv2": "without OpenCV the app cannot detect faces in photos.",
    "numpy": (
        "without numpy OpenCV cannot load and the face data cannot be read or "
        "written, so faces are neither detected nor matched."
    ),
}


def _bundle_findings(app_dir: Path) -> list[str]:
    """The folder gate's error lines (none for a lean bundle), in the order
    ``verify_bundle_is_lean`` describes them."""
    internal = app_dir / "_internal"
    findings: list[str] = []
    for name, breaks in MISSING_BREAKS.items():
        if not (internal / name).is_dir():
            findings.append(
                f"ERROR: the bundle has no _internal/{name} folder; {breaks}\n"
            )
    found: list[str] = []
    if any((internal / "cv2" / "data").glob("*.xml")):
        found.append("cv2/data/*.xml")
    numpy_dir = internal / "numpy"
    found += sorted(
        folder.relative_to(internal).as_posix()
        for folder in numpy_dir.rglob("tests")
        if folder.is_dir()
    )
    if (numpy_dir / "f2py").is_dir():
        found.append("numpy/f2py")
    if (numpy_dir / "_pyinstaller").is_dir():
        found.append("numpy/_pyinstaller")
    if found:
        findings.append(
            "ERROR: the bundle holds unused parts of numpy or OpenCV: "
            f"{', '.join(found)}; check the filters in the PyInstaller spec.\n"
        )
    if (internal / "mypy").is_dir():
        findings.append(
            "ERROR: the bundle holds the mypy type checker's folder (_internal/mypy); "
            "check the excludes in the PyInstaller spec.\n"
        )
    return findings


def verify_bundle_is_lean(app_dir: Path, module_table: Path = PYZ_TOC) -> None:
    """Stop the build when the frozen app holds parts of numpy or OpenCV it never loads.

    OpenCV's cascade files (``cv2/data/*.xml``), numpy's test-suite folders (a
    ``tests`` folder anywhere under ``numpy``), the ``numpy/f2py`` folder and
    the ``numpy/_pyinstaller`` folder (numpy's packaging hook): the PyInstaller
    spec filters them out. A PyInstaller, hook or wheel change that brings one
    back is named here, with exit code 1. These are folders and files on disk
    under ``_internal``; the modules compiled into the PYZ archive are checked
    from its table, as ``verify_pyz_is_lean`` does. The app needs both
    ``_internal/numpy`` and ``_internal/cv2``: a bundle without either is a
    failure too, never a lean bundle with nothing to check. The
    ``_internal/mypy`` folder (the type checker's data) must not be there.
    Every finding of the module table and of the folders is written, one line
    each, before the build stops, so one build names them all.
    """
    _stop_on(_pyz_findings(module_table) + _bundle_findings(app_dir))


def run_faces_self_check(app_dir: Path) -> None:
    """Stop the build unless ``SakaDesk.exe --self-check-faces`` exits 0 in time.

    The frozen app loads the bundled models, detects on a generated photo and
    writes and reads back a generated MP4 in a temporary folder, before it
    opens a window or does anything else. A non-zero exit, or no answer within
    ``FACES_SELF_CHECK_TIMEOUT_S`` seconds, ends the build with code 1.
    """
    try:
        done = subprocess.run(
            [str(app_dir / "SakaDesk.exe"), "--self-check-faces"],
            timeout=FACES_SELF_CHECK_TIMEOUT_S,
        )
        failed = done.returncode != 0
    except subprocess.TimeoutExpired:
        failed = True
    if failed:
        sys.stdout.write(
            "ERROR: face detection failed its self-check in the built app\n"
        )
        sys.exit(1)
    print("Face detection self-check passed")


def build_exe():
    """Build the executable with PyInstaller."""
    print("--- Building Executable with PyInstaller ---")

    # We assume 'frontend/dist' exists or let the user handle it; when it does,
    # it must hold only the UI build, because PyInstaller bundles all of it.
    frontend_dist = PROJECT_ROOT / "frontend" / "dist"
    if not frontend_dist.exists():
        print("WARNING: frontend/dist not found. The GUI will be empty.")
    else:
        verify_frontend_dist(frontend_dist)
        verify_no_dev_gallery(frontend_dist)

    spec_file = PROJECT_ROOT / "tooling" / "build_windows.spec"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        str(spec_file),
    ]

    run_command(cmd, cwd=PROJECT_ROOT)
    verify_update_verifier_bundled(DIST_DIR / "SakaDesk")
    run_updater_self_check(DIST_DIR / "SakaDesk")
    verify_face_models_bundled(DIST_DIR / "SakaDesk")
    verify_notices_bundled(DIST_DIR / "SakaDesk")
    verify_licenses_bundled(DIST_DIR / "SakaDesk")
    verify_bundle_is_lean(DIST_DIR / "SakaDesk")
    run_faces_self_check(DIST_DIR / "SakaDesk")


def _validate_version(version: str) -> None:
    """Validate version string to prevent command injection via ISCC args."""
    if not re.fullmatch(r"\d+\.\d+\.\d+([.a-zA-Z0-9-]*)", version):
        print(f"ERROR: Invalid version string: {version!r}")
        sys.exit(1)


def build_installer():
    print("--- Building Installer with Inno Setup ---")
    iscc = find_iscc()
    if not iscc:
        print("ERROR: Inno Setup (ISCC.exe) not found.")
        print("Please install Inno Setup 6: https://jrsoftware.org/isdl.php")
        sys.exit(1)

    version = get_version()
    _validate_version(version)
    print(f"Building installer for version: {version}")
    cmd = [iscc, f"/DAppVersion={version}", str(ISS_SCRIPT)]
    run_command(cmd, cwd=PROJECT_ROOT)


def main():
    fetch_face_models()
    generate_third_party_licenses()
    build_exe()
    build_installer()
    version = get_version()
    print("--- SUCCESS ---")
    print(f"Installer created at: {DIST_DIR / f'SakaDesk-{version}-Setup.exe'}")


if __name__ == "__main__":
    main()
