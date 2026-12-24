"""Reading models/<name>/spec/parts.json and resolving extraction targets."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from .canvas import read_rgba

ALIGN_MODES = ("ecc", "ecc_edge", "variant_anchor", "identity")


class SpecError(Exception):
    """The spec or the model folder is missing something a command needs."""


@dataclass
class Target:
    """One extraction: an extract group or a stand-alone part."""
    name: str
    kind: str  # "group" or "part"
    members: list[str]
    method: str
    owner: str | None
    roi: str
    desc: str | None
    hidden: list[str]
    align: str
    max_gen_ratio: float
    cc_min: float
    review: bool
    cut: str | None = None
    depends_on: list[str] = field(default_factory=list)


@dataclass
class Model:
    root: Path
    spec: dict

    @classmethod
    def load(cls, root: str | Path) -> "Model":
        root = Path(root)
        path = root / "spec" / "parts.json"
        if not path.is_file():
            raise SpecError(f"{path} not found")
        return cls(root, json.loads(path.read_text(encoding="utf-8")))

    # ---- paths -------------------------------------------------------------
    @property
    def base_path(self) -> Path:
        return self.root / self.spec["canvas"].get("source", "source/base.png")

    @property
    def raw_dir(self) -> Path:
        return self.root / "parts" / "raw"

    @property
    def qc_dir(self) -> Path:
        return self.root / "qc"

    @property
    def masks_dir(self) -> Path:
        return self.root / "spec" / "masks"

    def visible_mask_path(self, part_id: str) -> Path:
        return self.masks_dir / "visible" / f"{part_id}.png"

    def load_base(self):
        if not self.base_path.is_file():
            raise SpecError(f"{self.base_path} not found (stage 1 has not delivered base.png)")
        return read_rgba(self.base_path)

    # ---- lookups -----------------------------------------------------------
    @property
    def parts(self) -> dict[str, dict]:
        return {p["id"]: p for p in self.spec["parts"]}

    @property
    def groups(self) -> dict[str, dict]:
        return self.spec.get("extractGroups", {})

    def z(self, part_id: str) -> int | None:
        return self.parts[part_id].get("zIndex")

    def roi_rect(self, roi: str, size: tuple[int, int]) -> tuple[int, int, int, int]:
        """[x, y, w, h] of a named ROI in canvas pixels; "full" is the whole canvas."""
        w, h = size
        if roi == "full":
            return (0, 0, w, h)
        rect = self.spec["canvas"].get("rois", {}).get(roi)
        if rect is None:
            raise SpecError(f"ROI '{roi}' is not measured yet; fill spec/measure.json and regenerate parts.json")
        x, y, rw, rh = (int(round(v)) for v in rect)
        return (x, y, rw, rh)

    def cc_min(self, align: str, override: float | None) -> float:
        if override is not None:
            return float(override)
        return float(self.spec.get("align", {}).get("ccMin", {}).get(align, 0.9))

    @property
    def max_scale_deviation(self) -> float:
        return float(self.spec.get("align", {}).get("maxScaleDeviation", 0.03))

    @property
    def max_attempts(self) -> int:
        return int(self.spec.get("align", {}).get("maxAttempts", 2))

    @property
    def gen_aspects(self) -> list[str]:
        return list(self.spec["canvas"].get("genAspects", ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"]))

    @property
    def fill_color(self) -> tuple[int, int, int]:
        hexcolor = self.spec["canvas"].get("fallbackBackground", "#808080").lstrip("#")
        return tuple(int(hexcolor[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]

    def target(self, name: str) -> Target:
        """Resolve an extract group or a stand-alone part into a Target."""
        if name in self.groups:
            g = self.groups[name]
            return Target(
                name=name, kind="group", members=list(g["members"]), method=g["method"], owner=g.get("owner"),
                roi=g.get("roi", "full"), desc=g.get("desc"), hidden=list(g.get("hidden", [])), align=g["align"],
                max_gen_ratio=float(g.get("maxGenRatio", 1.0)), cc_min=self.cc_min(g["align"], g.get("ccMin")),
                review=bool(g.get("review", False)), cut=g.get("cut"),
            )
        part = self.parts.get(name)
        if part is None:
            raise SpecError(f"'{name}' is neither an extract group nor a part")
        ex = part["extract"]
        if ex.get("extractGroup"):
            raise SpecError(f"'{name}' is extracted as part of group '{ex['extractGroup']}'; use the group name")
        align = ex.get("align", "none")
        return Target(
            name=name, kind="part", members=[name], method=ex["method"], owner=ex.get("owner"),
            roi=ex.get("roi", "full"), desc=ex.get("desc"), hidden=list(ex.get("hidden", [])), align=align,
            max_gen_ratio=float(ex.get("maxGenRatio", 1.0)), cc_min=self.cc_min(align, ex.get("ccMin")),
            review=bool(ex.get("review", False)), depends_on=list(ex.get("dependsOn", [])),
        )

    def generated_targets(self) -> list[str]:
        """Every target that AGY generates with 🍌3 (groups plus stand-alone parts)."""
        names = [k for k, g in self.groups.items() if g.get("owner") == "agy"]
        for p in self.spec["parts"]:
            ex = p.get("extract", {})
            if ex.get("owner") == "agy" and not ex.get("extractGroup"):
                names.append(p["id"])
        return names
