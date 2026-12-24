# toolkit — パーツ分離の受け入れ・位置合わせ・gen-mask

工程1（原画の受け入れ）と工程2（🍌3 での抽出の前後）で使う Python のツール。still-motion-studio の `decomposer.py` を変更する代わりに、ここで作る。仕様は `models/<name>/spec/SPEC.md` の §2・§5.4・§7。

**画像生成サービスとは通信しない。** 🍌3 を呼ぶのは AGY で、このツールはローカルのファイルだけを読み書きする。

## 準備

Python 3.10 以上と uv。リポジトリのルートで:

```sh
uv run --project toolkit layered-toolkit --help
```

初回は依存パッケージ（numpy・opencv-python-headless・pillow）が `toolkit/.venv` に入る。

## コマンド

| コマンド | 工程 | 内容 | 終了コード |
|---|---|---|---|
| `intake <model>` | 1 | base.png の寸法・比率・背景・余白を調べ、`qc/intake.md`（目で確認する項目のチェックリスト付き）と、座標を測るための目盛り付き画像 `qc/intake-grid.png` を書く。`spec/measure.json` が無ければひな形を作る | 0 合格 / 2 不合格 |
| `normalize <model> [--canvas WxH --offset X,Y]` | 1 | 縦横比が 2:3 でない・余白が足りない原画に、背景を足して直す。元の画像は `source/base.original.png`、位置は `source/normalize.json` に残る。足す部分は、端から少し内側の背景の中央値から作る（端の行の汚れを引き延ばさない） | 0 |
| `targets <model>` | 2a | AGY が🍌3で作る対象（まとめて抽出する組と単独のパーツ）の一覧 | 0 |
| `prepare <model> <名前>...` | 2a | ROI を🍌3の縦横比まで広げて切り出し、`parts/raw/<名前>.input.png` と `.input.json`（範囲・縦横比・プロンプト）を書く | 0 |
| `align <model> <名前> [--gen PATH] [--key auto\|#RRGGBB]` | 2a・3 | `parts/raw/<名前>.gen.png` を元に戻して位置を合わせ、`<名前>.png`・`.gen-mask.png`（差分は `.diff.png` も）を書き、`extract-log.json` に記録する | 0 pass / 3 review / 2 fail |
| `status <model> [--json]` | 2・3 | 生成対象ごとに、入力の用意・生成・位置合わせの有無、最後の判定、試行回数（生成画像の数）、次にやることを一覧にする | 0 |
| `review <model> <名前> accept\|reject [--note ...]` | 2a・3 | 人の目視判断を `extract-log.json` に記録する。`status` の「次にやること」に反映される。新しい生成画像が届くと無効になる | 0 |
| `align-all <model> [--force] [--key ...]` | 2a・3 | 新しく届いた（または差し替えられた）`.gen.png` をまとめて位置合わせする。`--force` はマスクを直したあとの全件やり直し | 最も悪い判定 |
| `restore <model> <名前>...` | 3 | 位置を合わせたパーツを整える: ほぼ透明なもや（アルファ < 16）を消す。輪郭の外のはみ出しを切る（輪郭の縁は背景の上だけ残す）。補完した部分の色を、継ぎ目で元絵に合わせる（全体の明るさ・色の補正と、継ぎ目付近の局所補正）。見えている範囲を元絵の色に戻して穴を埋める。背景に接する外周は、背景色の混じりを取り除いて透明度にする → `<名前>.restored.png` | 0 |
| `crop <model> [id...]` | 2b | `crop_mask` のパーツ（鼻・口の線・ハイライト・下まぶた）を元絵からマスクで切り抜いて `parts/<id>.png` に書く | 0 |
| `finalize <model> [名前...]` | 3 | 整えた画像を `parts/<id>.png` に書き出す。組は `split` の決まりで分ける（`mask`: 描いた分割マスクか一番近いメンバーの可視範囲、`joint`: 一番近い骨、`left_right`: 顔の中心線、`hue+mask`: 肌色とそれ以外、差分は `cut`）。メンバーどうしの `marginUnder` ののりしろを足す。`hue+mask` ののりしろは、そのメンバー自身の画素から塗り広げる | 0 |
| `make <model> [id...]` | 2b | コードで作るパーツ（`blush`・`skirt_back`・`fx_sweat`・`fx_anger`）を作る。位置は測ったアンカーと ROI から決める | 0 |
| `extend-margins <model> [id...]` | 3 | G1-4 ののりしろが足りないパーツを、内側の一番近い色を延ばして補う | 0 |
| `polish <model> [id...] [--dry-run] [--skip 手順,...] [--restore-backup]` | 3 | 仕上げた `parts/<id>.png` の縁の後処理（`extend-margins` のあと、`qc` の前）: 元絵で背景が見えている所の背景色の切れ端と、その下に見えてしまう補完画素を消す／休んだ姿勢で表に出ている補完画素を元絵の色に戻す／`head_base` の目・眉・口の下の肌を周りの肌色から塗り直す／上まぶたを元絵で見えている範囲に絞る／外周の縁を「自分の色×被覆率＋真下の色」に分けて被覆率をアルファにする（休んだ姿勢は変わらない）。元の画像は `parts/raw/polish-backup/` に 1 回だけ残す。肌のパーツで隠れている所の細い線（スカートの裾・前髪の線の残り）も周りの肌で埋める。手順は `sliver,defringe,rest,face,lidtrim,lines,bgexposed,unmix`（`defringe` は restore と二重になるので既定で飛ばす） | 0 |
| `qc <model>` | 3 | G1-1〜6 を判定し、`qc/report.md`・`qc/rework.json`・`qc/contact-sheet.png` を書く | 0 合格 / 2 不合格 |
| `genmask <model> <名前>` | 3 | 工程1.5 のマスクを直したあとに gen-mask を作り直す | 0 |

`<model>` は `models/flandre` のようなモデルのフォルダ。

## 工程2a の流れ（AGY 向け）

```sh
uv run --project toolkit layered-toolkit targets models/<model>
uv run --project toolkit layered-toolkit prepare models/<model> bangs_all
#   → parts/raw/bangs_all.input.png と .input.json ができる
#   AGY: input.png と input.json の "prompt" を🍌3に渡し、出力を
#        parts/raw/bangs_all.gen.png にそのまま保存する（拡大縮小・切り抜き・背景除去はしない）
uv run --project toolkit layered-toolkit align models/<model> bangs_all
#   → pass: 次へ / review: 目で確認 / fail: "next" の指示（再生成か手動）に従う
```

透明の無い画像が返ってきたときは `fail`（`no-alpha`）になる。1回目は再生成し、2回目も同じなら `--key auto` を付けて `align` し直し、白い衣装に穴が無いかを目で確認する。

`prepare` は `generate_hidden` の対象について、`parts/raw/<名前>.ref.png`（その対象の範囲だけを明るく、ほかを暗くした参照画像）も書く。髪の房どうしのように、線が無くて境目が約束事になっている所を🍌3 に伝えるためのもの。

判定のしくみ（実データで調整済み）: cc が合格ラインを満たせば pass。0.05 以内で下回れば review。それより低くても、cc ≥ 0.70 で、見えている範囲の 90% 以上を覆っていれば review（生成は陰影を描き直すので、正しい位置でも cc が下がる）。それ以外は fail。はみ出しと穴は `restore` で直せるので、判定の理由に書くだけにする。試行回数は生成画像の中身で数えるので、同じ画像を位置合わせし直しても増えない。

## 位置合わせのしくみ

| | decomposer.py | toolkit |
|---|---|---|
| 比べる範囲 | アルファ > 128 の全体（補完した画素も比べてしまう） | 元絵で見えている範囲と、その外側で背景が見えている細い帯だけ。手前のパーツに隠れた所と、後ろのパーツが見えている所は比べない |
| 初期値 | 無し（ズレが大きいと収束しない） | 粗い解像度で平行移動を総当たり（最大 64px）→ 細かい解像度へ順に詰める |
| 変換 | アフィン変換 | `ecc`: アフィン変換。`ecc_edge`: 輪郭の強さの画像で、回転と平行移動だけ（細い線は拡大縮小と平行移動を区別できないため） |
| 小さいパーツ | 400px 未満は位置合わせをしない | ROI で処理する。200px 未満なら `fail` にして、周りの絵ごと生成する方式か手動に回す |
| 合格ライン | cc > 0.65、拡大縮小 ±8% | cc ≥ 0.90（`ecc_edge` は 0.85、白目・上まぶた・眉は 0.75 で必ず目視）、拡大縮小 ±3% |
| 差分 | 単体の透過 PNG | 顔ごと生成し、変わらない部分で位置を合わせてから差を取る |
| 記録 | 無し | gen-mask・はみ出し・穴・生成した画素の割合と、extract-log |

細かい定義は SPEC §5.4。

## テスト

```sh
cd toolkit
uv run --group dev pytest -q
```

512×768 の合成キャラクター（セル塗り風。後ろ髪・白い胴体・頭・目・眉・前髪の層があり、隠れた部分も含めて正解が分かっている）で、受け入れチェック、ROI の切り出しと書き戻し、ズレと拡大縮小の回復、細いパーツ、表情差分、gen-mask、はみ出し、透明が無いときのクロマキー、試行回数による次の指示を確かめる。

## まだ無いもの

- 分割の境目を描いたマスク（`spec/masks/split/`）。今は一番近いメンバーで分けている
- G1-7（絵としての一貫性）は人が一覧画像で見る
