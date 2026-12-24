# flandre 仕様書（工程2・rig2 帽子あり構成・44 エントリ）

フランドール・スカーレットの多層 Live2D モデル仕様。共通の `schemaVersion: 3` スキーマおよび工程流儀を踏襲しつつ、Nano Banana 3（🍌3）の **Layer Decomposition 方式**で抽出した帽子あり構成のパーツ（ベース 14 点＋表情差分 6 点＋頭部回転キーフォーム 16 点、グループ 8 点を含む計 44 エントリ）を単一キャンバス（2496×1664）へ正規化した構成を定義する。

> **構成方針の履歴注記**: 一時的に実施した「v2.0 帽子なしベース化＋帽子着脱 addon＋大リボン別パーツ化」は本人の決定により**取りやめ・rig2 時点（2026-12-21 00:24）の帽子あり構成へ復元済み**（詳細は §5 および `handoff/restore-hat-agy.md`）。

- **置き場所**: `models/flandre/`
- **機械可読の部品表**: `spec/parts.json`。**`parts.json` は手で直さない**。`spec/gen-parts.mjs` または `spec/measure.json`・`spec/turn-measure.json` を直してから、リポジトリのルートで次を実行して作り直す:
  ```bash
  node models/flandre/spec/gen-parts.mjs models/flandre/spec/parts.json
  ```
- **正規化スクリプト**:
  - 初期正規化（ベース 14 点＋表情差分 6 点）: `spec/normalize-parts.py`
  - 頭部回転キーフォーム正規化（turnL / turnR 16 点＋`spec/turn-measure.json` 計測）: `spec/normalize-turn-parts.py`
- **関連メモ・報告**: `handoff/f-parts-memo.md`、`handoff/assembly-agy-report.md`、`handoff/torso-cleanup-report.md`、`handoff/rig2-cc-report.md`、`handoff/restore-hat-agy.md`

---

## 1. キャンバスと座標配置

| 項目 | 値 |
|---|---|
| 原画（元アセット） | Neo asset `a206aa262e38427b9b263457e5d2518f`（2900×2015）→ `source/base.original.png` に無加工で保持 |
| 正規化キャンバス | **2496×1664**（アスペクト比 **3:2**）。`source/base.png` に F1 全層合成（`decomp-f1` p01..p04）を置き、`source/normalize.json` に変換情報を記録 |
| Canvas A（全体） | `decomp-f1`（2496×1664）→ スケール `1.0`、配置 `(0, 0)` |
| Canvas B（頭部 ROI） | `decomp-f2`・`decomp-f3`・`decomp-vclosed`・`decomp-vhalf`・`decomp-vopen`・`decomp-turnL`・`decomp-turnL-hatfix`・`decomp-turnR`（2048×2048）→ `1100/2048` 縮小（Lanczos）、配置 `(700, 0)` |
| Canvas C（胴体 ROI） | `decomp-f6`（2048×2048）→ `1100/2048` 縮小（Lanczos）、配置 `(725, 564)` |
| アルファ処理 | 全パーツを RGBA PNG に統一（`background` は RGB→RGBA 不透明化）。生成由来の極薄ノイズ（`alpha < 16`）を 0 クリアして `pack-model` のクロップ矩形をタイトに保つ |

---

## 2. パーツ一覧と重ね順（back-to-front）

`zIndex` は奥から手前へ 10 刻みを基本とし、表情差分と頭部回転キーフォーム（`z = 正面 + 1`）をその直近に配置する。グループ 8 点（`zIndex: null`）＋描画パーツ 36 点＝計 **44 エントリ**。

### 本番ベース 14 点（帽子あり標準、`defaultVisible: true`）

| # | id | zIndex | role | 親グループ | 元素材・生成元 | 備考 |
|---|---|---|---|---|---|---|
| 1 | `background` | 0 | `background` | `root` | `decomp-f1/layer_p01.png` | RGB→RGBA。`optional: true`（OBS 透過配信時は非表示） |
| 2 | `wing_left` | 10 | `accessory` | `wings_group` | `decomp-f1/layer_p02.png` | 向かって左の翼（枝＋クリスタル） |
| 3 | `wing_right` | 20 | `accessory` | `wings_group` | `decomp-f1/layer_p03.png` | 向かって右の翼（枝＋クリスタル） |
| 4 | `torso` | 30 | `torso` | `body_group` | `decomp-f6/layer_p02.png` | 上半身ユニット（肌・ブラウス・フリル襟・ベスト）。翼端除去＋P0 上縁クリーンアップ済み |
| 5 | `skirt` | 40 | `cloth_physics` | `body_group` | `decomp-f6/layer_p03.png` | 赤スカート＋白フリル裾＋ウエスト帯 |
| 6 | `necktie` | 50 | `accessory` | `body_group` | `decomp-f6/layer_p04.png` | 黄色ネクタイ |
| 7 | `hair_back` | 60 | `hair_back` | `head_group` | `decomp-f3/layer_p02.png` | 後ろ髪 |
| 8 | `face_base` | 70 | `head_base` | `face_group` | `decomp-f2/layer_p02.png` | 顔素体＋耳＋首一体（首分離なし。顎下はリグの `neckFade` で胴体追従） |
| 9 | `hair_side` | 80 | `hair_side` | `face_group` | `decomp-f3/layer_p03.png` | 左右横髪＋右サイドポニー一体 |
| 10 | `eyes` | 90 | `face_detail` | `eyes_group` | `decomp-f2/layer_p03.png` | 通常目（左右一体） |
| 11 | `brows` | 100 | `brow` | `face_group` | `decomp-f2/layer_p04.png` | 既定の眉（左右一体）。表情差分切替時も既定で使用 |
| 12 | `mouth` | 110 | `mouth_line` | `mouth_group` | `decomp-f2/layer_p05.png` | 通常口（閉じた微笑み） |
| 13 | `bangs` | 120 | `hair_front` | `face_group` | `decomp-f3/layer_p04.png` | 前髪（`dy = 0`、帽子下頭頂クラウン補完済み） |
| 14 | `hat` | 130 | `accessory` | `hat_group` | `decomp-f3/layer_p05.png` | 白モブキャップ＋右赤リボン一体。通常パーツ（`defaultVisible: true`） |

### 表情差分 6 点（`defaultVisible: false`, `role: "variant"`）

| id | zIndex | variantOf | 元ファイル | optional | 差し替えルール |
|---|---|---|---|---|---|
| `eyes_closed` | 92 | `eyes` | `decomp-vclosed/layer_p03.png` | false | `eyes` と差し替え（`face_base` と `brows` はそのまま） |
| `eyes_half` | 94 | `eyes` | `decomp-vhalf/layer_p03.png` | false | `eyes` と差し替え（`face_base` と `brows` はそのまま） |
| `mouth_open` | 112 | `mouth` | `decomp-vopen/layer_p05.png` | false | `mouth` と差し替え（`face_base` と `brows` はそのまま） |
| `brows_closed` | 102 | `brows` | `decomp-vclosed/layer_p04.png` | true | 予備登録（既定の眉は `brows` を使用） |
| `brows_half` | 104 | `brows` | `decomp-vhalf/layer_p04.png` | true | 予備登録（既定の眉は `brows` を使用） |
| `brows_open` | 106 | `brows` | `decomp-vopen/layer_p04.png` | true | 予備登録（既定の眉は `brows` を使用） |

### 頭部回転キーフォーム 16 点（`defaultVisible: false`, `role: "turn_key"`）

頭部 8 層（`hair_back`, `face_base`, `hair_side`, `eyes`, `brows`, `mouth`, `bangs`, `hat`）それぞれに左向き（`*_tL`, `angleX < 0`）と右向き（`*_tR`, `angleX > 0`）を登録。`zIndex` は各正面層の `z + 1`（`61, 71, 81, 91, 101, 111, 121, 131`）。

- `*_tL`（8 点、`extractGroup: "decomp_turnL"`）: `decomp-turnL/{face_p02..p05, hair_p02..p04}` および `decomp-turnL-hatfix/hair_p05`（欠陥ありの `decomp-turnL/hair_p05` は不使用）。
- `*_tR`（8 点、`extractGroup: "decomp_turnR"`）: `decomp-turnR/{face_p02..p05, hair_p02..p05}`。
- 各層の重心変位は `spec/turn-measure.json` に計測され、`gen-parts.mjs` により `parts.json` の `turnKeyforms` へ取り込まれる。

### 構成外アーカイブ（削除せずファイル保持）

- 取りやめた v2.0 帽子なしベース化・大リボン別パーツ化の生成ファイル（`parts.json` の有効構成から除外、ファイルはディスクに保持）:
  - `parts/neck.png`, `parts/hair_side_L.png`, `parts/hair_side_R.png`, `parts/hair_ponytail.png`, `parts/ponytail_ribbon.png`, `parts/hat_cap.png`, `parts/hat_ribbon.png`
  - `spec/assemble-hatless-parts.py`, `spec/fix-ponytail-and-ribbon.py`
  - `parts/raw/hatless-fix/`
- `parts/backup/`: rig2 時点の本番パーツ退避 5 点（`bangs.png`, `face_base.png`, `hair_back.png`, `hair_side.png`, `hat.png`）、P0 清掃前 `torso-before-p0.png`、v2.0 途中退避 `hair_ponytail-before-*.png`

---

## 3. 主要補正とリグ連携の前提（rig2 時点）

1. **前髪クラウン補完（`bangs`）**:
   - `bangs` 本体は `dy = 0` に維持し、上端輪郭より上側のみ帽子下の頭頂髪を背面補完して額の肌帯を解消（`spec/normalize-parts.py`）。
2. **`torso` クリーンアップ（P0）**:
   - `decomp-f6` に写り込んでいた左右翼端をマスク除去し、さらに P0 清掃（`handoff/torso-cleanup-report.md`）で首元・上縁の余剰暗色を除去して首傾げ・上向き可動域を確保。
3. **頭部回転キーフォーム（rig2）**:
   - `src/engine/autorig-swap.ts` は `turn_key` 16 層と `turnKeyforms` を用いて、正面層と左右の角度差分層を歩み寄り warp＋短区間クロスフェード（`|a| = 13..19`）で切り替える。
   - 振り向き中の表情差分（閉じ目・半目・口開け）は正面差分層を warp で回して表示する。

---

## 4. パラメータとロールの規約

- パラメータ id はスタジオ共通仕様（`src/engine/params.ts`）と共通（`angleX/Y/Z`, `bodyAngleX/Y/Z`, `bodyY`, `breath`, `weightShift`, `eyeLOpen/ROpen`, `eyeSmile`, `gazeX/Y`, `browY/Angle/Form`, `mouthOpen/Form`, `hairFront/SideL/SideR/Back`, `skirtSway`, `bowSway`, `hatSway`）。
- `role` は標準のパーツロールに加え、背景レイヤー用に `background`、頭部回転キーフォーム用に `turn_key` を使用する。

---

## 5. 変更履歴

| 日付 | 版・節目 | 内容 |
|---|---|---|
| 2026-12-20 | v1.0（工程2 初版） | Layer Decomposition 方式でベース 14 点＋表情差分 6 点＋グループ 8 点＝計 28 エントリを正規化（`handoff/assembly-agy-report.md`）。 |
| 2026-12-20 | P0 清掃 | `torso.png` 上縁の余剰画素を清掃（`handoff/torso-cleanup-report.md`）。 |
| 2026-12-21 00:24 | **rig2（44 エントリ）** | 頭部回転キーフォーム `*_tL` / `*_tR` 16 点と `turnKeyforms`（`spec/turn-measure.json`）を追加（計 44 エントリ、描画 36 パーツ、`handoff/rig2-cc-report.md`）。 |
| 2026-12-21 18:46–19:20 | ~~v2.0（帽子なしベース化＋大リボン別パーツ化）~~ | **【取りやめ・復元済み】** 帽子を addon 化し首分離・横髪 L/R・ポニー・大リボン分割・turn 層除外を実施（`handoff/hatless-assembly-agy.md`、`handoff/hatless-ponytail-fix-agy.md`）。本人の決定により帽子なし方向を取りやめ。 |
| 2026-12-21 19:50 | **rig2 構成へ復元** | `parts/backup/` から rig2 時点の本番パーツを戻し、`gen-parts.mjs`・`parts.json`（44 エントリ）・`SPEC.md`・`autorig-swap.ts`・`flandre-rig.test.ts` を帽子あり rig2 構成へ復元。v2.0 追加ファイルは削除せずアーカイブ保持（`handoff/restore-hat-agy.md`）。 |
| 2026-12-23 | **目の上の線** | `eyelid_lines`（z 74、role `skin_line`、`face_group`）を追加。`handoff/eyelid_lines.png` から `spec/derive-eyelid-lines.py` で作る。生成なし（`handoff/eyelid-cc-report.md`）。 |
| 2026-12-23 | **キャンバス拡張 2496×1872** | 上に 208px 追加し、帽子のてっぺんとリボンの先を補完。全パーツと座標が 208px 下へ移動（この文書の座標・寸法のうち 1664 のものは拡張前の値）。`spec/extend-canvas.py`、基準画像は `source/base-1872.png`（`handoff/outpaint-cc-report.md`）。 |
| 2026-12-23 | **小物3つ（trio）** | 閉じ口・怒り眉 `mouth_flat`（z 115）/ `mouth_smirk`（z 116）/ `brows_angry`（z 107）を `spec/normalize-trio-parts.py` で追加。`eyes_iris` から瞳の光 `eyes_highlight`（z 87）を分け、半目・ジト目用の光消し `eyes_half_void`（z 97）/ `eyes_jito_void`（z 98、role `void_patch`）を追加（`spec/derive-iris-parts.py`）。翼の光 `wing_left_glow`（z 12）/ `wing_right_glow`（z 22、role `glow`、`blend: "add"`）、頬 `blush_strong`（z 75）、顔の影 `face_gloom`（z 76、`blend: "multiply"`、ともに role `face_overlay`）を `spec/derive-overlays.py` で作成。パーツの `blend` は `add` / `multiply`、無ければ通常。追加パラメータは `exp:angry` / `exp:flat` / `exp:smirk` / `exp:void` / `exp:gloom` / `voice` / `wingGlow` / `eyeShine#1`（`handoff/trio-cc-report.md`）。 |
| 2026-12-23 | **涙目・汗（tear-sweat）** | 涙目 `eyes_teary`（z 91、role `variant`、`exp:teary`。開いた目の代わりに出し、半目・閉じ目・笑い目は共通）と、表情に属さない汗 `sweat_big`（z 125、`sweatBig`）/ `sweat_small`（z 126、`sweatSmall`、ともに role `face_overlay`、`face_group`）を `spec/normalize-tear-sweat-parts.py` で追加。待機の表情に `smirk` / `flat` を追加（`handoff/tear-sweat-cc-report.md`）。 |
| 2026-12-23 | **顎の横の髪の切れ目（hair-fix）** | `hair_back` の内側の髪が襟の線で切れていたため、続きを `hair_under`（z 26、role `hair_under`、`hair_back` と同じ動き）として追加。`hair_back` の襟際 9px は `torso` へ移した（右の毛の隙間のまわりは除く）。`spec/derive-hair-under.py`、生成なし（`handoff/hair-fix-cc-report.md`）。 |
| 2026-12-23 | **はねぱた（flutter）** | 羽だけを上下させるパラメータ `wingFlap`（−1〜1、＋で上、±10°）とモーション `flutter`（1.8 秒・3 回）を追加。待機の `smile` に 30% の確率で重ねる（`accent`。喋り中は出さない）。既存の数値は変更なし（`handoff/flutter-cc-report.md`）。 |
