"""Visible / occluded regions from the stage-1.5 masks, and gen-mask computation.

Stage 1.5 provides spec/masks/visible/<part id>.png: white where that part is visible in base.png.
Everything else is derived here:

* effective visible of a part = its visible mask minus the visible masks of all parts drawn in
  front of it (higher zIndex). Overlaps in hand-drawn masks therefore resolve to the front part,
  so e.g. the nose, mouth line, eyelids and brows always count as "generated" for head_base, and
  the eye highlights count as "generated" for the irises.
* occluded of a target = pixels covered by any non-member part drawn in front of a member.
* gen-mask (white = generated) = aligned alpha minus the effective visible region of the target.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .canvas import read_mask
from .spec import Model


@dataclass
class Regions:
    visible: np.ndarray        # effective visible region of the target (bool)
    occluded: np.ndarray       # covered by parts in front of the target (bool)
    missing: list[str]         # parts whose visible mask is missing


def _load(model: Model, part_id: str, shape: tuple[int, int], cache: dict) -> np.ndarray | None:
    if part_id not in cache:
        path = model.visible_mask_path(part_id)
        if path.is_file():
            m = read_mask(path)
            if m.shape != shape:
                raise ValueError(f"{path} is {m.shape[1]}x{m.shape[0]}, expected {shape[1]}x{shape[0]}")
            cache[part_id] = m
        else:
            cache[part_id] = None
    return cache[part_id]


def regions(model: Model, members: list[str], shape: tuple[int, int]) -> Regions:
    """Effective visible and occluded regions for a set of member parts."""
    cache: dict = {}
    parts = model.parts
    drawn = [p for p in parts.values() if p.get("zIndex") is not None and p.get("defaultVisible", True)]
    visible = np.zeros(shape, bool)
    occluded = np.zeros(shape, bool)
    missing: list[str] = []
    for m in members:
        vm = _load(model, m, shape, cache)
        zm = parts[m].get("zIndex")
        front = np.zeros(shape, bool)
        if zm is not None:
            for p in drawn:
                if p["id"] in members or p["zIndex"] <= zm:
                    continue
                vp = _load(model, p["id"], shape, cache)
                if vp is None:
                    if p["id"] not in missing and not p.get("optional"):
                        missing.append(p["id"])
                    continue
                front |= vp
        occluded |= front
        if vm is None:
            if parts[m].get("defaultVisible", True) and not parts[m].get("optional"):
                missing.append(m)
            continue
        visible |= vm & ~front
    return Regions(visible, occluded & ~visible, sorted(set(missing)))


def rim_px(shape: tuple[int, ...]) -> int:
    """Antialiased outline pixels next to a visible region are not "generated": 0.1% of the long side, >= 2px."""
    return max(2, int(round(max(shape[:2]) * 0.001)))


def gen_mask(alpha: np.ndarray, visible: np.ndarray, variant: bool, alpha_min: int = 8,
             occluded: np.ndarray | None = None) -> np.ndarray:
    """White (True) = generated pixels. Variants are generated in full.

    The thin antialiased rim just outside the visible region (where nothing occludes the part)
    belongs to the visible outline, not to a generated hidden area.
    """
    present = alpha > alpha_min
    if variant:
        return present
    k = 2 * rim_px(alpha.shape) + 1
    rim = cv2.dilate(visible.astype(np.uint8), np.ones((k, k), np.uint8)).astype(bool) & ~visible
    if occluded is not None:
        rim &= ~occluded
    return present & ~visible & ~rim


@dataclass
class MaskStats:
    gen_ratio: float       # generated / present
    overflow_ratio: float  # present where base shows something behind this part (not occluded, not visible)
    holes_ratio: float     # part missing inside its own visible region
    present_px: int


def stats(alpha: np.ndarray, reg: Regions, variant: bool) -> MaskStats:
    present = alpha > 8
    n = int(present.sum())
    gen = gen_mask(alpha, reg.visible, variant, occluded=reg.occluded)
    if variant:
        return MaskStats(1.0 if n else 0.0, 0.0, 0.0, n)
    # Ignore a rim around the outline (0.3% of the long side, at least 2px): hand-drawn masks,
    # antialiasing and the generator's resampling never agree exactly there.
    k = max(5, 2 * int(round(max(alpha.shape) * 0.003)) + 1)
    kernel = np.ones((k, k), np.uint8)
    rim = cv2.dilate(reg.visible.astype(np.uint8), kernel).astype(bool)
    overflow = present & ~reg.visible & ~reg.occluded & ~rim
    core = cv2.erode(reg.visible.astype(np.uint8), kernel).astype(bool)
    holes = core & (alpha < 128)
    return MaskStats(
        gen_ratio=float(gen.sum()) / n if n else 0.0,
        overflow_ratio=float(overflow.sum()) / n if n else 0.0,
        holes_ratio=float(holes.sum()) / max(1, int(core.sum())),
        present_px=n,
    )


def silhouette_fit(alpha: np.ndarray, reg: Regions) -> float | None:
    """Share of the (slightly eroded) visible region covered by the aligned part (alpha > 127)."""
    core = cv2.erode(reg.visible.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    n = int(core.sum())
    if n == 0:
        return None
    return float((alpha[core] > 127).sum()) / n


def union_visible(model: Model, shape: tuple[int, int]) -> np.ndarray:
    """Every pixel where some part is visible in base.png (stage-1.5 masks)."""
    u = np.zeros(shape, bool)
    d = model.masks_dir / "visible"
    if d.is_dir():
        for p in d.glob("*.png"):
            m = read_mask(p)
            if m.shape == shape:
                u |= m
    return u
