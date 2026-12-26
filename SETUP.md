# SETUP.md — エージェント向けセットアップ手順

このファイルは、利用者本人の AI エージェント（Muse / Claude Code 等）が読み、
`layered-avatar-studio` とフランドールのモデルを、その人のローカル環境に一から構築するための手順書です。
人の手作業は最小限（ダウンロードの許可やブラウザ確認程度）を想定します。

## エージェントへの注意（最初に読むこと）

- OS を最初に判定し、その OS の節だけを実行すること。
- 破壊的な操作（既存フォルダの削除、上書き）はしない。既に同名フォルダがある場合は利用者に確認する。
- 課金や外部アカウント登録は不要（Node.js と Git の導入のみ）。費用は発生しない。
- 各ステップで成功条件を確認し、満たさなければ次のステップへ進まない。失敗したら「どのステップで・何が起きたか」を利用者に報告する。
- モデルデータのライセンスは `models/flandre/MODEL_LICENSE.md` に従う（ソースコードの MIT ライセンス `LICENSE` とは別）。
- `npm run dev` は常駐する開発サーバー（自動終了しないプロセス）のため、エージェント環境ではバックグラウンド実行するか、利用者に別ターミナルでの起動を案内する。

## 0. 前提チェック

- **Node.js 22.17 以上**（`node -v` で確認。`package.json` の `engines.node` は `>=22.17`）。無ければ §1 で導入。
- **Git**（`git --version` で確認）。無ければ §1 で導入。
- ※独自モデル制作で `toolkit/` を使う場合のみ Python 3.10 以上 + `uv` が必要（フランドールの起動・配信利用だけなら不要）。
- **空き容量の目安**：リポジトリ本体＋依存（`node_modules`）で約 100 MB（npm キャッシュ等を含め余裕をみて 300 MB 程度）、モデル zip 展開＋自動パック（`build/`）で約 30〜40 MB。

## 1. ランタイム導入

- **Windows**: `winget install OpenJS.NodeJS.LTS` / Git は `winget install Git.Git`
- **macOS**: `brew install node git`（`brew` が無ければ公式インストーラを案内し、利用者の操作を待つ）
- **Linux**: ディストリ標準、または NodeSource／nvm（`nvm` 推奨・`sudo` 不要）

導入後、新しいシェルで `node -v` が `v22.17` 以上、かつ `git --version` が通ることを確認する。

## 2. リポジトリ取得

既にローカルへリポジトリを取得済みの場合は `cd` と `npm install` のみ実行する。

```sh
git clone https://github.com/ushifuton/layered-avatar-studio.git
cd layered-avatar-studio
npm install
```

- **成功条件**：`npm install` がエラーなく終了（終了コード 0）し、`node_modules/` が作成されていること。

## 3. モデル配置

1. [GitHub Releases](https://github.com/ushifuton/layered-avatar-studio/releases/latest) から `flandre-model.zip` をダウンロードし、同梱の `MODEL_LICENSE.md` を利用者に確認してもらう。
2. zip の中の `flandre/` フォルダを、リポジトリの `models/` 直下に展開する。`models/flandre/` は clone の時点で存在し、設定ファイル 6 つが重なるが、内容は同じなので上書きしてよい（Windows の例：`Expand-Archive flandre-model.zip models -Force`）。
3. 配置後に以下が存在することを確認する：
   - `models/flandre/MODEL_LICENSE.md`（モデル専用の利用条件）
   - `models/flandre/spec/parts.json`（パーツ定義）
   - `models/flandre/source/base-1872.png`（`spec/parts.json` の `canvas.source` が参照する基準 PNG。自動パック時にキャンバス寸法を読むため必須）
   - `models/flandre/parts/*.png`（`spec/parts.json` で `zIndex` が `null` でない全描画パーツ PNG。現行 **59 枚** ※開発元の旧アーカイブ 7 枚を含むフォルダでは 66 枚）
4. パック動作を事前確認する（推奨）：

```sh
npm run pack-model -- models/flandre
```

- **成功条件**：
  - 上記の必須ファイルが揃っていること。
  - `npm run pack-model -- models/flandre` がエラーなく終了し、`models/flandre/build/manifest.json` が生成され、ログに `59 ready, missing: none`（`manifest.json` の `missing` が空配列 `[]`）が出ること。

## 4. 起動と確認

```sh
npm run dev
```

- 実体は `vite --host 127.0.0.1` で、`vite.config.ts` により **ポート `5183` 固定（`strictPort: true`）** で起動する。
- 起動時に `models/<name>/spec/parts.json` が自動検出され、`models/<name>/build/` が未生成・更新済みのパーツのみ自動パックされる。
- ブラウザで次を開く（`?model=flandre` を必ず指定する）：

```text
http://127.0.0.1:5183/?model=flandre
```

- **成功条件**：
  - フランドールが表示され、待機モーション（呼吸・体のゆれ・まばたき・視線）が動いている。
  - 左ドラッグで顔・視線が追従する（ホバーで視線追従、右ドラッグ／`Shift`+左ドラッグで視点移動、ホイールで拡大縮小）。

### メニューでできること（モデルと背景）

- **モデルの切り替え**：メニュー先頭の「モデル」で選ぶと、そのモデルで読み込み直す（URL の `?model=` が書き換わり、ほかのパラメータはそのまま残る）。
  - `models/<name>/` に `spec/parts.json`・元絵（`spec/parts.json` の `canvas.source`）・`parts/*.png` がそろっているモデルが自動で並ぶ。モデルを足したらページを再読み込みする。
- **背景の画像**：「取り込み」またはドラッグ＆ドロップで画像を追加し、一覧から選ぶ。
  - 取り込んだ画像は**使っているブラウザの中（IndexedDB）に保存**され、再読み込みやモデルの切り替えをしても残る。元のファイルを移動・削除しても影響しない。どこにも送信されない。
  - 表示中の画像と合わせ方（画面いっぱい／全体表示／原寸）も覚えていて、次に開いたときに戻る。URL に `bg=` を付けたときは URL の指定が優先。
  - 一覧の「削除」で、ブラウザの保存からも消える（元のファイルは消えない）。ブラウザの「サイトデータの削除」でもすべて消える。
  - 保存はブラウザごと・アドレスごと。別のブラウザ、シークレットウィンドウ、別のポートで開いたページには引き継がれない。
  - 「フランの部屋」は同梱のプリセット（`public/backgrounds/flandre-room.jpg`）で、削除できない。
- `ui=0` のページ（OBS 用）には、メニューも取り込んだ背景も出ない。

### OBS ブラウザソースで使う場合

背景透過・操作パネル非表示の URL は以下のとおり（現行仕様どおり）：

```text
http://127.0.0.1:5183/?model=flandre&bg=none&ui=0
```

#### 主な URL パラメータ

| パラメータ | 値 | 内容 |
|---|---|---|
| `model` | `flandre` 等 | 表示するモデル名（`models/<name>/`）。フランドールを使う場合は `flandre` を指定する |
| `bg` | `none` / `checker` / `gray` / `green` / `art` | 背景モード。OBS 透過は `none`（背景絵も下地も描かず完全透過）。`art` はモデル付属の背景絵。URL 指定は `localStorage` の保存値より優先 |
| `ui` | `0` | 操作パネルと HUD を非表示にし、キャンバスのみ表示（OBS 向け） |
| `talk` | `0` | 喋る連携（Speech Inbox）を無効化（録画・キャプチャ検証向け） |
| `sound` | `0` / `1` / 未指定 | `0`: 音声ミュート、`1`: 常に発声、未指定: サーバーが開いている 1 ページのみを発声担当に自動選択して二重再生を防止 |
| `rig` | `auto` | `rig.layered.json` が存在しても無視して自動リグを使用 |

## 5. （任意）喋らせる連携（Speech Inbox）

> **詳細手順書**: 音声合成（Irodori-TTS）の導入・声の設計・口パク用タイムライン生成・表情キュー・完了確認までの全手順は、姉妹文書の **[VOICE.md](VOICE.md)** を参照してください。

- ローカル開発サーバー起動中、ブラウザでモデルページを開いていると `models/flandre/talk/inbox/` が自動監視されます（GitHub Pages 等の静的配信では利用不可）。
- `models/flandre/talk/inbox/` に `<name>.vowels.json`（母音口パク・推奨）→ `<name>.json`（表情キュー・任意）→ `<name>.wav`（必須・**最後に配置**）の順で置くと、開いているページが拾って口パク・表情付きで喋ります。
- 処理後のファイル一式は結果 JSON（`<name>.result.json`）とともに、完了／中断時は `models/flandre/talk/done/`、失敗／10 分超過（`expired`）時は `models/flandre/talk/failed/` へ移動されます。
- 通常のブラウザで自動再生制限により音声がブロックされた場合は、画面に案内が出るためページを一度クリックしてください（Windows では音声許可済みの専用 Edge 窓を開く `tools\open-flandre.cmd` も利用できます。OBS ブラウザソースでは通常そのまま発声します）。

## 6. npm scripts 一覧

`package.json` に定義されているコマンド一覧です。`pack-model` と `export-rig` は引数で対象モデルを指定するため、フランドールでは必ず `-- models/flandre` を渡してください。

| コマンド | 実体 | 用途 |
|---|---|---|
| `npm run dev` | `vite --host 127.0.0.1` | 開発サーバー起動（`http://127.0.0.1:5183/`、`strictPort: true`） |
| `npm run pack-model -- models/flandre` | `node --experimental-strip-types tools/pack-model.ts` | パーツ PNG を不透明範囲へ切り詰め、`models/flandre/build/` を生成 |
| `npm run export-rig -- models/flandre` | `node --experimental-strip-types tools/export-rig.ts` | ポータブルリグを `models/flandre/rig.layered.json` へ書き出し |
| `npm run typecheck` | `tsc --noEmit` | TypeScript 型チェック |
| `npm test` | `vitest run` | ユニットテスト実行 |
| `npm run build` | `tsc --noEmit && vite build` | 型チェック＋本番ビルド（`dist/` 出力） |

## 7. トラブルシュート

- **ポート 5183 が使用中で起動に失敗する**：
  `vite.config.ts` で `strictPort: true` が設定されているため、5183 番ポートが使用中の場合は代替ポートへ自動切替せずエラー終了します。ポート 5183 を使っているプロセスを停止するか、以下のようにポートを明示指定して起動し、そのポート番号の URL を開いてください。
  ```sh
  npm run dev -- --port 5184
  ```
- **モデルが表示されない／起動ログにエラーが出る**：
  1. ブラウザの URL に `?model=flandre` が付いているか確認する（未指定だとモデルを読み込めない）。
  2. §3 の必須ファイル（`models/flandre/spec/parts.json`、`models/flandre/source/base-1872.png`、`models/flandre/parts/*.png`）が揃っているか確認する。
  3. `npm run pack-model -- models/flandre` を単体実行し、欠けているファイルやエラーメッセージを確認する。
- **喋る連携で音声が出ない**：
  ブラウザの自動再生制限で音声がブロックされている可能性があります。ページ内を一度クリックして音声再生を許可してください。
- **テスト（`npm test`）について**：
  - `npm run typecheck` および `npm run build` はモデル配置に依存せず実行できます。
  - `npm test` は、`models/flandre` を配置して `npm run pack-model -- models/flandre`（または `npm run dev`）で `models/flandre/build/manifest.json` を生成した後に実行してください（`tests/talk.test.ts` が同ファイルを参照します）。
  - 現行の `tests/flandre-rig.test.ts`（2 件）および `tests/flandre-trio.test.ts`（1 件）には `models/tenshi` との比較テストが含まれているため、`models/tenshi` を含まない配布環境ではそれらのテストのみ失敗する場合があります（その他の `models/tenshi` 対象テストは自動スキップされます）。
