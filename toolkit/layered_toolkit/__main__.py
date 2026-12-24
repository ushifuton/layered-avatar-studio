"""Command line: python -m layered_toolkit <command> <model dir> [...]

Exit codes: 0 pass, 3 needs visual review, 2 failed check, 1 usage or spec error.
"""
from __future__ import annotations

import argparse
import json
import sys

from . import commands, intake, normalize
from .spec import Model, SpecError

STATUS_EXIT = {"pass": 0, "review": 3, "fail": 2}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="layered_toolkit")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("intake", help="stage 1: check source/base.png, write qc/intake.md and qc/intake-grid.png")
    p.add_argument("model")
    p = sub.add_parser("normalize", help="stage 1: pad base.png to 2:3 with margins (keeps base.original.png)")
    p.add_argument("model")
    p.add_argument("--canvas", help="WxH, e.g. 2200x3300 (default: smallest canvas with 4.5%% margins)")
    p.add_argument("--offset", help="X,Y position of the original in the new canvas")
    p = sub.add_parser("targets", help="list the targets AGY generates")
    p.add_argument("model")
    p = sub.add_parser("prepare", help="stage 2a: write parts/raw/<name>.input.png/.json for 🍌3")
    p.add_argument("model")
    p.add_argument("names", nargs="+")
    p = sub.add_parser("align", help="stage 2a/3: align parts/raw/<name>.gen.png, write the part, gen-mask and log")
    p.add_argument("model")
    p.add_argument("name")
    p.add_argument("--gen", help="generated image (default parts/raw/<name>.gen.png)")
    p.add_argument("--key", help="chroma-key fallback when the image has no alpha: 'auto' or #RRGGBB")
    p = sub.add_parser("status", help="stage 2/3: one row per AGY target (prepared / generated / aligned / next)")
    p.add_argument("model")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("review", help="record a visual verdict (accept/reject) on the last alignment")
    p.add_argument("model")
    p.add_argument("name")
    p.add_argument("verdict", choices=["accept", "reject"])
    p.add_argument("--note", default="")
    p = sub.add_parser("align-all", help="align every target whose .gen.png is new or changed")
    p.add_argument("model")
    p.add_argument("--force", action="store_true", help="re-align every generated target (e.g. after mask changes)")
    p.add_argument("--key", help="chroma-key fallback for images without alpha")
    p = sub.add_parser("restore", help="stage 3: put base.png colours back in the visible region")
    p.add_argument("model")
    p.add_argument("names", nargs="+")
    p = sub.add_parser("crop", help="stage 2b: cut crop_mask parts out of base.png (default: all)")
    p.add_argument("model")
    p.add_argument("ids", nargs="*")
    p = sub.add_parser("finalize", help="stage 3: restored targets -> parts/<id>.png (groups split per spec)")
    p.add_argument("model")
    p.add_argument("names", nargs="*", help="default: every target with a restored image (variants: aligned image)")
    p = sub.add_parser("make", help="stage 2b: build programmatic parts (blush, skirt_back, fx_*); default all")
    p.add_argument("model")
    p.add_argument("ids", nargs="*")
    p = sub.add_parser("extend-margins", help="stage 3: paint missing margins under front parts (G1-4)")
    p.add_argument("model")
    p.add_argument("ids", nargs="*")
    p = sub.add_parser("polish", help="stage 3: edge post-processing of finished parts (bg slivers, halo, rest-exposed generated pixels, face skin)")
    p.add_argument("model")
    p.add_argument("ids", nargs="*")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--restore-backup", action="store_true", help="put the pre-polish images back")
    p.add_argument("--skip", default="defringe",
                   help="comma-separated steps to skip: sliver,defringe,rest,face,bgexposed (default: defringe — "
                        "restore already decontaminates the rim; a second pass breaks G1-2 over other parts)")
    p = sub.add_parser("qc", help="stage 3: G1 checks -> qc/report.md, qc/rework.json, qc/contact-sheet.png")
    p.add_argument("model")
    p.add_argument("--interim", help="mark the report as interim, with this note (e.g. what is still missing)")
    p = sub.add_parser("genmask", help="recompute parts/raw/<name>.gen-mask.png from the stage-1.5 masks")
    p.add_argument("model")
    p.add_argument("name")
    args = ap.parse_args(argv)

    try:
        model = Model.load(args.model)
        if args.cmd == "intake":
            report = intake.run(model)
            print(json.dumps(intake.to_json(report), ensure_ascii=False, indent=2))
            return 0 if report.passed else 2
        if args.cmd == "normalize":
            report, _ = intake.analyze(model.load_base(), model.spec)
            canvas = tuple(int(v) for v in args.canvas.split("x")) if args.canvas else None
            offset = tuple(int(v) for v in args.offset.split(",")) if args.offset else None
            info = normalize.run(model, report.foreground_bbox, canvas, offset)  # type: ignore[arg-type]
            print(json.dumps(info, indent=2))
            return 0
        if args.cmd == "targets":
            print(json.dumps(model.generated_targets(), indent=2))
            return 0
        if args.cmd == "prepare":
            out = [commands.prepare(model, n) for n in args.names]
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "align":
            entry = commands.align(model, args.name, args.gen, args.key)
            print(json.dumps(entry, ensure_ascii=False, indent=2))
            return STATUS_EXIT[entry["status"]]
        if args.cmd == "status":
            rows = commands.status(model)
            if args.json:
                print(json.dumps(rows, indent=2))
            else:
                print(f"{'target':18s} {'opt':4s} {'prep':5s} {'gen':4s} {'align':6s} {'status':7s} {'try':4s} {'review':7s} next")
                for r in rows:
                    yn = lambda v: "yes" if v else "-"
                    print(f"{r['name']:18s} {yn(r['optional']):4s} {yn(r['prepared']):5s} {yn(r['generated']):4s} "
                          f"{yn(r['aligned']):6s} {str(r['status'] or '-'):7s} {r['attempts']:<4d} {str(r.get('verdict') or '-'):7s} {r['next']}")
            return 0
        if args.cmd == "review":
            print(json.dumps(commands.review(model, args.name, args.verdict, args.note), ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "align-all":
            out = commands.align_all(model, args.key, args.force)
            print(json.dumps([{k: e[k] for k in ("name", "status", "reasons", "next")} for e in out], ensure_ascii=False, indent=2))
            return max([STATUS_EXIT[e["status"]] for e in out] or [0])
        if args.cmd == "restore":
            print(json.dumps([commands.restore(model, n) for n in args.names], indent=2))
            return 0
        if args.cmd == "crop":
            ids = args.ids or commands.crop_targets(model)
            print(json.dumps([commands.crop(model, i) for i in ids], indent=2))
            return 0
        if args.cmd == "finalize":
            from . import stage3
            names = args.names or [r["name"] for r in commands.status(model)
                                   if r["restored"] or (r["aligned"] and model.target(r["name"]).method == "generate_variant")]
            print(json.dumps([stage3.finalize(model, n) for n in names], indent=2))
            return 0
        if args.cmd == "make":
            from . import programmatic
            ids = args.ids or programmatic.targets(model)
            print(json.dumps([programmatic.make(model, i) for i in ids], indent=2))
            return 0
        if args.cmd == "extend-margins":
            from . import stage3
            print(json.dumps(stage3.extend_margins(model, args.ids or None), indent=2))
            return 0
        if args.cmd == "polish":
            from . import polish
            if args.restore_backup:
                print(json.dumps(polish.restore_backup(model, args.ids or None), indent=2))
                return 0
            rows = polish.polish(model, args.ids or None, dry_run=args.dry_run,
                                 skip=tuple(s for s in args.skip.split(",") if s))
            print(json.dumps([r for r in rows if r.get("changedPx")], indent=2))
            return 0
        if args.cmd == "qc":
            from . import stage3
            rep = stage3.qc(model, interim=args.interim)
            for row in rep["rows"]:
                print(f"{row['check']}: {'OK' if row['ok'] else 'NG'}{' (review)' if row.get('review') else ''}  {row['detail']}")
            return 0 if all(r["ok"] for r in rep["rows"]) else 2
        if args.cmd == "genmask":
            print(json.dumps(commands.genmask(model, args.name), ensure_ascii=False, indent=2))
            return 0
    except SpecError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
