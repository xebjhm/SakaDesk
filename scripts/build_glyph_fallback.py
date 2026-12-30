"""Build the glyph fallback fonts (frontend/src/design/glyphFallback/).

Text from members holds characters that no font on a Windows PC can draw, and then shows a
box. Three causes, one family (or two) of fonts for each:

- "SakaDesk Marks": a browser draws a base character and its combining marks from ONE font.
  Kaomoji put a Latin, Thai or Tibetan mark on a Japanese dot, and no installed font holds
  both. This font holds the everyday characters together with the marks of every script.
  "SakaDesk Kanji Marks" does the same for the JIS kanji, in its own file because of its size.
- "SakaDesk Scripts": the rare scripts and symbols that kaomoji borrow shapes from, in slices.
- "SakaDesk Letters": living scripts that need real text shaping (Arabic, Thai, Kannada, ...).
  This font has no shaping rules, so the stack names Windows' own fonts for them first; ours
  only draws what those lack, and a letter with a foreign mark (U+0CA0 U+0311).
- "SakaDesk Emoji": the emoji added in Unicode 13 and later, for a Windows whose own emoji font
  is older than the member's phone. "SakaDesk Emoji System" names Windows' own font for the
  same characters and comes first, so ours is used only where Windows has nothing.

The fonts and glyphFallback.css are committed. Run this only to change the character set or to
take newer Noto fonts (raise COMMIT; about 130 MB is downloaded once into --cache):

    uv run --no-project --python 3.14 --with fonttools --with brotli \
        python scripts/build_glyph_fallback.py --cache <empty folder>

Sources: the Noto fonts named in scripts/glyph_fonts.txt, from https://github.com/google/fonts
(SIL Open Font License 1.1), and the Unicode Character Database.
"""

import argparse
import logging
import re
import unicodedata
import urllib.parse
import urllib.request
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fontTools import subset
from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.misc.transform import Scale
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

COMMIT = "d50d12f162efc7bde4ce60f64b03949c56c9f317"
FONTS_URL = f"https://raw.githubusercontent.com/google/fonts/{COMMIT}/"
AGE_URL = "https://www.unicode.org/Public/17.0.0/ucd/DerivedAge.txt"
SCRIPTS_DIR = Path(__file__).resolve().parent
DEFAULT_OUT = SCRIPTS_DIR.parent / "frontend/src/design/glyphFallback"

UPM = 1000
# Distance between a base's ink and its first mark, and between stacked marks.
GAP = 40
DOTTED_CIRCLE = 0x25CC
# Most characters (marks aside) in one file: keeps each under the repository's 500 KB limit.
FILE_LIMIT = {
    "kanji-marks": 2300,
    "letters": 5600,
    "scripts-smp-2": 1700,
    "scripts-tangut": 2600,
}
SPACES = (0x20, 0xA0, 0x3000)  # a mark after a space attaches to the space
KEYCAP = 0x20E3
SKIN_TONES = range(0x1F3FB, 0x1F400)
JOINERS = (0x200D, 0xFE0F)
FIRST_EMOJI_AGE = 13.0

# Living scripts Windows draws itself, with shaping this script does not build: "Letters".
SHAPED = [
    (0x0590, 0x074F),  # Hebrew, Arabic, Syriac
    (0x0750, 0x07BF),  # Arabic Supplement, Thaana
    (0x08A0, 0x0DFF),  # Arabic Extended-A, Indic scripts, Sinhala
    (0x0E00, 0x109F),  # Thai, Lao, Tibetan, Myanmar
    (0x1100, 0x11FF),  # Hangul Jamo
    (0x1200, 0x139F),  # Ethiopic
    (0x1780, 0x18AF),  # Khmer, Mongolian
    (0xA8E0, 0xA8FF),  # Devanagari Extended
    (0xA960, 0xA97F),  # Hangul Jamo Extended-A
    (0xA980, 0xA9DF),  # Javanese
    (0xAA60, 0xAA7F),  # Myanmar Extended-A
    (0xAB00, 0xAB2F),  # Ethiopic Extended-A
    (0xAC00, 0xD7FF),  # Hangul
    (0xFB1D, 0xFDFF),  # Hebrew and Arabic presentation forms
    (0xFE70, 0xFEFF),
]
# Letters and digits of those scripts that kaomoji use as single shapes.
KAOMOJI_SHAPES = [0x0E4F, 0x0E50, 0x0E51, 0x0E5B, 0x0F3C, 0x0F3D]
COMMON = [
    (0x20, 0x58F),
    (0x1D00, 0x1DBF),
    (0x1E00, 0x2BFF),
    (0x2E00, 0x2E7F),
    (0xA700, 0xA7FF),
]
SLICES = {
    "bmp": (0x0590, 0xFFFF),
    "smp-1": (0x10000, 0x11FFF),
    "smp-2": (0x12000, 0x15FFF),
    "smp-3": (0x16000, 0x16FFF),
    "tangut": (0x17000, 0x18D8F),
    "smp-4": (0x18D90, 0x1CFFF),
    "smp-5": (0x1D000, 0x1FFFF),
}
SHARED_MARKS = [(0x300, 0x36F), (0x1AB0, 0x1AFF), (0x1DC0, 0x1DFF), (0x20D0, 0x20F0)]
KANJI_MARKS = [(0x300, 0x36F), (0x1DC0, 0x1DFF), (0x20D0, 0x20F0), (0x3099, 0x309A)]

log = logging.getLogger(__name__)


def within(cp: int, ranges: Iterable[tuple[int, int]]) -> bool:
    """Whether the code point is in one of the inclusive ranges."""
    return any(low <= cp <= high for low, high in ranges)


def is_han(cp: int) -> bool:
    """Whether the code point is a CJK ideograph (unified or compatibility)."""
    return (
        unicodedata.name(chr(cp), "").startswith("CJK ")
        and unicodedata.category(chr(cp)) == "Lo"
    )


def is_mark(cp: int) -> bool:
    """Whether the code point attaches to the character before it."""
    return unicodedata.category(chr(cp)) in ("Mn", "Me", "Mc")


class Source:
    """One downloaded font, read at weight 400 and scaled to UPM."""

    def __init__(self, path: Path) -> None:
        self.font = TTFont(path, lazy=True)
        self.cmap = self.font.getBestCmap()
        self.glyph_set = self.font.getGlyphSet(location={"wght": 400})
        self.scale = UPM / self.font["head"].unitsPerEm


class Glyph:
    """A character's outline, advance and ink box in UPM units."""

    def __init__(self, source: Source, name: str) -> None:
        drawn = source.glyph_set[name]
        outline = DecomposingRecordingPen(source.glyph_set)
        drawn.draw(outline)
        bounds = BoundsPen(None)
        pen = TTGlyphPen(None)
        transform = Scale(source.scale)
        outline.replay(TransformPen(bounds, transform))
        outline.replay(TransformPen(pen, transform))
        self.outline = pen.glyph()
        self.box = bounds.bounds
        self.advance = round(drawn.width * source.scale)


class Library:
    """Every source font; the first one that holds a character draws it."""

    def __init__(self, sources: list[Source]) -> None:
        self.sources = sources
        self.codepoints = {cp for source in sources for cp in source.cmap}

    def glyph(self, cp: int) -> Glyph | None:
        """The character's glyph, or None when no source has one."""
        for source in self.sources:
            if cp in source.cmap:
                return Glyph(source, source.cmap[cp])
        # A compatibility ideograph looks like the character it decomposes to.
        plain = unicodedata.normalize("NFC", chr(cp))
        return self.glyph(ord(plain)) if len(plain) == 1 and ord(plain) != cp else None


def mark_rules(
    name: str, cp: int, box: tuple[float, float, float, float]
) -> tuple[str, str]:
    """The mark's class rule, and the rule that lets a further mark stack on it."""
    x_min, y_min, x_max, y_max = box
    centre, middle = round((x_min + x_max) / 2), round((y_min + y_max) / 2)
    ccc = unicodedata.combining(chr(cp))
    if unicodedata.category(chr(cp)) == "Me" or ccc == 1:
        return f"markClass {name} <anchor {centre} {middle}> @OVER;", ""
    if ccc in (202, 214, 216, 218, 220, 222, 224, 233, 240):
        above = ccc in (214, 216, 224)
    elif ccc in (226, 228, 230, 232, 234):
        above = True
    else:
        above = middle > 300
    if above:
        return (
            f"markClass {name} <anchor {centre} {round(y_min)}> @ABOVE;",
            f"pos mark {name} <anchor {centre} {round(y_max) + GAP}> mark @ABOVE;",
        )
    return (
        f"markClass {name} <anchor {centre} {round(y_max)}> @BELOW;",
        f"pos mark {name} <anchor {centre} {round(y_min) - GAP}> mark @BELOW;",
    )


def build_font(
    family: str, codepoints: Iterable[int], library: Library, out: Path
) -> set[int]:
    """Write one font holding the characters; returns those it could draw."""
    glyphs = {".notdef": TTGlyphPen(None).glyph()}
    metrics = {".notdef": (500, 0)}
    cmap: dict[int, str] = {}
    classes: list[str] = []
    bases: list[str] = []
    stacks: dict[str, list[str]] = {"ABOVE": [], "BELOW": []}
    for cp in sorted(set(codepoints)):
        glyph = library.glyph(cp)
        if glyph is None:
            continue
        name = f"u{cp:05X}"
        glyphs[name], cmap[cp] = glyph.outline, name
        attaches = unicodedata.category(chr(cp)) in ("Mn", "Me")
        metrics[name] = (
            0 if attaches else glyph.advance,
            round(glyph.box[0]) if glyph.box else 0,
        )
        if not glyph.box:
            continue
        if attaches:
            rule, stack = mark_rules(name, cp, glyph.box)
            classes.append(rule)
            if stack:
                stacks["ABOVE" if "@ABOVE" in stack else "BELOW"].append(stack)
        else:
            x_min, y_min, x_max, y_max = glyph.box
            centre = round((x_min + x_max) / 2)
            bases.append(
                f"pos base {name} <anchor {centre} {round(y_max) + GAP}> mark @ABOVE"
                f" <anchor {centre} {round(y_min) - GAP}> mark @BELOW"
                f" <anchor {centre} {round((y_min + y_max) / 2)}> mark @OVER;"
            )

    builder = FontBuilder(UPM, isTTF=True)
    builder.setupGlyphOrder(list(glyphs))
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics(metrics)
    # Noto Sans JP's line box, so a line with a fallback glyph keeps its height.
    builder.setupHorizontalHeader(ascent=1160, descent=-288)
    builder.setupNameTable(
        {
            "copyright": "Copyright The Noto Project Authors; Copyright 2014-2021 Adobe",
            "familyName": family,
            "styleName": "Regular",
            "licenseDescription": "SIL Open Font License, Version 1.1",
            "licenseInfoURL": "https://openfontlicense.org",
        }
    )
    builder.setupOS2(
        sTypoAscender=1160, sTypoDescender=-288, usWinAscent=1160, usWinDescent=288
    )
    builder.setupPost(keepGlyphNames=False)
    if classes:
        used = [
            c for c in ("ABOVE", "BELOW", "OVER") if any(f"@{c};" in r for r in classes)
        ]
        if len(used) < 3:
            raise ValueError(f"{family}: no marks for some anchor class, only {used}")
        rules = [*classes, "lookup BASES useExtension {", *bases, "} BASES;"]
        for side, side_rules in stacks.items():
            rules += [
                f"lookup STACK_{side} useExtension {{",
                *side_rules,
                f"}} STACK_{side};",
            ]
        rules += [
            "feature mark { lookup BASES; } mark;",
            "feature mkmk { lookup STACK_ABOVE; lookup STACK_BELOW; } mkmk;",
        ]
        addOpenTypeFeaturesFromString(builder.font, "\n".join(rules))
    builder.font.flavor = "woff2"
    builder.save(out)
    log.info(
        "%s: %d characters, %d KB", out.name, len(cmap), out.stat().st_size // 1024
    )
    return set(cmap)


def build_family(
    family: str, stem: str, own: set[int], shared: set[int], library: Library, out: Path
) -> list[str]:
    """Write a character set as one file, or several by code point, each with the shared marks.

    Returns the @font-face blocks.
    """
    ordered = sorted(own)
    size = FILE_LIMIT.get(stem, len(ordered))
    parts = [ordered[i : i + size] for i in range(0, len(ordered), size)]
    blocks = []
    for number, part in enumerate(parts, 1):
        name = f"{stem}.woff2" if len(parts) == 1 else f"{stem}-{number}.woff2"
        held = build_font(family, {*part, *shared}, library, out / name)
        blocks.append(face(family, file_src(name), held))
    return blocks


def build_emoji(source: Path, codepoints: set[int], out: Path) -> None:
    """Write the colour emoji subset, with its skin tone sequences."""
    options = subset.Options(flavor="woff2", notdef_outline=True)
    font = subset.load_font(str(source), options)
    if "SVG " in font:  # the same drawings again; Chromium uses the COLR ones
        del font["SVG "]
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=[*codepoints, *SKIN_TONES, *JOINERS])
    subsetter.subset(font)
    subset.save_font(font, str(out), options)
    log.info(
        "%s: %d emoji, %d KB", out.name, len(codepoints), out.stat().st_size // 1024
    )


def unicode_range(codepoints: Iterable[int]) -> str:
    """The CSS unicode-range value of the characters."""
    spans: list[list[int]] = []
    for cp in sorted(codepoints):
        if spans and spans[-1][1] == cp - 1:
            spans[-1][1] = cp
        else:
            spans.append([cp, cp])
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in spans)


def face(family: str, src: str, codepoints: Iterable[int]) -> str:
    """One @font-face block."""
    return (
        f'@font-face {{\n  font-family: "{family}";\n  font-style: normal;\n  font-weight: 400;\n'
        f"  font-display: swap;\n  src: {src};\n  unicode-range: {unicode_range(codepoints)};\n}}\n"
    )


def file_src(name: str) -> str:
    """The src value of a font file next to the stylesheet."""
    return f'url("./{name}") format("woff2")'


def fetch(url: str, path: Path) -> Path:
    """Download the file unless the cache already has it."""
    if not path.exists():
        with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 (fixed https hosts)
            data = response.read()
        path.write_bytes(data)
    return path


def new_emoji(age_file: Path, emoji: set[int]) -> set[int]:
    """The emoji that joined Unicode in FIRST_EMOJI_AGE or later."""
    found: set[int] = set()
    for line in age_file.read_text(encoding="utf-8").splitlines():
        match = re.match(r"([0-9A-F]+)(?:\.\.([0-9A-F]+))?\s*;\s*([\d.]+)", line)
        if match and float(match[3]) >= FIRST_EMOJI_AGE:
            found |= emoji & set(
                range(int(match[1], 16), int(match[2] or match[1], 16) + 1)
            )
    return found


def build(cache: Path, out: Path) -> None:
    """Write every font and glyphFallback.css into ``out``."""
    listed = (SCRIPTS_DIR / "glyph_fonts.txt").read_text(encoding="utf-8").split()
    with ThreadPoolExecutor(8) as pool:
        paths = list(
            pool.map(
                lambda p: fetch(
                    FONTS_URL + urllib.parse.quote(p), cache / Path(p).name
                ),
                listed,
            )
        )
    by_name = {
        path.name.split("[")[0].split("-Regular")[0].removesuffix(".ttf"): path
        for path in paths
    }
    emoji_path = by_name.pop("NotoColorEmoji")
    emoji = {cp for cp in TTFont(emoji_path, lazy=True).getBestCmap() if cp > 0xFF}

    # Japanese shapes first (they match the text around them), then the general fonts.
    first = [
        "NotoSansJP",
        "NotoSans",
        "NotoSansSymbols",
        "NotoSansSymbols2",
        "NotoSansMath",
    ]
    order = first + sorted(set(by_name) - set(first))
    library = Library([Source(by_name[name]) for name in order])
    japanese = set(library.sources[0].cmap)
    han = {cp for cp in library.codepoints if is_han(cp)}
    named = {
        cp for cp in library.codepoints if unicodedata.category(chr(cp))[0] not in "CZ"
    }
    drawable = named - {KEYCAP} - han - (emoji - japanese)
    marks = {cp for cp in drawable if is_mark(cp)}

    css = ["/* Generated by scripts/build_glyph_fallback.py: do not edit. */\n"]
    out.mkdir(parents=True, exist_ok=True)

    common = {
        cp for cp in drawable if within(cp, COMMON) or (cp in japanese and cp < 0x10000)
    }
    common = {cp for cp in common if not within(cp, SHAPED)} | set(KAOMOJI_SHAPES)
    held = build_font(
        "SakaDesk Marks",
        common | marks | {DOTTED_CIRCLE, *SPACES},
        library,
        out / "marks.woff2",
    )
    css.append(face("SakaDesk Marks", file_src("marks.woff2"), held))

    shared = {cp for cp in marks if within(cp, SHARED_MARKS)}
    for name, span in SLICES.items():
        own = {
            cp
            for cp in drawable - common
            if within(cp, [span]) and not within(cp, SHAPED)
        }
        css += build_family(
            "SakaDesk Scripts", f"scripts-{name}", own, shared, library, out
        )
    compat = {*range(0xF900, 0xFB00), *range(0x2F800, 0x2FA20)}
    held = build_font(
        "SakaDesk Scripts",
        {cp for cp in compat if is_han(cp)},
        library,
        out / "scripts-han.woff2",
    )
    css.append(face("SakaDesk Scripts", file_src("scripts-han.woff2"), held))

    letters = {cp for cp in drawable - common if within(cp, SHAPED)}
    css += build_family("SakaDesk Letters", "letters", letters, shared, library, out)

    kanji = set()
    for cp in han & japanese:
        try:
            chr(cp).encode("shift_jis")
        except UnicodeEncodeError:
            continue
        kanji.add(cp)
    kanji_marks = {cp for cp in marks if within(cp, KANJI_MARKS)}
    css += build_family(
        "SakaDesk Kanji Marks", "kanji-marks", kanji, kanji_marks, library, out
    )

    recent = new_emoji(fetch(AGE_URL, cache / "DerivedAge.txt"), emoji)
    build_emoji(emoji_path, recent, out / "emoji.woff2")
    covered = [*recent, *SKIN_TONES, *JOINERS]
    css.append(face("SakaDesk Emoji System", 'local("Segoe UI Emoji")', covered))
    css.append(face("SakaDesk Emoji", file_src("emoji.woff2"), covered))
    (out / "glyphFallback.css").write_text("\n".join(css), encoding="utf-8")


def main() -> None:
    """Parse the command line and build."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logging.getLogger("fontTools").setLevel(logging.ERROR)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--cache", type=Path, required=True, help="folder for the downloads"
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    build(args.cache, args.out)


if __name__ == "__main__":
    main()
