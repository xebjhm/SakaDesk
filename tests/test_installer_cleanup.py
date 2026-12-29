"""The uninstaller's clean-up and the licence the installer ships (text checks of setup.iss)."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pysaka

_ROOT = Path(__file__).resolve().parents[1]
_ISS = _ROOT / "tooling" / "windows" / "setup.iss"
_LANGUAGES = ("english", "japanese", "chinesesimplified", "chinesetraditional")
_OLD_FOLDERS = {"credentials"}
"""Folders only earlier versions made (platform.get_credentials_dir, up to 0.4.2)."""


def _source() -> str:
    return _ISS.read_text(encoding="utf-8-sig")


def _cleanup_prompts() -> dict[str, str]:
    return dict(re.findall(r"(?m)^(\w+)\.UninstallCleanupPrompt=(.+)$", _source()))


def _routine(header: str) -> str:
    """A [Code] routine, from its header to the ``end;`` in the first column."""
    source = _source()
    start = source.index(header)
    return source[start : source.index("\nend;", start)]


def _listed_folders() -> set[str]:
    """The names in setup.iss's ``AppDataFolders``."""
    match = re.search(r"(?m)^  AppDataFolders = '((?:\w+\|)+)';$", _source())
    assert match is not None
    return set(match[1].rstrip("|").split("|"))


def _app_modules() -> dict[Path, ast.Module]:
    files = [_ROOT / "desktop.py", *(_ROOT / "backend").rglob("*.py")]
    return {
        path: ast.parse(path.read_text(encoding="utf-8"))
        for path in files
        if "tests" not in path.relative_to(_ROOT).parts
    }


def _is_data_dir_call(node: ast.expr | None) -> bool:
    if not isinstance(node, ast.Call):
        return False
    name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
    return name == "get_app_data_dir"


def _names_in_the_data_folder() -> set[str]:
    """What the app's code joins to ``get_app_data_dir()``: ``call / "name"``.

    Also through a local variable that holds the call's result, and with a
    module-level string constant as the name (``NAME`` or ``module.NAME``; when
    modules give one name different values, all of them count). Files and folders
    are both returned, and a name without a dot is taken for a folder.

    Only these two forms are read: ``get_app_data_dir() / name`` and ``var / name``
    after a plain ``var = get_app_data_dir()``. In them, a name this cannot read
    fails the test. Any other form is passed over: ``joinpath``, ``os.path.join``,
    ``get_settings_path().parent / name``, an annotated assignment, or the folder
    given to a function as an argument.
    """
    modules = _app_modules()
    constants: dict[str, set[str]] = {}
    for tree in modules.values():
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant):
                if isinstance(node.value.value, str):
                    for target in node.targets:
                        if isinstance(target, ast.Name):
                            constants.setdefault(target.id, set()).add(node.value.value)
    names: set[str] = set()
    for path, tree in modules.items():
        holders = {
            target.id
            for node in ast.walk(tree)
            if isinstance(node, ast.Assign) and _is_data_dir_call(node.value)
            for target in node.targets
            if isinstance(target, ast.Name)
        }
        for node in ast.walk(tree):
            if not (isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div)):
                continue
            left, right = node.left, node.right
            constant = getattr(right, "id", None) or getattr(right, "attr", None)
            held = isinstance(left, ast.Name) and left.id in holders
            if not (held or _is_data_dir_call(left)):
                continue
            if isinstance(right, ast.Constant) and isinstance(right.value, str):
                names.add(right.value)
            elif constant in constants:
                names |= constants[constant]
            else:
                raise AssertionError(
                    f"cannot read the name joined to the data folder: "
                    f"{path.name}:{node.lineno}"
                )
    return names


def test_the_cleanup_prompt_lists_what_it_deletes_in_every_language() -> None:
    """Settings, sign-ins, notes, Memories choices, reading state, index and logs."""
    prompts = _cleanup_prompts()
    assert set(prompts) == set(_LANGUAGES)
    items = {language: text.count("%n- ") for language, text in prompts.items()}
    assert items == dict.fromkeys(_LANGUAGES, 6)


def test_the_cleanup_keeps_the_data_unless_the_user_chooses_yes() -> None:
    cleanup = _routine("procedure CurUninstallStepChanged(")
    assert "(not UninstallSilent) and" in cleanup
    assert "MB_YESNO or MB_DEFBUTTON2) = IDYES" in cleanup


def test_the_cleanup_deletes_every_folder_the_app_makes_and_no_other() -> None:
    """A new folder joined to ``get_app_data_dir()`` must be in ``AppDataFolders``."""
    names = _names_in_the_data_folder()
    assert "settings.json" in names  # the scan really reads the code
    folders = {name for name in names if "." not in name}
    assert _listed_folders() == folders | _OLD_FOLDERS


def test_the_cleanup_never_deletes_a_whole_root_folder() -> None:
    """An archive in an app folder survives whatever settings.json says about it."""
    code = _source().split("[Code]", 1)[1]
    assert re.findall(r"\bDelTree\((.+?)\)", code) == [
        "Path, True, True, True",  # one named sub-folder (DeleteAppFolder)
        "DataDir + '\\*', False, True, False",  # loose files, no sub-folder
    ]
    folder = _routine("function DeleteAppFolder(")
    assert "Path := Root + '\\' + Name;" in folder
    guard = folder.index("if Pos(PathKey(Path) + '\\', ArchiveKey + '\\') = 1 then")
    assert guard < folder.index("DelTree(")
    assert re.findall(r"\bDeleteAppFolder\((.+)\)(?: then|;)", code) == [
        "DataDir, Copy(Rest, 1, P - 1), ArchiveKey",
        "Root, 'auth_data', ArchiveKey",
    ]
    cleanup = _routine("procedure CurUninstallStepChanged(")
    # The saved folder is read before the file that names it is deleted.
    assert cleanup.index("ReadOutputDir(") < cleanup.index("DeleteAppData(")


def test_the_cleanup_leaves_the_settings_of_saka_cli() -> None:
    """Under pysaka and pyzaka only the browser session goes, not config_*.json."""
    cleanup = _routine("procedure CurUninstallStepChanged(")
    assert re.findall(r"DeleteSignInSession\('(\w+)', ArchiveKey\)", cleanup) == [
        "pysaka",
        "pyzaka",
    ]
    session = _routine("procedure DeleteSignInSession(")
    assert "DeleteAppFolder(Root, 'auth_data', ArchiveKey);" in session
    assert "DeleteFile(" not in session
    # The SDK's file, not the function: conftest.py replaces pysaka.get_auth_dir.
    sdk = Path(pysaka.__file__).with_name("credentials.py").read_text(encoding="utf-8")
    get_auth_dir = next(
        node
        for node in ast.parse(sdk).body
        if isinstance(node, ast.FunctionDef) and node.name == "get_auth_dir"
    )
    assert 'get_user_data_dir() / "auth_data"' in (
        ast.get_source_segment(sdk, get_auth_dir) or ""
    )


def test_the_cleanup_does_not_log_a_success_it_did_not_check() -> None:
    cleanup = _routine("procedure CurUninstallStepChanged(")
    assert "Removed all credentials" not in cleanup
    assert cleanup.rindex("DeleteCredential(") < cleanup.index("LogCredentialsLeft;")
    # No path in the log: it holds the Windows user name.
    assert re.search(r"Log\([^;\n]*(DataDir|OutputDir)", cleanup) is None


def test_the_failure_message_names_what_is_left_never_the_whole_folder() -> None:
    """The message suggests removing it by hand, and an old archive may be in there."""
    cleanup = _routine("procedure CurUninstallStepChanged(")
    shown = r"CustomMessage\('UninstallCleanupFailed'\)(.*?), mbError"
    assert re.findall(shown, cleanup) == [" + Left"]
    assert re.findall(r"\bLeft := (.+);", cleanup) == [
        "AppDataLeft(DataDir, ArchiveKey)"
    ]
    left = _routine("function AppDataLeft(")
    assert "Path := DataDir + '\\' + FindRec.Name;" in left
    assert re.findall(r"Result := (.+);", left) == ["''", "Result + #13#10 + Path"]
    assert "'|' + AppDataFolders) > 0) and" in left
    assert "(Pos(PathKey(Path) + '\\', ArchiveKey + '\\') <> 1)" in left


def test_a_credential_list_that_failed_is_not_logged_as_an_empty_one() -> None:
    check = _routine("procedure LogCredentialsLeft;")
    listed = check.index("'/list', '', SW_HIDE")
    assert (
        listed < check.index("Checked := ResultCode = 0;") < check.index("findstr.exe")
    )
    assert check.index("if not Checked then") < check.index(
        "No stored sign-in was found"
    )


def test_the_installer_ships_the_licence_of_the_app() -> None:
    assert re.search(
        r'(?m)^Source: "\.\.\\\.\.\\LICENSE"; DestDir: "\{app\}";', _source()
    )
    assert "GNU GENERAL PUBLIC LICENSE" in (_ROOT / "LICENSE").read_text(
        encoding="utf-8"
    )
