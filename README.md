# Layered Avatar Studio

1枚の立ち絵を多層パーツに分離し、WebGL2 レンダラ・デフォーマ・揺れ物理・表情切替・連続口パク・待機モーション・OBS 透過出力までをローカル完結で動かすアバタースタジオです（Cubism Editor 不要）。

本プロジェクトは [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio)（MIT License, Copyright (c) 2026 Yuki Shindo）を土台として派生しています（詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照）。

サンプルモデルとして **フランドール・スカーレット**（`models/flandre/`、GitHub Release の zip にて別枠配布）を想定しています。

## 主な特徴

- **多層 WebGL2 レンダラ & 自動リグ**: `parts.json` と切り詰め済みパーツ PNG からワープ／回転デフォーマ、キーフォーム補間、頭部回転キーフォーム（`turn_key`）、揺れ物理を自動構築。
- **待機・ドラッグ・表情操作**: 呼吸・まばたき・視線・ポインター追従・プリセット表情＆モーションをブラウザ上でリアルタイムに制御。
- **透過出力（OBS 対応）**: 背景抜き・操作パネル非表示の URL パラメータで、そのまま OBS のブラウザソースへ組み込み可能。
- **喋る連携（ローカル環境向け）**: `models/<name>/talk/inbox` に音声（`.wav`）と母音タイムライン（`.vowels.json`）／表情キュー（`.json`）を置くことで、複数ページ間の重複再生を抑えつつ口パク・発声連動が可能。
- **パーツ分離ツールキット**: Python + `uv` ベースの `toolkit/` と Gemini API 補助スクリプト `tools/gemini-gen.py` で独自モデルの制作にも対応。

---

## クイックスタート

利用スタイルに合わせて 2 つの入り口を用意しています。

### A. 環境構築なしで試す（GitHub Pages 版・準備中）

Node.js や Git を入れずに、GitHub Pages のビルド済みページをブラウザで開くだけで動かせます。

- **デモ URL**: *（GitHub Pages の静的ビルド公開後にここへ記載予定）*
- **使える機能**: 待機モーション、ドラッグ／ポインター追従、表情・モーション切替、背景切替・透過表示（OBS ブラウザソース対応）
- **利用できない機能**: **喋る連携（Speech Inbox：`models/<name>/talk/inbox` 経由の音声・口パク連動）はローカル開発サーバーが必要なため、GitHub Pages 版では使用できません。** 喋る連携を使う場合は下の「B. ローカル環境で動かす」をご利用ください。

### B. ローカル環境で動かす（リポジトリ＋モデル zip・フル機能）

喋る連携や独自モデルの編集・リグ書き出しまで使いたい方向けの手順です。

> **AI エージェントでセットアップする場合**:
> - 環境構築〜動作確認: [SETUP.md](SETUP.md)（Muse や Claude Code などの AI エージェントに読ませて一貫実行する用）
> - 音声合成（Irodori-TTS）と喋る連携（Speech Inbox）: [VOICE.md](VOICE.md)（声の設計〜モデルに喋らせるまでの手順書）

#### 動作要件

- **Node.js 22.17 以上**（必須）
- **Python 3.10 以上 + `uv`**（独自モデル作成で `toolkit/` や `tools/gemini-gen.py` を使う場合のみ）

#### セットアップ手順

1. リポジトリを取得して依存関係をインストールします。

```sh
git clone https://github.com/ushifuton/layered-avatar-studio.git
cd layered-avatar-studio
npm install
```

2. GitHub Releases からモデル配布 zip（例: `layered-avatar-flandre-vX.Y.Z.zip`）をダウンロードし、同梱の `MODEL_LICENSE.md` を確認のうえ、リポジトリの `models/` 直下へ展開します（展開後に `models/flandre/parts/*.png` と `models/flandre/spec/parts.json` が揃う形）。

3. ローカル開発サーバーを起動します。

```sh
npm run dev
```

起動時に `models/<name>/parts/*.png` が不透明範囲で自動パックされ、`models/<name>/build/` へ書き出されます（変更があったパーツのみ再生成）。ブラウザで次を開くとフランドールが表示されます。

```text
http://127.0.0.1:5183/?model=flandre
```

ローカル環境では `models/flandre/talk/inbox` を監視する **喋る連携（Speech Inbox）** も自動的に有効になります。

---

## OBS ブラウザソース用 URL

背景を透過し、操作パネルを隠した配信用表示は URL パラメータで指定します。

```text
http://127.0.0.1:5183/?model=flandre&bg=none&ui=0
```

### 主な URL パラメータ

| パラメータ | 値 | 内容 |
|---|---|---|
| `model` | `flandre` 等 | 表示するモデル名（`models/<name>/`） |
| `bg` | `none` / `checker` / `gray` / `green` / `art` | 背景モード。OBS 透過表示は `none`（下地なし）。`art` はモデル付属の背景絵 |
| `ui` | `0` | 操作パネルを非表示にし、キャンバスのみ表示（OBS 向け） |
| `talk` | `0` | Speech Inbox による喋る連携を無効化（録画・キャプチャ検証向け） |
| `sound` | `0` / `1` / 未指定 | `0`: 音声なし、`1`: 常に発声、未指定: サーバーが開いている 1 ページだけを発声させて二重再生を防止 |

---

## コマンド一覧

```sh
npm run dev                             # 開発サーバー起動（http://127.0.0.1:5183/）
npm run pack-model -- models/flandre    # パーツ PNG を手動で不透明範囲へ切り詰めて build/ を生成
npm run export-rig -- models/flandre    # リグ定義を models/flandre/rig.layered.json へ書き出し
npm run typecheck                       # TypeScript 型チェック（tsc --noEmit）
npm test                                # ユニットテスト実行（vitest）
npm run build                           # 型チェック＋本番ビルド（dist/）
```

ツールキット（Python + `uv`）のテスト・実行方法は [toolkit/README.md](toolkit/README.md) および [tools/README.md](tools/README.md) を参照してください。

---

## ディレクトリ構成

```text
layered-avatar-studio/
├── README.md                 この文書
├── SETUP.md                  AI エージェント向けセットアップ手順書（エージェントに読ませて環境構築する用）
├── VOICE.md                  AI エージェント向け音声連携（talk）手順書（Irodori-TTS 声設計〜Speech Inbox）
├── LICENSE                   ソースコード用ライセンス（MIT。モデルデータには適用外）
├── THIRD_PARTY_NOTICES.md    移植元・サードパーティのライセンス表記
├── docs/
│   └── porting-plan.md       mesh-avatar-studio からの移植方針
├── src/                      スタジオ本体（Vite + React + TypeScript）
│   ├── engine/               WebGL2 多層レンダラ・デフォーマ・自動リグ・物理・口パク・待機モーション
│   ├── editor/               プレビュー画面・メッシュ表示・調整 UI
│   ├── live/                 Speech Inbox クライアント・配信連携
│   └── server/               開発サーバープラグイン（モデル配信・自動パック・Speech Inbox）
├── tests/                    エンジン・連携のテスト（vitest）
├── tools/                    CLI 補助ツール（pack-model, export-rig, gemini-gen.py, open-flandre.cmd, voice/, README.md）
├── toolkit/                  原画受け入れ・位置合わせ・マスク・検収ツールキット（Python + uv）
├── vendor/                   外部モデル配置用プレースホルダ
└── models/                   モデル配置ディレクトリ（画像本体は git 管理外・Release zip で配布）
    └── flandre/
        ├── MODEL_LICENSE.md  モデル専用の利用条件
        ├── spec/             SPEC.md・parts.json・計測データ
        ├── parts/            確定パーツ PNG（Release zip から配置）
        └── build/            自動生成されるパック済み PNG（git 管理外）
```

---

## 独自モデルの作り方

1. **仕様・パーツ構成の把握**: [models/flandre/spec/SPEC.md](models/flandre/spec/SPEC.md) でキャンバス規格・レイヤー構成・`parts.json` スキーマを確認します。
2. **原画の受け入れ・位置合わせ・仕上げ**: [toolkit/README.md](toolkit/README.md) の手順に従い、`layered-toolkit`（Python + `uv`）で原画検査・ROI 切り出し・位置合わせ・検収を行います。
3. **Gemini API によるパーツ画像生成（任意）**: [tools/README.md](tools/README.md) を参照してください。API キーは環境変数 `GEMINI_API_KEY` または `--key-file <パス>` で渡し、リポジトリへコミットしないでください。
4. **動作確認**: 作成した `models/<your-model>/spec/parts.json` と `parts/*.png` を配置し、`npm run dev` → `http://127.0.0.1:5183/?model=<your-model>` で確認します。

---

## ライセンスとクレジット

### ソースコード（MIT License）

本リポジトリのソースコードおよびドキュメントは **MIT License** の下で公開しています。詳細は [LICENSE](LICENSE) を参照してください。

> **重要**: **MIT License はソースコードおよびドキュメントのみに適用され、モデルデータ（`models/` 配下の画像アセット、および GitHub Release で配布するモデル zip）には適用されません。**

### モデルデータ（個別ライセンス）

GitHub Release で配布するモデル zip には、モデル専用の利用条件ファイル（`MODEL_LICENSE.md`）を同梱しています。モデルデータを利用する際は、必ず対象モデルの `MODEL_LICENSE.md` に従ってください。

- サンプルモデル（フランドール・スカーレット）の利用条件: [models/flandre/MODEL_LICENSE.md](models/flandre/MODEL_LICENSE.md)
  - 原作クレジット: **東方Project（上海アリス幻樂団）**
  - 東方Project 二次創作ガイドライン準拠・非商用・無断再配布禁止・AI 学習への転用禁止

### サードパーティ・移植元

本プロジェクトの一部設計・移植予定部品は [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio)（MIT License, Copyright (c) 2026 Yuki Shindo）に基づいています。詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。
