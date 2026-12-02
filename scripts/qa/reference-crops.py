#!/usr/bin/env -S uv run --no-project python
"""Reproduce the 402x874 design crops with ImageMagick, without AI resynthesis."""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "design/reference/screens"
# Origins and scales are measured against the concept boards.
STRAIGHT = {
    "home": (1, 1060, 1054, 1.8905),
    "now-playing": (1, 599.5, 5701.5, 1.3719),
    "favorites": (1, 1725.5, 6310.5, 1.3744),
    "search": (3, 765, 877.5, 1.434),
    "lyrics": (3, 1539.5, 877.5, 1.434),
    "login": (3, 1849.5, 2867.5, 1.3284),
}
# Approximate unrounded screen corners TL, TR, BL, BR, excluding metal frames.
# These two phones are angled renders: rectification cannot recover occluded pixels.
ANGLED = {
    "onboarding": [(750, 3141), (1290, 3122), (750, 4521), (1290, 4528)],
    "profile": [(1580, 3400), (2120, 3416), (1580, 4804), (2120, 4788)],
}


def render(board, name, method, mapping):
    subprocess.run([
        "convert", str(ROOT / f"design/reference/board{board}.png"),
        "-virtual-pixel", "edge", "-filter", "Lanczos",
        "-define", "distort:viewport=402x874+0+0",
        "-distort", method, mapping, "+repage", str(OUT / f"{name}.png"),
    ], check=True)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (board, x, y, scale) in STRAIGHT.items():
        inv = 1 / scale
        render(board, name, "AffineProjection", f"{inv},0,0,{inv},{-x * inv},{-y * inv}")
    for name, corners in ANGLED.items():
        target = [(0, 0), (401, 0), (0, 873), (401, 873)]
        pairs = " ".join(f"{x},{y} {u},{v}" for (x, y), (u, v) in zip(corners, target))
        render(2, name, "Perspective", pairs)
    print(f"Saved {len(STRAIGHT) + len(ANGLED)} reference crops to {OUT}")


if __name__ == "__main__":
    main()
