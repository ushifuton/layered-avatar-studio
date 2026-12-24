"""Stage 1 pre-processing: pad base.png to an exact 2:3 canvas with enough margin.

The delivered image is kept unchanged as source/base.original.png; source/normalize.json records
the original size, the new canvas and the offset, so every coordinate can be mapped back
(original = normalized - offset). Padding replicates the edge pixels, which continues a slightly
uneven background without a visible seam.
"""
from __future__ import annotations

import hashlib
import json
import shutil

import cv2
import numpy as np

from .canvas import read_rgba, write_png
from .spec import Model, SpecError


def _pad(img: np.ndarray, canvas: tuple[int, int], offset: tuple[int, int],
         inner: tuple[int, int] = (4, 40), k: int = 301) -> np.ndarray:
    """Fill the padding from a robust estimate of the background next to each edge.

    The outermost rows/columns of generated images often carry a slightly different tone or
    specks; they are skipped (`inner`), the band behind them is reduced to one median value per
    column (top/bottom) or row (left/right), smoothed along the edge, and extended outward.
    """
    h, w = img.shape[:2]
    cw, ch = canvas
    ox, oy = offset
    a, b = inner
    f = img.astype(np.float32)
    border = np.concatenate([f[a:b].reshape(-1, 4), f[h - b:h - a].reshape(-1, 4),
                             f[:, a:b].reshape(-1, 4), f[:, w - b:w - a].reshape(-1, 4)])
    out = np.empty((ch, cw, 4), np.float32)
    out[:] = np.median(border, axis=0)

    def smooth(v: np.ndarray) -> np.ndarray:  # v: (n, 4) along an edge
        return cv2.blur(v[None], (min(k, 2 * (len(v) // 2) - 1 or 1), 1))[0]

    top, bottom = smooth(np.median(f[a:b], axis=0)), smooth(np.median(f[h - b:h - a], axis=0))
    left, right = smooth(np.median(f[:, a:b], axis=1)), smooth(np.median(f[:, w - b:w - a], axis=1))
    out[:oy, ox:ox + w] = top[None]
    out[oy + h:, ox:ox + w] = bottom[None]
    out[oy:oy + h, :ox] = left[:, None]
    out[oy:oy + h, ox + w:] = right[:, None]
    return out.round().astype(np.uint8)


def _clean_edges(img: np.ndarray, band: int = 2, tol: int = 12) -> np.ndarray:
    """Replace outliers on the outermost rows/columns with the border median color, so that
    replicating the edge does not smear specks into streaks."""
    out = img.copy()
    border = np.concatenate([img[:band].reshape(-1, 4), img[-band:].reshape(-1, 4),
                             img[:, :band].reshape(-1, 4), img[:, -band:].reshape(-1, 4)])
    median = np.median(border, axis=0).astype(np.uint8)
    for sl in (np.s_[:band], np.s_[-band:], np.s_[:, :band], np.s_[:, -band:]):
        region = out[sl]
        far = np.abs(region.astype(int) - median.astype(int)).max(axis=-1) > tol
        region[far] = median
        out[sl] = region
    return out


def plan(size: tuple[int, int], bbox: list[int], margin: float = 0.045) -> tuple[tuple[int, int], tuple[int, int]]:
    """Smallest 2:3 canvas (W = 2k, H = 3k) holding the image with every margin >= `margin`.

    The original is centered horizontally; vertical padding is split so the top and bottom
    margins come out as equal as possible.
    """
    w, h = size
    x, y, bw, bh = bbox
    left, right, top, bottom = x, w - (x + bw), y, h - (y + bh)
    k = max(int(np.ceil(w / 2)), int(np.ceil(h / 3)))
    while True:
        cw, ch = 2 * k, 3 * k
        ox = (cw - w) // 2
        extra_y = ch - h
        # Put the vertical padding where the margin is short.
        oy = int(round(np.clip((extra_y + bottom - top) / 2, 0, extra_y)))
        m = margin
        if (left + ox >= m * cw and right + (cw - w - ox) >= m * cw
                and top + oy >= m * ch and bottom + (extra_y - oy) >= m * ch):
            return (cw, ch), (ox, oy)
        k += 1


def run(model: Model, bbox: list[int], canvas: tuple[int, int] | None = None,
        offset: tuple[int, int] | None = None) -> dict:
    src = model.root / "source"
    original = src / "base.original.png"
    record = src / "normalize.json"
    if record.is_file():
        raise SpecError(f"{record} exists: base.png is already normalized")
    img = read_rgba(model.base_path)
    h, w = img.shape[:2]
    if canvas is None or offset is None:
        canvas, offset = plan((w, h), bbox)
    cw, ch = canvas
    ox, oy = offset
    if cw * 3 != ch * 2 or ox < 0 or oy < 0 or ox + w > cw or oy + h > ch:
        raise SpecError(f"invalid canvas {cw}x{ch} / offset {ox},{oy} for a {w}x{h} image")
    shutil.copy2(model.base_path, original)
    # Sample the background only between the image edge and the character.
    bx, by, bw, bh = bbox
    gap = min(bx, by, w - (bx + bw), h - (by + bh))
    band_end = int(np.clip(gap - 2, 6, 40))
    out = _pad(img, (cw, ch), (ox, oy), inner=(min(4, band_end - 2), band_end))
    out[oy:oy + h, ox:ox + w] = img  # the original pixels stay exactly as delivered
    write_png(model.base_path, out)
    info = {
        "original": "source/base.original.png",
        "originalSize": [w, h],
        "originalSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
        "canvas": [cw, ch],
        "offset": [ox, oy],
        "padding": "per-column/per-row median of the 4..40px inner band, smoothed along the edge",
        "note": "original coordinate = normalized coordinate - offset",
    }
    record.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return info
