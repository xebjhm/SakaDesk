"""tooling/ci/check_personal_info.py: the commit hook that keeps identities out."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

ROOT = Path(__file__).resolve().parent.parent
RECORD = "{commit}\x00{author}\x00{committer}\x00{message}\x01"
NOREPLY = "1+someone@users.noreply.github.com"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "check_personal_info", ROOT / "tooling" / "ci" / "check_personal_info.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tool = _load()


def test_machine_names_are_kept_unless_generic_or_short() -> None:
    assert tool.private_words(["Hanako", "hanako"], []) == ["hanako"]
    assert tool.private_words(["root", "runner", "User", "abc"], []) == []


def test_listed_words_are_always_kept() -> None:
    assert tool.private_words([], ["Yo", "花子", "a@b.example"]) == [
        "a@b.example",
        "yo",
        "花子",
    ]


def test_listed_words_file_skips_blanks_and_comments(tmp_path: Path) -> None:
    (tmp_path / "info").mkdir()
    (tmp_path / "info" / "private-words").write_text(
        "# mine\n\n  Hanako  \n花子\n", encoding="utf-8"
    )
    assert tool.listed_words(tmp_path) == ["Hanako", "花子"]
    assert tool.listed_words(tmp_path / "missing") == []


def test_no_words_means_no_pattern() -> None:
    assert tool.matcher([]) is None


def test_a_word_is_found_in_paths_whatever_its_case() -> None:
    pattern = tool.matcher(["hanako"])
    text = "ok\n/home/Hanako/repo\nC:\\Users\\HANAKO\\AppData\nfine\n"
    assert tool.lines_with_hits(text, pattern) == [2, 3]


def test_a_word_inside_a_longer_word_is_left_alone() -> None:
    pattern = tool.matcher(["hanako"])
    assert tool.lines_with_hits("hanakoyama\nxhanako1\n", pattern) == []
    assert tool.lines_with_hits("hanako_dir\n(hanako)\n", pattern) == [1, 2]


def test_non_ascii_words_are_found() -> None:
    assert tool.lines_with_hits("作者：花子 さん\n", tool.matcher(["花子"])) == [1]


def test_files_report_the_place_and_never_the_word(tmp_path: Path) -> None:
    clean = tmp_path / "clean.md"
    clean.write_text("nothing here ✨\n", encoding="utf-8")
    dirty = tmp_path / "dirty.md"
    dirty.write_text("line\npath /home/hanako/x\n", encoding="utf-8")
    problems = tool.check_files(
        [str(clean), str(dirty), str(tmp_path / "gone.md")], tool.matcher(["hanako"])
    )
    assert problems == [f"{dirty}:2: holds a private word"]
    assert "hanako" not in "".join(problems).replace(str(tmp_path), "")


def test_a_private_word_in_a_file_name_is_reported(tmp_path: Path) -> None:
    named = tmp_path / "notes-hanako.md"
    named.write_text("clean\n", encoding="utf-8")
    assert tool.check_files([str(named)], tool.matcher(["hanako"])) == [
        f"{named}: the path holds a private word"
    ]


def test_binary_and_oversized_files_do_not_stop_the_check(tmp_path: Path) -> None:
    binary = tmp_path / "image.bin"
    binary.write_bytes(b"\xff\xfe\x00hanako\x00\xff")
    huge = tmp_path / "huge.txt"
    huge.write_bytes(b"hanako\n" + b"x" * tool.MAX_FILE_BYTES)
    pattern = tool.matcher(["hanako"])
    assert tool.check_files([str(binary)], pattern) == [
        f"{binary}:1: holds a private word"
    ]
    assert tool.check_files([str(huge)], pattern) == []


def test_commits_need_noreply_addresses() -> None:
    log = RECORD.format(
        commit="a" * 40,
        author=NOREPLY,
        committer="noreply@github.com",
        message="feat: x\n",
    )
    log += RECORD.format(
        commit="b" * 40, author="me@mail.example", committer=NOREPLY, message="fix: y\n"
    )
    assert tool.check_commits(log, None) == [
        "commit bbbbbbbbb: the author address is not a GitHub noreply address"
    ]


def test_commit_messages_are_searched() -> None:
    log = RECORD.format(
        commit="c" * 40,
        author=NOREPLY,
        committer=NOREPLY,
        message="fix: path\n\n/home/hanako/x\n",
    )
    assert tool.check_commits(log, tool.matcher(["hanako"])) == [
        "commit ccccccccc: the message holds a private word"
    ]
    assert tool.check_commits("", tool.matcher(["hanako"])) == []


def test_unknown_mode_is_a_usage_error() -> None:
    assert tool.main(["check_personal_info.py"]) == 2
    assert tool.main(["check_personal_info.py", "nope"]) == 2
