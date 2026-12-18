"""tooling/third_party.py: which packages ship, and what the licence file holds."""

import importlib.metadata as md
import importlib.util
import json
import tomllib
from email.message import Message
from pathlib import Path, PurePosixPath
from types import ModuleType, SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parent.parent

LOCK = """
version = 1

[[package]]
name = "sakadesk"
version = "0.0.0"
source = { virtual = "." }
dependencies = [
    { name = "alpha" },
    { name = "beta", extra = ["fast"] },
]

[[package]]
name = "alpha"
version = "1.0"
dependencies = [{ name = "gamma_lib" }]

[[package]]
name = "beta"
version = "2.0"

[package.optional-dependencies]
fast = [{ name = "delta" }]
slow = [{ name = "unused" }]

[[package]]
name = "gamma-lib"
version = "3.0"

[[package]]
name = "delta"
version = "4.0"

[[package]]
name = "unused"
version = "9.0"

[[package]]
name = "pywebview"
version = "5.0"
dependencies = [{ name = "epsilon" }]

[[package]]
name = "epsilon"
version = "6.0"

[[package]]
name = "pyinstaller"
version = "6.0"
dependencies = [{ name = "altgraph" }]

[[package]]
name = "altgraph"
version = "0.1"

[[package]]
name = "pytest"
version = "8.0"
"""


def _third_party() -> ModuleType:
    """tooling/third_party.py (not a package) loaded by path."""
    path = ROOT / "tooling" / "third_party.py"
    spec = importlib.util.spec_from_file_location("third_party", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _dist(site: Path, name: str, version: str, files: dict[str, str], **meta: str):
    """A stand-in installed distribution whose files live under ``site``."""
    message = Message()
    message["Name"] = name
    for key, value in meta.items():
        message[key.replace("_", "-")] = value
    for rel, text in files.items():
        target = site / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    return SimpleNamespace(
        metadata=message,
        version=version,
        files=[PurePosixPath(rel) for rel in files],
        locate_file=lambda rel: site / rel,
    )


def test_shipped_follows_dependencies_and_asked_extras_only():
    names = _third_party().shipped_distributions(LOCK)
    assert names == {
        "alpha",
        "beta",
        "gamma-lib",
        "delta",
        "pywebview",
        "epsilon",
        "pyinstaller",
    }


def test_python_entries_read_the_licence_files_of_installed_shipped_packages(
    tmp_path,
):
    tp = _third_party()
    dists = [
        _dist(
            tmp_path,
            "Gamma.Lib",
            "3.0",
            {
                "gamma_lib-3.0.dist-info/licenses/LICENSE": "gamma licence 許諾\n",
                "gamma_lib-3.0.dist-info/licenses/vendored/COPYING": "vendored\n",
                "gamma_lib-3.0.dist-info/METADATA": "not a licence",
                "gamma_lib/__init__.py": "",
            },
            License_Expression="MIT",
        ),
        _dist(
            tmp_path,
            "alpha",
            "1.0",
            {"alpha-1.0.dist-info/LICENSE.txt": "alpha licence\n"},
            Classifier="License :: OSI Approved :: BSD License",
        ),
        _dist(tmp_path, "pytest", "8.0", {"pytest-8.0.dist-info/LICENSE": "no"}),
    ]
    entries = tp.python_entries(LOCK, dists)
    assert [(e.name, e.version, e.declared) for e in entries] == [
        ("alpha", "1.0", "BSD License"),
        ("gamma-lib", "3.0", "MIT"),
    ]
    assert entries[0].texts == (("LICENSE.txt", "alpha licence\n"),)
    assert [name for name, _ in entries[1].texts] == [
        "licenses/LICENSE",
        "licenses/vendored/COPYING",
    ]
    assert entries[1].texts[0][1] == "gamma licence 許諾\n"


def test_npm_entries_skip_dev_packages_and_keep_the_declared_licence(tmp_path):
    tp = _third_party()
    lock = {
        "packages": {
            "": {"name": "frontend"},
            "node_modules/ui-kit": {"version": "1.2.3", "license": "MIT"},
            "node_modules/@scope/font": {"version": "5.0.0", "license": "OFL-1.1"},
            "node_modules/bare": {"version": "0.1.0", "license": "ISC"},
            "node_modules/builder": {"version": "9.9.9", "dev": True},
        }
    }
    for rel, text in {
        "node_modules/ui-kit/LICENSE": "ui licence\n",
        "node_modules/ui-kit/index.js": "x",
        "node_modules/@scope/font/OFL.txt": "open font licence\n",
        "node_modules/builder/LICENSE": "dev only\n",
    }.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    (tmp_path / "node_modules" / "bare").mkdir()
    entries = tp.npm_entries(lock, tmp_path)
    assert [(e.name, e.version, e.declared, e.texts) for e in entries] == [
        ("@scope/font", "5.0.0", "OFL-1.1", (("OFL.txt", "open font licence\n"),)),
        ("bare", "0.1.0", "ISC", ()),
        ("ui-kit", "1.2.3", "MIT", (("LICENSE", "ui licence\n"),)),
    ]


def test_a_package_with_no_file_and_no_declared_licence_is_named():
    tp = _third_party()
    entries = [
        tp.Entry("has-file", "1", "", (("LICENSE", "x"),)),
        tp.Entry("declares", "1", "MIT", ()),
        tp.Entry("nothing", "1", "", ()),
    ]
    assert tp.undeclared(entries) == ["nothing"]


def test_render_names_each_package_once_with_its_texts():
    tp = _third_party()
    text = tp.render(
        [tp.Entry("alpha", "1.0", "MIT", (("LICENSE", "alpha licence\n"),))],
        [tp.Entry("ui-kit", "1.2.3", "MIT", ())],
    )
    assert "Python packages (1)" in text and "Interface packages (1)" in text
    assert text.count("alpha 1.0\nLicence: MIT") == 1
    assert "--- LICENSE ---\n\nalpha licence\n" in text
    assert "ui-kit 1.2.3\nLicence: MIT" in text
    assert text.endswith("\n") and "\r" not in text


def test_main_stops_with_one_line_when_a_package_has_no_licence(
    tmp_path, monkeypatch, capsys
):
    tp = _third_party()
    monkeypatch.setattr(
        tp, "build", lambda: tp.Build("text", ["nothing", "another"], [])
    )
    out = tmp_path / "out.txt"
    assert tp.main(["--out", str(out)]) == 1
    assert capsys.readouterr().out == (
        "ERROR: no licence file and no declared licence for: another, nothing\n"
    )
    assert not out.exists()


def test_main_writes_lf_utf8_and_reports_the_size_on_disk(
    tmp_path, monkeypatch, capsys
):
    """The same bytes on every platform (no CRLF), and the size printed is the file's.

    Text mode writes CRLF only on Windows, so ``Path.open`` is wrapped to act as
    it does there: a file opened for writing without ``newline`` gets ``\\r\\n``.
    """
    tp = _third_party()
    text = "許諾 text\nsecond line\n"  # 24 bytes as UTF-8 with LF
    monkeypatch.setattr(tp, "build", lambda: tp.Build(text, [], ["eta", "theta"]))
    real_open = Path.open
    newlines: list[str | None] = []

    def windows_open(self, mode="r", *args, **kwargs):
        if "w" in mode:
            newlines.append(kwargs.get("newline"))
            if kwargs.get("newline") is None:
                kwargs["newline"] = "\r\n"
        return real_open(self, mode, *args, **kwargs)

    monkeypatch.setattr(Path, "open", windows_open)
    out = tmp_path / "out.txt"
    assert tp.main(["--out", str(out)]) == 0
    assert newlines == ["\n"]
    assert out.read_bytes() == text.encode("utf-8")
    assert out.stat().st_size == 24
    assert capsys.readouterr().out == (
        "wrote out.txt (24 bytes)\n"
        "2 locked Python packages are not installed here and were left out\n"
    )


def test_main_prints_the_size_the_file_has_on_disk(tmp_path, monkeypatch, capsys):
    """The number printed is read back from the file, not counted from the text."""
    tp = _third_party()
    monkeypatch.setattr(tp, "build", lambda: tp.Build("x\n", [], []))
    out = tmp_path / "out.txt"
    real_stat = Path.stat

    def stat(self, *args, **kwargs):
        if self == out:
            return SimpleNamespace(st_size=4096)
        return real_stat(self, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", stat)
    assert tp.main(["--out", str(out)]) == 0
    assert capsys.readouterr().out == "wrote out.txt (4096 bytes)\n"


def test_main_says_a_single_left_out_package_in_the_singular_and_none_at_all(
    tmp_path, monkeypatch, capsys
):
    tp = _third_party()
    out = tmp_path / "out.txt"
    monkeypatch.setattr(tp, "build", lambda: tp.Build("x\n", [], ["eta"]))
    assert tp.main(["--out", str(out)]) == 0
    assert capsys.readouterr().out == (
        "wrote out.txt (2 bytes)\n"
        "1 locked Python package is not installed here and was left out\n"
    )
    monkeypatch.setattr(tp, "build", lambda: tp.Build("x\n", [], []))
    assert tp.main(["--out", str(out)]) == 0
    assert capsys.readouterr().out == "wrote out.txt (2 bytes)\n"


def _tree(root: Path, node_modules: bool) -> None:
    """A project root with the fake lockfiles, and ``frontend/node_modules`` or not."""
    (root / "uv.lock").write_text(LOCK, encoding="utf-8")
    frontend = root / "frontend"
    frontend.mkdir()
    lock = {
        "packages": {"": {}, "node_modules/ui-kit": {"version": "1", "license": "MIT"}}
    }
    (frontend / "package-lock.json").write_text(json.dumps(lock), encoding="utf-8")
    if node_modules:
        (frontend / "node_modules" / "ui-kit").mkdir(parents=True)


def test_build_stops_when_the_interface_packages_are_not_installed(
    tmp_path, monkeypatch, capsys
):
    """Without node_modules every npm entry would ship with no licence text."""
    tp = _third_party()
    _tree(tmp_path, node_modules=False)
    with pytest.raises(tp.MissingNodeModules):
        tp.build(tmp_path)
    monkeypatch.setattr(tp, "ROOT", tmp_path)
    out = tmp_path / "out.txt"
    assert tp.main(["--out", str(out)]) == 1
    assert capsys.readouterr().out == (
        "ERROR: frontend/node_modules is missing: run npm ci in frontend first "
        "(without it the list has no licence texts of the interface packages)\n"
    )
    assert not out.exists()


def test_build_names_the_locked_packages_that_are_not_installed(tmp_path):
    tp = _third_party()
    _tree(tmp_path, node_modules=True)
    alpha = _dist(
        tmp_path / "site", "alpha", "1.0", {"alpha-1.0.dist-info/LICENSE": "a\n"}
    )
    result = tp.build(tmp_path, [alpha])
    assert result.skipped == [
        "beta",
        "delta",
        "epsilon",
        "gamma-lib",
        "pyinstaller",
        "pywebview",
    ]
    assert "alpha 1.0" in result.text and "ui-kit 1" in result.text


def test_every_installed_shipped_python_package_has_a_licence():
    """The real lockfile against this environment: nothing ships unnamed."""
    tp = _third_party()
    lock_text = (ROOT / "uv.lock").read_text(encoding="utf-8")
    entries = tp.python_entries(lock_text, md.distributions())
    assert {"fastapi", "numpy", "opencv-python-headless"} <= {e.name for e in entries}
    assert tp.undeclared(entries) == []


def test_every_interface_package_has_a_licence():
    """The real package-lock.json; the licence files need ``npm ci`` first."""
    tp = _third_party()
    frontend = ROOT / "frontend"
    if not (frontend / "node_modules").is_dir():
        pytest.skip("frontend/node_modules is not installed")
    lock = json.loads((frontend / "package-lock.json").read_text(encoding="utf-8"))
    entries = tp.npm_entries(lock, frontend)
    assert {"react", "i18next"} <= {e.name for e in entries}
    assert tp.undeclared(entries) == []


def test_the_notices_name_the_locked_versions_of_opencv_and_numpy():
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    version = {p["name"]: p["version"] for p in lock["package"]}
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert f"`opencv-python-headless` {version['opencv-python-headless']}" in notices
    assert f"`numpy` {version['numpy']}" in notices
