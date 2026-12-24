"""RGBA image I/O, ROI expansion to a generator aspect ratio, crop and paste-back."""
from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image


def read_rgba(path: str | Path) -> np.ndarray:
    with Image.open(path) as im:
        return np.array(im.convert("RGBA"))


def read_mask(path: str | Path) -> np.ndarray:
    """A mask PNG as bool (white or opaque = True)."""
    with Image.open(path) as im:
        if im.mode in ("RGBA", "LA"):
            arr = np.array(im.convert("RGBA"))
            return (arr[..., 3] > 127) & (arr[..., :3].max(axis=2) > 127)
        return np.array(im.convert("L")) > 127


def write_png(path: str | Path, arr: np.ndarray) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    if arr.dtype == bool:
        arr = arr.astype(np.uint8) * 255
    Image.fromarray(arr).save(path, format="PNG", compress_level=4)


def parse_aspect(aspect: str) -> float:
    a, b = aspect.split(":")
    return float(a) / float(b)


def nearest_aspect(w: float, h: float, aspects: list[str]) -> str:
    ratio = w / max(1.0, h)
    return min(aspects, key=lambda a: abs(math.log(parse_aspect(a) / ratio)))


@dataclass(frozen=True)
class Rect:
    x: int
    y: int
    w: int
    h: int

    def to_list(self) -> list[int]:
        return [self.x, self.y, self.w, self.h]


def expand_to_aspect(rect: tuple[int, int, int, int], aspect: str, canvas: tuple[int, int]) -> Rect:
    """Grow the ROI (never shrink) to the aspect ratio, using real image context where possible.

    The grown rectangle is shifted to stay inside the canvas; whatever still falls outside is
    padded later by crop_padded with the fallback background color.
    """
    x, y, w, h = rect
    cw, ch = canvas
    r = parse_aspect(aspect)
    if w / h < r:
        nw, nh = int(math.ceil(h * r)), h
        nh = max(h, int(round(nw / r)))
    else:
        nw, nh = w, int(math.ceil(w / r))
        nw = max(w, int(round(nh * r)))
    nx = x - (nw - w) // 2
    ny = y - (nh - h) // 2
    # Shift inside the canvas when the rectangle fits; otherwise center it (padding both sides).
    nx = min(max(nx, 0), cw - nw) if nw <= cw else (cw - nw) // 2
    ny = min(max(ny, 0), ch - nh) if nh <= ch else (ch - nh) // 2
    return Rect(nx, ny, nw, nh)


def crop_padded(img: np.ndarray, r: Rect, fill: tuple[int, int, int]) -> np.ndarray:
    """Crop r from img; the part outside the canvas is filled with an opaque fill color."""
    h, w = img.shape[:2]
    out = np.zeros((r.h, r.w, 4), np.uint8)
    out[..., :3] = fill
    out[..., 3] = 255
    sx0, sy0 = max(r.x, 0), max(r.y, 0)
    sx1, sy1 = min(r.x + r.w, w), min(r.y + r.h, h)
    if sx1 > sx0 and sy1 > sy0:
        src = img[sy0:sy1, sx0:sx1]
        dst = out[sy0 - r.y:sy1 - r.y, sx0 - r.x:sx1 - r.x]
        # Composite transparent base pixels over the fill color so the generator sees no alpha.
        a = src[..., 3:4].astype(np.float32) / 255.0
        dst[..., :3] = (src[..., :3] * a + dst[..., :3] * (1 - a)).round().astype(np.uint8)
    return out


def premultiply(rgba: np.ndarray) -> np.ndarray:
    f = rgba.astype(np.float32)
    f[..., :3] *= f[..., 3:4] / 255.0
    return f


def unpremultiply(f: np.ndarray) -> np.ndarray:
    out = f.copy()
    a = out[..., 3:4]
    with np.errstate(divide="ignore", invalid="ignore"):
        out[..., :3] = np.where(a > 0.5, out[..., :3] * 255.0 / np.maximum(a, 1e-6), 0)
    return np.clip(out.round(), 0, 255).astype(np.uint8)


def resize_rgba(rgba: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """Resize with premultiplied alpha so transparent pixels do not bleed color into edges."""
    w, h = size
    if rgba.shape[1] == w and rgba.shape[0] == h:
        return rgba.copy()
    import cv2

    f = premultiply(rgba)
    shrinking = w < rgba.shape[1] or h < rgba.shape[0]
    f = cv2.resize(f, (w, h), interpolation=cv2.INTER_AREA if shrinking else cv2.INTER_LANCZOS4)
    return unpremultiply(np.clip(f, 0, 255))


def paste_back(gen: np.ndarray, r: Rect, canvas: tuple[int, int]) -> np.ndarray:
    """Scale a generated crop back to the ROI rectangle and place it on an empty canvas."""
    cw, ch = canvas
    scaled = resize_rgba(gen, (r.w, r.h))
    out = np.zeros((ch, cw, 4), np.uint8)
    sx0, sy0 = max(r.x, 0), max(r.y, 0)
    sx1, sy1 = min(r.x + r.w, cw), min(r.y + r.h, ch)
    if sx1 > sx0 and sy1 > sy0:
        out[sy0:sy1, sx0:sx1] = scaled[sy0 - r.y:sy1 - r.y, sx0 - r.x:sx1 - r.x]
    return out


def rect_mask(rect: tuple[int, int, int, int], canvas: tuple[int, int], grow: float = 0.0) -> np.ndarray:
    cw, ch = canvas
    x, y, w, h = rect
    gx, gy = int(round(w * grow)), int(round(h * grow))
    m = np.zeros((ch, cw), bool)
    m[max(y - gy, 0):min(y + h + gy, ch), max(x - gx, 0):min(x + w + gx, cw)] = True
    return m
