"""Effect overlays of flandre (trio, 2026-12-23), computed from her own parts. Deterministic, no generation.

  parts/wing_left_glow.png, wing_right_glow.png  add       light of the crystals: their own colour plus a halo around them
  parts/face_gloom.png                           multiply  bluish shade from the forehead down to the eyes
  parts/blush_strong.png                         normal    the blush painted on face_base, stronger
Their strength is set by the rig; the images are drawn at full strength.

Run from the repo root:
  uv run --no-project --with numpy --with pillow --with opencv-python-headless python models/flandre/spec/derive-overlays.py
"""
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
TOP = 208  # rows added at the top of the canvas; the coordinates below are those of the 2496x1872 canvas


def load(name):
    return np.array(Image.open(ROOT / 'parts' / f'{name}.png').convert('RGBA')).astype(np.float32)


def save(name, rgb, a):
    out = np.dstack([rgb.clip(0, 255), (a * 255).clip(0, 255)]).round().astype(np.uint8)
    out[out[..., 3] < 2] = 0
    Image.fromarray(out).save(ROOT / 'parts' / f'{name}.png')
    ys, xs = np.nonzero(out[..., 3]); print(name, [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())])


def smooth(t):
    t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)


def wing_glow(side):
    im = load(f'wing_{side}'); rgb, A = im[..., :3], im[..., 3] / 255
    chroma = rgb.max(-1) - rgb.min(-1)
    m = ((chroma > 95) & (A > 0.9)).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13)))  # facets of white and shade
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))   # reflections on the branch
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    m = np.isin(lab, [i for i in range(1, n) if st[i, 4] > 1200]).astype(np.float32) * A
    # one light colour per place: the saturated pixels around it, brought to full brightness
    w = m * (chroma / 255) ** 2
    near = cv2.GaussianBlur(rgb * w[..., None], (0, 0), 16) / (cv2.GaussianBlur(w, (0, 0), 16)[..., None] + 1e-4)
    hue = near / np.maximum(near.max(-1, keepdims=True), 1) * 255
    hue = 0.72 * hue + 0.28 * 255  # towards white, or the blue ones, whose blue is full already, would not get brighter
    halo = np.maximum(cv2.GaussianBlur(m, (0, 0), 14), 0.7 * cv2.GaussianBlur(m, (0, 0), 34)) * 0.95
    core = cv2.GaussianBlur(m, (0, 0), 2) * (0.55 + 0.45 * (rgb.max(-1) / 255))  # facets that are bright glow more
    save(f'wing_{side}_glow', hue, np.maximum(halo, core))


def gloom():
    f = load('face_base'); A = f[..., 3] / 255; h, w = A.shape
    y = np.arange(h)[:, None].astype(np.float32); x = np.arange(w)[None].astype(np.float32)
    down = 1 - smooth((y - 590) / 185)                         # full above the brows, gone at the height of the nose
    down = down * (0.86 + 0.14 * smooth(np.abs(x - 1247) / 190))  # a little deeper at the temples
    neck = 1 - smooth((y - 780) / 30)
    a = down * neck * A * np.ones((1, w), np.float32)
    save('face_gloom', np.broadcast_to(np.array([112, 116, 186], np.float32), f[..., :3].shape), a)


def blush():
    f = load('face_base'); rgb = f[..., :3]; h, w = f.shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    a = np.zeros((h, w), np.float32)
    for cx, cy, tilt in ((1135, 731, 0.10), (1352, 725, -0.10)):  # middle of the painted blush of each cheek
        dx, dy = x - cx, y - cy - (x - cx) * tilt
        a = np.maximum(a, 1 - smooth(np.hypot(dx / 58, dy / 27) / 1.2))
    # the drawing's own fine strokes, brought out: where the skin is redder than right around it
    red = rgb[..., 0] - rgb[..., 1]; fine = cv2.GaussianBlur(red, (0, 0), 0.8) - cv2.GaussianBlur(red, (0, 0), 4)
    skin = cv2.GaussianBlur(((f[..., 3] > 250) & (rgb.min(-1) > 150)).astype(np.float32), (0, 0), 2)
    save('blush_strong', np.broadcast_to(np.array([245, 118, 108], np.float32), rgb.shape), a * skin * (0.42 + (fine * 0.05).clip(-0.12, 0.2)))


if __name__ == '__main__':
    for s in ('left', 'right'):
        wing_glow(s)
    gloom(); blush()
