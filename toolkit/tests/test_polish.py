"""polish: background slivers go, the rest pose stays (unmixing is exact), backups are kept."""
from __future__ import annotations

import numpy as np

from layered_toolkit import polish
from layered_toolkit.canvas import read_rgba, write_png
from layered_toolkit.spec import Model

from conftest import GRAY, H, W, Z


def _rest(model: Model, ids: list[str]) -> np.ndarray:
    out = np.zeros((H, W, 3), np.float32)
    out[:] = GRAY
    for k in sorted(ids, key=lambda n: Z[n]):
        im = read_rgba(model.root / "parts" / f"{k}.png").astype(np.float32)
        a = im[..., 3:4] / 255.0
        out = im[..., :3] * a + out * (1 - a)
    return out


def test_polish_removes_bg_sliver_and_keeps_rest_pose(model_dir, layers):
    hair = layers["hair_back"].copy()
    # a background-coloured strip baked into the hair, outside the hair silhouette
    hair[300:360, 430:434, :3] = GRAY
    hair[300:360, 430:434, 3] = 255
    layers = {**layers, "hair_back": hair}
    for k, im in layers.items():
        write_png(model_dir / "parts" / f"{k}.png", im)
    model = Model.load(model_dir)
    ids = list(layers)
    before = _rest(model, ids)

    rows = {r["id"]: r for r in polish.polish(model)}

    after_hair = read_rgba(model_dir / "parts" / "hair_back.png")
    assert (after_hair[300:360, 430:434, 3] == 0).all()
    assert rows["hair_back"]["bgSliverPx"] >= 200
    # The rest pose must not change where the drawing is not background.
    after = _rest(model, ids)
    base = read_rgba(model_dir / "source" / "base.png")[..., :3].astype(np.float32)
    drawn = np.abs(base - np.array(GRAY)).max(axis=2) > 8
    assert np.abs(after - before)[drawn].max() <= 3
    # originals are kept for --restore-backup
    assert (model_dir / "parts" / "raw" / "polish-backup" / "hair_back.png").is_file()
    polish.restore_backup(model)
    assert (read_rgba(model_dir / "parts" / "hair_back.png")[300:360, 430:434, 3] == 255).all()
