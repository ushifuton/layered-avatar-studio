"""Transparency checks for generated parts and the chroma-key fallback.

🍌3 sometimes returns an opaque image (no alpha) or a white background; with Tenshi's white blouse,
apron and frills that destroys the outline. `check` detects it; `chroma_key` removes a flat
background color estimated from the image border and decontaminates the edge colors.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass
class AlphaReport:
    opaque_ratio: float
    transparent_ratio: float
    has_alpha: bool
    border_color: tuple[int, int, int]
    border_uniform: bool


def border_pixels(rgba: np.ndarray, frac: float = 0.02) -> np.ndarray:
    h, w = rgba.shape[:2]
    b = max(2, int(round(min(h, w) * frac)))
    return np.concatenate([
        rgba[:b].reshape(-1, 4), rgba[-b:].reshape(-1, 4),
        rgba[:, :b].reshape(-1, 4), rgba[:, -b:].reshape(-1, 4),
    ])


def check(rgba: np.ndarray) -> AlphaReport:
    a = rgba[..., 3]
    opaque = float((a == 255).mean())
    transparent = float((a == 0).mean())
    border = border_pixels(rgba)
    color = tuple(int(v) for v in np.median(border[:, :3], axis=0))
    uniform = bool(np.median(np.abs(border[:, :3].astype(int) - np.array(color)).max(axis=1)) <= 6)
    return AlphaReport(opaque, transparent, transparent > 0.02, color, uniform)  # type: ignore[arg-type]


def parse_color(value: str) -> tuple[int, int, int]:
    v = value.lstrip("#")
    if len(v) != 6:
        raise ValueError(f"expected #RRGGBB, got {value!r}")
    return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def chroma_key(rgba: np.ndarray, color: tuple[int, int, int] | None = None,
               lo: float = 18.0, hi: float = 48.0) -> tuple[np.ndarray, tuple[int, int, int]]:
    """Make pixels close to `color` (default: border median) transparent, with a soft ramp."""
    if color is None:
        color = check(rgba).border_color
    rgb = rgba[..., :3].astype(np.float32)
    bg = np.array(color, np.float32)
    dist = np.sqrt(((rgb - bg) ** 2).sum(axis=2))
    a = np.clip((dist - lo) / (hi - lo), 0.0, 1.0)
    a = np.minimum(a, rgba[..., 3].astype(np.float32) / 255.0)
    # Decontaminate: remove the background contribution from semi-transparent edge pixels.
    with np.errstate(divide="ignore", invalid="ignore"):
        fg = np.where(a[..., None] > 0.02, (rgb - (1 - a[..., None]) * bg) / np.maximum(a[..., None], 1e-3), 0)
    out = np.dstack([np.clip(fg, 0, 255), a * 255.0]).round().astype(np.uint8)
    return out, color
