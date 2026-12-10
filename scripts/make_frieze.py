#!/usr/bin/env python3
"""Draw the contact frieze of the home-page structure as still images.

The home page draws this frieze live from the same coordinates. These stills
serve the pages that do not load the structure: the footer ornament and the
enlarged detail on the Projects page. Rerun after replacing the structure.

    python3 scripts/make_frieze.py

Needs numpy and Pillow. A mark is a pair of residues whose alpha carbons lie
within 8 Å and that sit 4 to 48 apart in the sequence. It is placed at the
pair's midpoint along the chain and raised by their separation.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
STRUCTURE = ROOT / "data" / "structures" / "protein-fragment.json"
OUT = ROOT / "assets" / "images"

CA_SPACING = 3.8  # Å between neighboring alpha carbons
CUTOFF = 8.0
MIN_SEP, MAX_SEP = 4, 48
GOLD = (242, 200, 72)
GRAY = (168, 160, 143)
SUPERSAMPLE = 3


def contacts():
    points = json.loads(STRUCTURE.read_text())["points"]
    xyz = np.array([p[:3] for p in points], dtype=float)
    plddt = np.array([p[3] for p in points], dtype=float)
    steps = np.linalg.norm(np.diff(xyz, axis=0), axis=1)
    xyz *= CA_SPACING / np.median(steps)
    pairs = []
    for sep in range(MIN_SEP, MAX_SEP + 1):
        distance = np.linalg.norm(xyz[sep:] - xyz[:-sep], axis=1)
        for i in np.where(distance <= CUTOFF)[0]:
            confident = (plddt[i] + plddt[i + sep]) / 2 >= 90
            pairs.append((i + sep / 2, sep, confident))
    # Gray first, so gold sits on top where marks overlap.
    pairs.sort(key=lambda pair: pair[2])
    return pairs, len(points)


def draw(pairs, first, last, width, step_y_ratio, radius, name):
    """Residues first..last across `width` pixels; returns the saved size."""
    step_x = width / (last - first)
    step_y = step_x * step_y_ratio
    height = int(round((MAX_SEP - MIN_SEP) * step_y + 6 * radius))
    k = SUPERSAMPLE
    image = Image.new("RGBA", (width * k, height * k), (0, 0, 0, 0))
    pen = ImageDraw.Draw(image)
    for mid, sep, confident in pairs:
        if not first <= mid <= last:
            continue
        x = (mid - first) * step_x
        y = height - 3 * radius - (sep - MIN_SEP) * step_y
        pen.ellipse(
            [(x - radius) * k, (y - radius) * k, (x + radius) * k, (y + radius) * k],
            fill=(GOLD if confident else GRAY) + (255,),
        )
    image = image.resize((width, height), Image.LANCZOS)
    OUT.mkdir(parents=True, exist_ok=True)
    image.save(OUT / name, optimize=True)
    return image.size


def main():
    pairs, count = contacts()
    # The whole chain on one line, at twice the 1240-pixel page width.
    print("frieze.png", draw(pairs, 0, count, 2480, 2.5, 1.5, "frieze.png"))
    # Six repeats, enlarged and drawn to equal scale on both axes.
    print("frieze-detail.png", draw(pairs, 0, 420, 1840, 1.0, 2.6, "frieze-detail.png"))


if __name__ == "__main__":
    main()
