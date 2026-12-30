
# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all
from pathlib import Path, PurePosixPath
import os

block_cipher = None

project_root = Path(SPECPATH).parent.resolve()

datas = [
    (str(project_root / 'frontend' / 'dist'), 'frontend/dist'),
    (str(project_root / 'pyproject.toml'), '.'),
    # Tray icon, loaded by tray.py from sys._MEIPASS/assets when frozen.
    (str(project_root / 'tooling' / 'windows' / 'SakaDesk.ico'), 'assets'),
    # The values a usage note may hold (backend/services/usage_notes/schema.py).
    (str(project_root / 'data' / 'usage' / 'schema.json'), 'data/usage'),
]

import importlib.util as _ilu

_mf_spec = _ilu.spec_from_file_location(
    'model_files', project_root / 'backend' / 'services' / 'memories' / 'faces' / 'model_files.py'
)
model_files = _ilu.module_from_spec(_mf_spec)
_mf_spec.loader.exec_module(model_files)
# Face models (fetched by scripts/fetch_models.py; build_windows.py fetches
# first). By name, never by pattern: an interrupted download leaves a .part
# file in models/. build_windows.py checks both hashes in the bundle.
for _name in (model_files.YUNET_FILE, model_files.SFACE_FILE):
    datas.append((str(project_root / 'models' / _name), model_files.BUNDLE_DIR))
# Licence texts of the bundled third-party components (the installer also puts
# a copy next to the exe; build_windows.py checks this one).
datas.append((str(project_root / 'THIRD_PARTY_NOTICES.md'), '.'))
# Every bundled package's licence text, written by tooling/third_party.py just before this
# spec runs (tooling/windows/build_windows.py main()); not tracked in git.
datas.append((str(project_root / 'THIRD_PARTY_LICENSES.txt'), '.'))

binaries = []
hiddenimports = [
    'uvicorn.logging',
    'uvicorn.loops',
    'uvicorn.loops.auto',
    'uvicorn.protocols',
    'uvicorn.protocols.http',
    'uvicorn.protocols.http.auto',
    'uvicorn.protocols.websockets',
    'uvicorn.protocols.websockets.auto',
    'uvicorn.lifespan',
    'uvicorn.lifespan.on',
    'keyring.backends.Windows',
    'win32ctypes.core',
    # pywin32 (Start Menu shortcut + AUMID in app_identity.py): imported lazily
    # inside functions, so PyInstaller cannot trace them.
    'win32com',
    'win32com.shell',
    'win32com.propsys',
    'pythoncom',
    'pywintypes',
]

# Auto-collect packages
# IMPORTANT: Any new dependency MUST be added here, especially if it is
# lazy-imported (imported inside a function rather than at module top level).
# PyInstaller only traces top-level imports automatically. Lazy imports are
# invisible to static analysis and will cause "module not found" errors at
# runtime in the built exe. Packages with bundled data files (like pykakasi's
# .db dictionaries) also need collect_all() to include those data files.
packages_to_collect = [
    'fastapi',
    'starlette',
    'uvicorn',
    'pydantic',
    'pydantic_core',
    'pysaka',
    'playwright',
    'aiofiles',
    'keyring',
    'backend',
    'structlog',
    'pykakasi',
    'jaconv',
    'windows_toasts',
    'winrt',
    # System tray (tray.py imports both lazily); PIL loads the tray icon.
    'pystray',
    'PIL',
    # Face detection for the recap: faces/detector.py imports cv2 lazily
    # (inside OpenCVEngine.load), so static analysis would miss it.
    'cv2',
    'numpy',
]

def _not_backend_tests(name):
    return not (name == 'backend.tests' or name.startswith('backend.tests.'))


for pkg in packages_to_collect:
    if pkg == 'backend':
        # The shipped app needs no tests (backend.fixtures stays: test mode
        # imports it at run time). Security audit 2026-11-13.
        tmp_ret = collect_all(
            pkg, filter_submodules=_not_backend_tests, exclude_datas=['tests/**']
        )
    else:
        tmp_ret = collect_all(pkg)
    datas += tmp_ret[0]
    binaries += tmp_ret[1]
    hiddenimports += tmp_ret[2]

# numpy's folders the app never loads, as path parts below `numpy`.
_UNUSED_NUMPY_DIRS = (('f2py',), ('_pyinstaller',))


# Parts of numpy and OpenCV the app never loads: OpenCV's cascade files (detection uses the
# bundled YuNet model), numpy's own test suites, f2py (numpy reaches it only on attribute
# access) and numpy._pyinstaller (numpy's packaging hook, which imports PyInstaller).
# `numpy.testing` and `numpy._core._multiarray_tests` are not tests and stay.
# Analysis' excludes also hold PyInstaller itself: the packager never belongs in the app,
# whichever library's hook asks for it.
def _dest_parts(dest):
    return PurePosixPath(str(dest).replace('\\', '/')).parts


def _is_unused_data(dest):
    """`dest`: a bundle folder or file path, with either kind of slash."""
    parts = _dest_parts(dest)
    if parts[:2] == ('cv2', 'data'):
        return True
    return parts[:1] == ('numpy',) and ('tests' in parts[1:] or parts[1:2] in _UNUSED_NUMPY_DIRS)


def _is_unused_module(name):
    parts = tuple(name.split('.'))
    return parts[:1] == ('numpy',) and ('tests' in parts[1:] or parts[1:2] in _UNUSED_NUMPY_DIRS)


unused_modules = sorted(
    {'numpy.f2py', 'numpy._pyinstaller', *(m for m in hiddenimports if _is_unused_module(m))}
)
datas = [d for d in datas if not _is_unused_data(d[1])]
binaries = [b for b in binaries if not _is_unused_data(b[1])]
hiddenimports = [m for m in hiddenimports if not _is_unused_module(m)]

# No duplicates, in a fixed order: the hidden imports reach Analysis sorted, so every build
# analyses them in the same order.
hiddenimports = sorted(set(hiddenimports))

# Developer tools the app never runs, kept out of the bundle whatever names them (each is
# safe to leave out because nothing the running app imports reaches it):
# - `numpy.typing.mypy_plugin`, `pydantic.mypy`, `pydantic.v1.mypy`: plugins of the mypy type
#   checker, loaded by mypy alone; they were the only modules that pulled `mypy` in;
# - `mypy`: the type checker itself (and, through its hook, the `_internal/mypy` data folder);
# - `keyring.testing`: keyring's test backends, never chosen at run time; with a lazy import
#   inside anyio's pytest plugin (loaded by pytest alone) it was all that pulled pytest in;
# - `pytest`, `_pytest`: the test runner.
# `mypy_extensions` stays (a small run-time package other modules import), and so does
# `setuptools` (PyInstaller's own run-time hook and several libraries name it).
DEV_TOOL_MODULES = [
    'mypy', 'pytest', '_pytest', 'numpy.typing.mypy_plugin', 'pydantic.mypy', 'pydantic.v1.mypy',
    'keyring.testing',
]

a = Analysis(
    [str(project_root / 'desktop.py')],
    pathex=[str(project_root)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['backend.tests', 'PyInstaller'] + DEV_TOOL_MODULES + unused_modules,
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)
# A hook can add the same files again during the analysis: filter what it found too
# (entries are (name in the bundle, source, type)).
a.datas = [e for e in a.datas if not _is_unused_data(e[0])]
a.binaries = [e for e in a.binaries if not _is_unused_data(e[0])]
pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='SakaDesk',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(project_root / 'tooling' / 'windows' / 'SakaDesk.ico'),
)
coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='SakaDesk',
)
