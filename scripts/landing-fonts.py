#!/usr/bin/env python3
"""Builds the landing page's self-hosted fonts from the @fontsource-variable packages.

Each variable font is cut down to the axes the page uses and to the characters it prints, so the
three files the first screen needs stay small enough to preload. It also prints the metric
overrides for the local fallback faces (see apps/web/ui/landing/fonts.css), so the swap from the
fallback to the real font does not move the layout.

    npx -y pnpm@12.16.1 install
    uv run --with fonttools --with brotli python scripts/landing-fonts.py

Writes apps/web/ui/landing/fonts/*.woff2. All three fonts are under the SIL Open Font License 1.1;
the license texts are copied next to them.
"""

from pathlib import Path
import shutil

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / "apps/web/node_modules/@fontsource-variable"
OUT = ROOT / "apps/web/ui/landing/fonts"

# Basic Latin, Latin-1 (accents, ×, ·, nbsp) and the typographic marks the page prints:
# dashes, quotes, ellipsis, bullet, arrows, minus, ≤ ≥, ≈, check and thin spaces.
UNICODES = [
    *range(0x20, 0x7F),
    *range(0xA0, 0x100),
    0x2009, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x202F,
    0x2190, 0x2191, 0x2192, 0x2193, 0x2197, 0x2212, 0x2248, 0x2264, 0x2265, 0x2713,
]

# Which part of each design space the page uses. A range keeps the axis variable; a number pins it.
FONTS = [
    {
        # Display: headings of 28px and up, in one weight. Pinned to its largest optical size, a
        # static cut is a third of the variable one.
        "package": "bricolage-grotesque",
        "out": "bricolage-display.woff2",
        "axes": {"wght": 500, "opsz": 96, "wdth": 100},
    },
    {
        # Text: body copy, buttons and navigation.
        "package": "instrument-sans",
        "out": "instrument-text.woff2",
        "axes": {"wght": (400, 600), "wdth": 100},
    },
    {
        # Mono: every number, label and code sample. The narrower width fits command lines.
        "package": "martian-mono",
        "out": "martian-mono.woff2",
        "axes": {"wght": (400, 600), "wdth": 87.5},
    },
]

# Arial's metrics (units per em 2048; the same numbers Capsize uses), for the sans fallbacks.
ARIAL = {"upm": 2048, "x_width_avg": 904}
# Courier New's advance width per em: the mono fallback on macOS and Windows alike.
COURIER_ADVANCE = 0.6

# English letter frequencies with the space, so the average width matches running text.
WEIGHTS = {
    " ": 0.1874, "e": 0.0950, "t": 0.0679, "a": 0.0617, "o": 0.0585, "i": 0.0546, "n": 0.0535,
    "s": 0.0506, "h": 0.0487, "r": 0.0461, "d": 0.0325, "l": 0.0306, "u": 0.0217, "c": 0.0204,
    "m": 0.0198, "w": 0.0159, "f": 0.0157, "y": 0.0145, "g": 0.0144, "p": 0.0137, "b": 0.0114,
    "v": 0.0079, "k": 0.0054, "x": 0.0014, "j": 0.0011, "q": 0.0009, "z": 0.0007,
}


def source_path(package: str) -> Path:
    files = SOURCES / package / "files"
    return files / f"{package}-latin-standard-normal.woff2"


def cut_axes(font: TTFont, axes: dict) -> TTFont:
    return instancer.instantiateVariableFont(font, axes)


def keep_characters(font: TTFont) -> None:
    options = subset.Options()
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.notdef_outline = True
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=UNICODES)
    subsetter.subset(font)


def average_width(font: TTFont) -> float:
    """The frequency-weighted advance of a lowercase letter or space, in ems."""
    cmap = font.getBestCmap()
    advances = font["hmtx"].metrics
    upm = font["head"].unitsPerEm
    total = sum(advances[cmap[ord(ch)]][0] * weight for ch, weight in WEIGHTS.items())
    return total / sum(WEIGHTS.values()) / upm


def fallback_overrides(font: TTFont, mono: bool) -> dict:
    """size-adjust scales the fallback to the font's width; the vertical metrics then follow."""
    if mono:
        size_adjust = average_width(font) / COURIER_ADVANCE
    else:
        size_adjust = average_width(font) / (ARIAL["x_width_avg"] / ARIAL["upm"])
    hhea = font["hhea"]
    upm = font["head"].unitsPerEm
    return {
        "size-adjust": f"{size_adjust * 100:.2f}%",
        "ascent-override": f"{hhea.ascent / upm / size_adjust * 100:.2f}%",
        "descent-override": f"{-hhea.descent / upm / size_adjust * 100:.2f}%",
        "line-gap-override": f"{hhea.lineGap / upm / size_adjust * 100:.2f}%",
    }


def build(spec: dict) -> None:
    font = TTFont(source_path(spec["package"]))
    # Characters first: instancing a font whose glyph variations name dropped glyphs fails.
    keep_characters(font)
    font = cut_axes(font, spec["axes"])
    font.flavor = "woff2"
    target = OUT / spec["out"]
    font.save(target)
    license_from = SOURCES / spec["package"] / "LICENSE"
    shutil.copyfile(license_from, OUT / f"{spec['package']}.LICENSE.txt")
    overrides = fallback_overrides(font, mono=spec["package"] == "martian-mono")
    size_kb = target.stat().st_size / 1024
    print(f"{spec['out']}: {size_kb:.1f} KB")
    for name, value in overrides.items():
        print(f"  {name}: {value};")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for spec in FONTS:
        build(spec)


if __name__ == "__main__":
    main()
