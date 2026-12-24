"""Sub-pixel alignment of generated images back onto base.png.

Modes (SPEC §5.4):

* ``ecc``      ECC (affine) on grayscale, using only pixels that are visible in base.png
               (effective visible mask ∩ generated alpha). Generated hidden areas are never compared.
* ``ecc_edge`` The same, on gradient-magnitude images, with a rigid (Euclidean) model. For thin,
               small or flat parts (brows, eyelids, eye whites): their outlines cannot separate scale
               from translation along the line (aperture problem), and on a part a few dozen pixels
               wide a 1-2% scale error is well under a pixel. cc thresholds are lower.
* ``variant_anchor`` The generated image is a whole ROI with only an expression changed. ECC runs on
               the invariant part of the ROI (ROI minus the members' allowRoi boxes, grown).

All modes run coarse-to-fine on an image pyramid, starting from both identity and a phase-correlation
estimate, so shifts of a few to a few dozen pixels converge.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .canvas import premultiply, unpremultiply

MIN_MASK_PX = 200
MAX_SHIFT_PX = 64  # largest misplacement searched for, in canvas pixels


@dataclass
class AlignResult:
    matrix: np.ndarray      # 2x3, maps base (template) coords -> generated (input) coords, canvas pixels
    cc: float
    scale_dev: float
    levels: int
    mask_px: int
    init: str


def features(rgb: np.ndarray, mode: str) -> np.ndarray:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    # Generated flat fills carry pixel noise that dominates the correlation of cel-shaded art;
    # a light blur keeps the line art and drops the noise.
    gray = cv2.GaussianBlur(gray, (0, 0), 1.0)
    if mode == "ecc_edge":
        g = cv2.GaussianBlur(gray, (0, 0), 1.2)
        gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
        mag = np.sqrt(gx * gx + gy * gy)
        top = float(np.percentile(mag, 99.5)) or 1.0
        return np.clip(mag / top, 0, 1).astype(np.float32)
    return gray


def _bbox(mask: np.ndarray, pad: int) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(mask)
    h, w = mask.shape
    return (max(int(xs.min()) - pad, 0), max(int(ys.min()) - pad, 0),
            min(int(xs.max()) + pad + 1, w), min(int(ys.max()) + pad + 1, h))


IDENTITY_MARGIN = 0.02  # keep the image in place unless moving it improves cc by more than this
MAX_SCALE_DEV = 0.03   # beyond this the affine estimate is replaced by a rigid one
MAX_LINEAR_DEV = 0.12  # reject warps that are clearly not "the same picture, slightly off"


def _scale_dev(warp: np.ndarray) -> float:
    a = warp[:, :2].astype(np.float64)
    return max(abs(float(np.hypot(a[0, 0], a[1, 0])) - 1), abs(float(np.hypot(a[0, 1], a[1, 1])) - 1))


def _sane(warp: np.ndarray, shape: tuple[int, int]) -> bool:
    a = warp[:, :2]
    return bool(np.abs(a - np.eye(2)).max() <= MAX_LINEAR_DEV
                and abs(warp[0, 2]) <= shape[1] / 3 and abs(warp[1, 2]) <= shape[0] / 3)


HAS_TEMPLATE_MASK = hasattr(cv2, "findTransformECCWithMask")


def _ecc(t: np.ndarray, i: np.ndarray, m: np.ndarray, warp: np.ndarray, iters: int,
         motion: int = cv2.MOTION_AFFINE) -> tuple[float, np.ndarray]:
    """One ECC run. `m` is a mask in template (base) coordinates."""
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, iters, 1e-6)
    try:
        if HAS_TEMPLATE_MASK:
            ones = np.full(i.shape, 255, np.uint8)
            cc, out = cv2.findTransformECCWithMask(t, i, m, ones, warp.copy(), motion, criteria, 3)
        else:
            # Older OpenCV only masks the input image: carry the template mask into input
            # coordinates with the current estimate (x_in = W x_t).
            h, w = i.shape
            m_in = cv2.warpAffine(m, warp, (w, h), flags=cv2.INTER_NEAREST)
            cc, out = cv2.findTransformECC(t, i, warp.copy(), motion, criteria, m_in, 3)
    except cv2.error:
        return -1.0, warp
    if not _sane(out, t.shape) or not np.isfinite(cc):
        return -1.0, warp
    return float(cc), out


def _score(t: np.ndarray, i: np.ndarray, m: np.ndarray, warp: np.ndarray) -> float:
    h, w = t.shape
    # m is in template coordinates, the same frame as the warped input.
    warped = cv2.warpAffine(i, warp, (w, h), flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP)
    try:
        v = float(cv2.computeECC(t, warped, m))
    except cv2.error:
        return -1.0
    # A flat (or empty) input under the mask has no defined correlation: OpenCV returns NaN,
    # which would win every later comparison. Treat it as "no match".
    return v if np.isfinite(v) else -1.0


def estimate(base_rgb: np.ndarray, gen_rgb: np.ndarray, mask: np.ndarray, mode: str,
             support: np.ndarray | None = None) -> AlignResult:
    """Find the affine warp that aligns gen (input) to base (template) using pixels in mask.

    `mask` is in canvas coordinates and marks pixels that should match between the two images.
    `support` (optional, canvas coordinates of the generated image) marks where the generated part
    is opaque. The coarse search then also rewards shifts that put the part over the mask, which
    keeps small parts (irises, eye whites) from locking onto a look-alike spot nearby.
    """
    mask = mask.astype(bool)
    motion = cv2.MOTION_EUCLIDEAN if mode == "ecc_edge" else cv2.MOTION_AFFINE
    n = int(mask.sum())
    if n < MIN_MASK_PX:
        return AlignResult(np.eye(2, 3, dtype=np.float32), -1.0, 0.0, 0, n, "none")
    x0, y0, x1, y1 = _bbox(mask, 48)
    t = features(base_rgb[y0:y1, x0:x1], mode)
    i = features(gen_rgb[y0:y1, x0:x1], mode)
    m = mask[y0:y1, x0:x1].astype(np.uint8) * 255

    levels = 0
    while min(t.shape) >> (levels + 1) >= 40 and levels < 5:
        levels += 1
    sup = (support[y0:y1, x0:x1].astype(np.float32) if support is not None else None)
    pt, pi, pm = [t], [i], [m]
    for _ in range(levels):
        pt.append(cv2.pyrDown(pt[-1]))
        pi.append(cv2.pyrDown(pi[-1]))
        if sup is not None:
            sup = cv2.pyrDown(sup)
        pm.append((cv2.resize(pm[-1], (pt[-1].shape[1], pt[-1].shape[0]), interpolation=cv2.INTER_AREA) > 127)
                  .astype(np.uint8) * 255)

    # Coarsest level: exhaustive integer translation search (masked ZNCC), then translation ECC.
    # Phase correlation is unreliable here because the mask is often a thin band around a flat fill.
    ct, ci, cm = pt[-1], pi[-1], pm[-1]
    reach = max(4, int(np.ceil(MAX_SHIFT_PX / (1 << levels))))
    cmb = cm > 127

    def search_score(w: np.ndarray) -> float:
        sc = _score(ct, ci, cm, w)
        if sup is not None:
            warped = cv2.warpAffine(sup, w, (ct.shape[1], ct.shape[0]), flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP)
            sc += 0.5 * float(warped[cmb].mean())  # share of the mask covered by the generated part
        return sc

    best_shift, best_score = (0.0, 0.0), search_score(np.eye(2, 3, dtype=np.float32))
    for dy in range(-reach, reach + 1):
        for dx in range(-reach, reach + 1):
            sc = search_score(np.array([[1, 0, dx], [0, 1, dy]], np.float32))
            if sc > best_score:
                best_shift, best_score = (float(dx), float(dy)), sc
    starts = {"identity": np.eye(2, 3, dtype=np.float32),
              "search": np.array([[1, 0, best_shift[0]], [0, 1, best_shift[1]]], np.float32)}
    best = None
    for name, w0 in starts.items():
        cc, w = _ecc(ct, ci, cm, w0, 200, cv2.MOTION_TRANSLATION)
        if cc < 0:
            w = w0
        cc = search_score(w)
        if best is None or cc > best[0]:
            best = (cc, w, name)
    _, warp, init = best  # type: ignore[misc]

    for lv in range(levels - 1, -1, -1):
        warp = warp.copy()
        warp[:, 2] *= 2.0
        before = _score(pt[lv], pi[lv], pm[lv], warp)
        cc, w = _ecc(pt[lv], pi[lv], pm[lv], warp, 120, motion)
        if cc >= 0 and _score(pt[lv], pi[lv], pm[lv], w) >= before - 1e-4:
            warp = w
    if levels == 0:
        cc, w = _ecc(t, i, m, warp, 120, motion)
        if cc >= 0:
            warp = w
    cc = _score(t, i, m, warp)

    # Small, separated pieces (two irises) leave the affine model under-determined; when it drifts
    # into an implausible scale, redo the refinement with a rigid model from the coarse estimate.
    if motion == cv2.MOTION_AFFINE and _scale_dev(warp) > MAX_SCALE_DEV:
        rigid = best[1].copy()
        for lv in range(levels - 1, -1, -1):
            rigid[:, 2] *= 2.0
            c2, w2 = _ecc(pt[lv], pi[lv], pm[lv], rigid, 120, cv2.MOTION_EUCLIDEAN)
            if c2 >= 0:
                rigid = w2
        if levels == 0:
            c2, w2 = _ecc(t, i, m, rigid, 120, cv2.MOTION_EUCLIDEAN)
            if c2 >= 0:
                rigid = w2
        warp, cc, init = rigid, _score(t, i, m, rigid), init + "+rigid"

    # The generator keeps the framing most of the time. If moving the image does not match better
    # than leaving it where it is, keep it in place (small, sparse parts can drift otherwise).
    ident = np.eye(2, 3, dtype=np.float32)
    cc_id = _score(t, i, m, ident)
    if cc_id >= cc - IDENTITY_MARGIN:
        warp, cc, init = ident, cc_id, "identity-kept"

    # Convert crop coordinates to canvas coordinates: x_in = A (x_t - o) + b + o.
    a = warp[:, :2].astype(np.float64)
    o = np.array([x0, y0], np.float64)
    b = warp[:, 2].astype(np.float64) + o - a @ o
    full = np.hstack([a, b[:, None]]).astype(np.float32)
    sx, sy = float(np.hypot(a[0, 0], a[1, 0])), float(np.hypot(a[0, 1], a[1, 1]))
    return AlignResult(full, cc, max(abs(sx - 1), abs(sy - 1)), levels, n, init)


def apply(rgba: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    """Warp a generated RGBA canvas into base coordinates (premultiplied, transparent border)."""
    h, w = rgba.shape[:2]
    f = premultiply(rgba)
    out = cv2.warpAffine(f, matrix, (w, h), flags=cv2.INTER_CUBIC + cv2.WARP_INVERSE_MAP,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    out[..., 3] = np.clip(out[..., 3], 0, 255)
    out[..., :3] = np.minimum(np.clip(out[..., :3], 0, 255), out[..., 3:4])
    return unpremultiply(out)
