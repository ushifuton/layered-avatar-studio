# VOICE.md — エージェント向け音声連携（talk）手順書

このファイルは、[SETUP.md](SETUP.md) の姉妹文書です。  
利用者本人の AI エージェント（Muse / Claude Code 等）が読み、利用者のローカル環境に音声合成（Irodori-TTS）を導入して声を設計し、`layered-avatar-studio` の喋る連携（Speech Inbox：`models/flandre/talk/inbox`）でモデルに喋らせるまでを自力で完了するための手順書です。

## エージェントへの注意（最初に読むこと）

- **前提環境**：[SETUP.md](SETUP.md) に従い、ローカル開発サーバー（`npm run dev`、ポート `5183`）とモデル（例：`flandre`）が動作する状態にしておくこと。GitHub Pages 等の静的配信では `talk` 機能は利用できない。
- **重みファイル・声ファイルの取り扱い**：Irodori-TTS のモデル重みや、作成した声ファイル（`.voice.gguf`）はリポジトリへコミット・公開・共有しないこと（§1）。
- **声の設計**：実在の人物やキャラクター名で声を作らず、特徴の言葉だけで設計し、選定は必ず利用者の耳で行ってもらうこと（§2）。
- **開発サーバーの扱い**：`npm run dev` は自動終了しない常駐プロセスのため、フォアグラウンドで占有しないこと。

---

## 0. 前提環境と依存パッケージ

### リポジトリ同梱の音声解析スクリプト（`tools/voice/`）

本リポジトリには、WAV から口パク用タイムラインを生成するための Python スクリプト 2 本を同梱しています。

- `tools/voice/analyze_vowels.py`：WAV をオフライン解析し、母音タイムライン（`.vowels.json`）を生成する。
  - **原典**：rotejin 氏作 **Keshin2D**（MIT License, `https://github.com/rotejin/Keshin2D`）の `js/lipsync.js` の移植。
- `tools/voice/add_close_from_text.py`：台本のかな読みテキストと母音タイムラインを整列し、ま・ば・ぱ行の閉唇印（`close`）を付与する。

#### Python 依存

- **Python 3.10 以上**（推奨）
- **必須パッケージ**：`numpy`、`soundfile`（`analyze_vowels.py` が使用。Linux 環境で `soundfile` を使う場合は共有ライブラリ `libsndfile` も必要）
- **任意パッケージ**：`scipy`（`add_close_from_text.py` 内の補助関数 `hf_ratio_energy` / `snap_marks` でリサンプリングに使用。CLI の標準実行のみなら `argparse` / `json` の標準ライブラリのみで動作）

```sh
pip install numpy soundfile scipy
```

---

## 1. 前提とライセンス・利用ルール

### 推論ランタイム・モデル重みの入手先

- **Irodori-TTS のモデル重みは再配布禁止**です。本リポジトリにも一切同梱されていません。
- 音声生成ランタイムには **`irodori-cpu`**（Irodori-TTS の CPU 推論実装、例：`v0.2.0`）を使用します。`irodori-cpu` の導入手順や最新の仕様は、配布元の公式案内に従ってください。
- モデル **`irodori-tts-v5-mf`** は、`irodori-cpu` の `pull` コマンドで利用者自身の環境へ直接取得してください（取得前に配布元のライセンス・利用規約を利用者に確認してもらうこと）。
  ```sh
  irodori-cpu pull irodori-tts-v5-mf
  ```
- **Irodori-TTS 本体（公式コード）**：`https://github.com/Aratako/Irodori-TTS`
- 推論ランタイムの具体的な実行オプションや依存は、`irodori-cpu` 配布元の公式案内（README・コマンドヘルプ等）に従ってください。

### 声の権利・倫理・公開時のルール

- **声ファイル（`.voice.gguf`、`irodori-cpu voice` コマンドで作成）は「その声そのもの」であるため、公開・共有しないこと**（Git コミット、Zip 配布、チャット等へのアップロード禁止）。
- **他者の声の無断模倣は禁止**。
- **生成音声を公開する場合は、AI 音声である旨を明示すること**。

### Irodori-TTS 以外の TTS を使う場合

- `talk` 機能自体は TTS エンジンに依存しません。標準の WAV ファイルと `.vowels.json`（§4 の形式）が用意できれば、任意の TTS でモデルを喋らせることができます。
- 他社・ローカルの他 TTS で生成した WAV に対しても、`tools/voice/analyze_vowels.py` および `tools/voice/add_close_from_text.py` をそのまま適用できます。

---

## 2. 声の設計（irodori-cpu・irodori-tts-v5-mf）

### 声の決まり方とキャプションの書き方

- Irodori-TTS の声は **キャプション（特徴を表す言葉）＋シードのサンプリング** で決まります。
- **数値指定（Hz 等）は効きません**。
- **相対表現**で、**性別と声の高さ＋属性 2〜4 個** を組み合わせて記述します。
- **実在の人物名・キャラクター名で声を指定しないでください**。声質の特徴を表す言葉だけで設計します。

### 声の選定から声ファイル固定までの手順

1. **キャプションを固定し、感情の混ざった短い選定文を用意する**
   - 楽しい内容と悲しい内容の両方を含む **約 60 字** の選定文にする。
   - ※片方の感情だけの選定文で作ると、逆の感情のセリフを生成したときに声が引っ張られる（**感情リーク**）。
2. **大きく離したシードで 5 案を生成し、利用者の耳で選定する**
   - キャプションを固定したままシード値を大きく離して 5 案生成する。
   - 生成した 5 案を利用者に聴いてもらい、採用する 1 本（勝ちクリップ）を選んでもらう。
3. **勝ちクリップ 1 本から声ファイル（`.voice.gguf`）を作成する**
   - `irodori-cpu voice` コマンドで、勝ちクリップから声ファイルを作成して声を固定する。
   ```sh
   irodori-cpu voice <win.wav> <name>.voice.gguf
   ```
4. **感情リークの有無を検証する**
   - 作成した声ファイル（`.voice.gguf`）を指定し、**楽しい文と悲しい文を 1 本ずつ生成**して、どちらも自然な感情で読めることを確認する。
5. **以後は声ファイル（`.voice.gguf`）を指定して生成する**
   - 声ファイルを固定せずにキャプション＋シードだけで生成し続けると、試行ごとに声質が変わる。確定後は必ず `--voice` で声ファイルを指定して生成する。
   ```sh
   irodori-cpu say irodori-tts-v5-mf --voice <name>.voice.gguf --text <text> -o <out.wav>
   ```

### 推奨設定と長文生成のルール

| 項目 | 推奨値・ルール |
|---|---|
| ランタイム | `irodori-cpu`（例：`v0.2.0`。詳細は配布元の公式案内に従う） |
| モデル | `irodori-tts-v5-mf`（`irodori-cpu pull irodori-tts-v5-mf` で取得） |
| 推論精度 | `int8`（推奨） |
| 声の固定 | 勝ちクリップから `irodori-cpu voice <win.wav> <name>.voice.gguf` で `.voice.gguf` を作成し、生成時は `--voice` で指定 |
| 生成コマンド | `irodori-cpu say irodori-tts-v5-mf --voice <name>.voice.gguf --text <text> -o <out.wav>` |
| 長文の分割生成 | **1 区間 70〜80 字**に分割して生成し、**0.4 秒間隔**で結合する（長文の一発生成は語の脱落・挿入が起きる） |

---

## 3. 1 本のセリフを喋らせるまで

対象モデルがフランドール（`models/flandre/`）の場合の手順です。

### ステップ 1：WAV を生成する

- 音声合成で WAV を出力する（**48kHz mono** を想定）。

### ステップ 2：母音タイムライン（`.vowels.json`）を作る

```sh
python tools/voice/analyze_vowels.py --wav <wav> --out <base>.vowels.json --rate 100 --scale 1.3
```

- `analyze_vowels.py` は LPC フォルマント推定で 5 母音（`a i u e o`）の重みと音量タイムラインを生成します。

### ステップ 3：閉唇印を足す（台本のかな読みがある場合）

```sh
python tools/voice/add_close_from_text.py --vowels <base>.vowels.json --text "<かな読み>" --out <name>.vowels.json
```

- ま行（鼻音）・ば行（有声）・ぱ行の閉唇は音量の谷だけでは原理的に検出できないため、台本テキストとの整列で `close` 印を付けます。
- `--text` には **漢字をかな（ひらがな／カタカナ）の読みに直した文字列** を渡してください（漢字は無視されます）。

### ステップ 4：（任意）表情・汗・モーションのキュー（`<name>.json`）を作る

セリフの途中で表情や汗エフェクトを切り替えたり、羽ぱた等のモーションを出したい場合、`<name>.json` を用意します。

```json
[
  { "t": 0.0, "expression": "smile" },
  { "t": 1.2, "sweat": "big" },
  { "t": 3.0, "expression": "neutral", "sweat": "off" },
  { "t": 4.5, "expression": "teary_worried", "sweat": "small" },
  { "t": 6.0, "motion": "flutter" },
  { "t": 8.0, "expression": "smile", "sweat": "off", "motion": "nod" }
]
```

- 形式は JSON 配列で、各要素に `t`（`0` 以上の有限数値・秒）と、`expression`（表情名）・`sweat`（汗指定）・`motion`（モーション名）のうち 1 つ以上を記述します。
- 時刻順でなくても読み込み時に `expression`・`sweat`・`motion` の各キューがそれぞれ独立に時刻順へソートされます。
- **`expression` の挙動**：
  - 次の `expression` キューか発話終了まで維持されます。
  - 発話中の口の形は音声口パクが優先され、表情キューは主に目・眉・頬などに出ます。
  - **`smile` は目を閉じた笑顔**のため、長い発話で 1 つだけ置くとずっと目を閉じたままになります。2〜4 秒程度で `neutral` に戻すと自然です。
  - `teary` / `teary_worried` は開いた目を涙目に差し替えます（まばたきは通常の半目・閉じ目を通ります）。発話中も目に残り、口は音声口パクが優先されます。
- **`sweat`（汗オーバーレイ）の挙動**：
  - 表情とは独立した重ね絵指定で、値は `"big"`（汗・大）／`"small"`（汗・小）／`"both"`（両方）／`"off"`（消す）の 4 種類です。どの表情とも組み合わせられます。
  - 次の `sweat` キューか発話終了まで維持されます（出現 0.2 秒・消去 0.4 秒でなめらかに切り替わります）。最初の `sweat` キューより前と発話終了後は、プレビュー画面の汗ボタンの状態に従います。
  - `expression` キューとは互いに影響しません。
- **`motion`（モーション）の挙動**：
  - `t` の時刻に、そのモーションを **1 回だけ** 再生します（プレビュー画面のモーションボタンを押すのと同じ動き）。終わりの指定は不要です。
  - 前のモーションの再生中に次の `motion` が来ると、その場で切り替わります。長さ（下の表）以上の間隔を空けると自然です。
  - 発話が先に終わっても、始まったモーションは最後まで再生されます。発話の長さより後の `t` は再生されません。
  - 発話中の口は音声口パクが優先されます。`expression`・`sweat` のキューとは互いに影響しません。
  - 途中から参加したページなどで `t` を 1 秒より多く過ぎている `motion` は飛ばします。
- **待機ランダム表情との関係**：
  - **`sweat` だけのキュー（`expression` 指定を含まない `<name>.json`）では、待機のランダム表情は止まりません。**
  - `expression` キューが 1 つでもある発話中は、待機のランダム表情だけ一時停止し、体の揺れや首の動きはそのまま続きます。
  - `motion` の再生中は、待機の表情としぐさがその間だけ休みます（モーションボタンと同じ）。
- **不正エントリの扱い**：知らない表情名・知らない `sweat` 値・知らない `motion` 名・不正なエントリがあっても発話は止まらず、該当部分のみ無視されて `result.json` の `warnings` に記録されます（1 エントリに複数の指定を書いた場合、一部だけ不正でも残りの有効な指定は反映されます）。

#### 表情名の対応（`src/engine/talk.ts` / `src/engine/autorig-swap.ts` 準拠）

| 種別 | 指定できる表情名 | 挙動・備考 |
|---|---|---|
| 共通名（そのまま有効） | `neutral` / `smile` / `shy` / `surprise` / `sad` / `angry` | `neutral` は通常顔（内部では `null` に変換）。その他は同名表情を使用 |
| 互換エイリアス（自動変換） | `halfLidded` → `jito`、`wink` → `smile` | フランドールは両目が一体描画のため片目ウィンク不可、`wink` は笑顔で代用 |
| フランドール固有名 | `worried` / `jito` / `jito_worried` / `teary` / `teary_worried` / `flat` / `angry` / `jito_angry` / `smirk` / `void` / `gloom` / `dark` / `brow_up` / `brow_down` | そのまま指定可能（`teary`: 涙目、`teary_worried`: 涙目＋ハの字眉） |

※このほか共通プリセット由来の `smug` / `pout` / `sleepy` も定義上は受理されます。

#### モーション名（フランドール。プレビュー画面のモーション一覧と同じ）

| `motion` | 画面の表示 | 長さ（秒） |
|---|---|---|
| `nod` | うなずき | 1.7 |
| `tilt` | 首かしげ 右 | 2.6 |
| `talk` | おしゃべり | 3.2 |
| `breeze` | そよ風 | 4.2 |
| `lookAround` | きょろきょろ | 4.8 |
| `sway` | ゆらゆら | 5.6 |
| `sigh` | ひと息 | 4.4 |
| `nodSmall` | 小さくうなずき | 1.3 |
| `shake` | 小さく首ふり | 1.9 |
| `tiltL` | 首かしげ 左 | 2.6 |
| `lean` | 体かたむけ 右 | 3.6 |
| `leanL` | 体かたむけ 左 | 3.6 |
| `yura` | 大きくゆらゆら | 5.4 |
| `flutter` | はねぱた | 1.8 |

※`hop`（ぴょん）はフランドールでは使えません（知らない名前として無視されます）。

### ステップ 5：`models/flandre/talk/inbox/` へ配置する

**必ず次の順番で配置してください（WAV を最後にする）：**

1. `<name>.vowels.json`（推奨。省略すると 3 秒待ってから音量のみで口パクする）
2. `<name>.json`（表情・汗・モーションのキュー。任意）
3. **`<name>.wav`**（必須・**必ず最後に配置**）

#### 命名とキューのルール

- `<name>` は **毎回一意** にする（例：`flan-001`, `flan-002`, ... の連番推奨）。
  - 数値順（自然順ソート）で処理されるため、`chat-9` の次に `chat-10` が喋る。
  - 過去と同じ `<name>` を使うと `done/`・`failed/` の同名ファイルが上書きされる。
- 先頭が `.` または `~` で始まる WAV ファイルは無視される（転送中の一時ファイル対策）。
- 複数のセリフをまとめて置いた場合、前の発話が終わるまで次のセリフは順番待ちする。
- WAV が揃って内容が安定（600ms。`.vowels.json` 無し時は 3 秒待機）すると、開いているページが拾って喋り始める。

### ステップ 6：状態確認と完了確認

#### サーバーとページの状態確認（PC ローカル限定）

```text
GET http://127.0.0.1:5183/__talk/flandre/status
```

レスポンス例：

```json
{
  "playing": { "name": "flan-001", "elapsed": 2.1, "duration": 6.4 },
  "waiting": ["flan-002"],
  "pages": [{ "sound": true, "visible": true, "obs": false }]
}
```

- 接続できなければ開発サーバー（`npm run dev`）が停止している。
- `pages` 配列に **`sound: true` のページが 1 つも無ければ誰も喋れない**。送信前の事前確認に使うと安全。

#### 完了確認（`done/` と `failed/`）

処理が完了するとファイル一式が `inbox/` から移動され、最後に `<name>.result.json` が書き出されます。完了待ちをするエージェントは **`done/` と `failed/` の両方** を監視してください。

| 結果ファイル | `status` | 意味 |
|---|---|---|
| `models/flandre/talk/done/<name>.result.json` | `done` | 最後まで発話が完了した |
| `models/flandre/talk/done/<name>.result.json` | `interrupted` | 発話中にページが閉じた・再読み込みされた・再生終了報告がタイムアウトした |
| `models/flandre/talk/failed/<name>.result.json` | `failed` | WAV をデコードできない、またはページが発話を開始しなかった（`reason` に詳細） |
| `models/flandre/talk/failed/<name>.result.json` | `expired` | 喋れるページが無いまま 10 分経過した（古い発話の遅延再生を防ぐための仕様） |

結果 JSON 例：

```json
{
  "name": "flan-001",
  "status": "done",
  "startedAt": "2026-12-23T03:00:00.000Z",
  "finishedAt": "2026-12-23T03:00:06.400Z",
  "duration": 6.4,
  "warnings": []
}
```

- `warnings` 配列には「`.vowels.json` が無い」「`.vowels.json` の長さが WAV と 0.3 秒超ずれている」「未知の表情名・汗指定」などの警告が入る（発話自体は継続される）。
- ※ページが一切開いていない状態で 10 分経過して `expired` になった場合、`result.json` は `name` / `status` / `reason` のみの簡略形式で書き出される。

### ページ側の注意と URL パラメータ

- **ブラウザの自動再生制限**：通常の Chrome / Edge 等は、**ページ内を一度クリック（またはキー入力）しないと音声を出せない**。ブロックされている間は画面に「声を出すには、画面を一度クリックしてください」と表示され、クリックされるまで発話は待機する。
- **Windows でクリック無しで開く方法**：リポジトリ同梱の `tools\open-flandre.cmd` を実行すると、音声再生許可済み（`--autoplay-policy=no-user-gesture-required`）の専用 Edge ウィンドウで `http://127.0.0.1:5183/?model=flandre` を開ける。引数で追加パラメータも渡せる：
  ```cmd
  tools\open-flandre.cmd "&bg=none&ui=0"
  ```
- **複数ページを開いているとき**：開いている全ページが同期して口パクしつつ、発声担当はサーバーが 1 ページだけ自動選択して二重再生を防ぐ（優先順：表に出ているページ `visible` → OBS 用ページ `ui=0` → 後から開いたページ）。
- **talk 関連 URL パラメータの使い分け**（URL パラメータ全一覧は [SETUP.md](SETUP.md#主な-url-パラメータ) を参照）：
  - `sound=0`：このページは常に無音（発声担当にならず、音声ブロック案内も出さない。別窓や OBS 側に発声を任せたいプレビュー窓向け）。
  - `sound=1`：他ページが発声担当でも、このページが音声許可済みなら同時に発声する（プレビューと OBS で出力先スピーカーを分ける用途向け）。
  - `talk=0`：Speech Inbox 連携をこのページで無効化する（録画・キャプチャ検証向け）。

---

## 4. ファイル形式仕様（他 TTS 連携向け）

Irodori-TTS 以外の TTS を使う場合でも、以下の形式を満たせば `models/flandre/talk/inbox/` から喋らせることができます。

### `<name>.wav`

- ブラウザの Web Audio API（`AudioContext.decodeAudioData`）でデコード可能な標準 RIFF WAV。
- サーバー側は RIFF ヘッダ長とファイルサイズを比較して書き込み完了を判定する。

### `<name>.vowels.json`

```json
{
  "version": 1,
  "rate": 100,
  "vowels": "aiueo",
  "w": [[0.8, 0.1, 0.05, 0.03, 0.02]],
  "vol": [0.42],
  "close": [0]
}
```

| フィールド | 必須 | 型・内容 |
|---|---|---|
| `version` | 必須（※省略時 `talk` 側で `1` 補完） | `1` |
| `rate` | 必須 | フレームレート（fps、正の数値。`analyze_vowels.py` 既定は `100`） |
| `vowels` | 必須（※省略時 `talk` 側で `"aiueo"` 補完） | `"aiueo"` |
| `w` | 必須 | 各フレームの `[a, i, u, e, o]` 重み配列（長さは `vol` と一致） |
| `vol` | 任意（`talk` 読み込み時） | 各フレームの音量 `0..1` 配列。省略時は WAV の PCM から自動計測される |
| `close` | 任意 | 各フレームの閉唇フラグ `0` または `1` の配列（長さは `vol` と一致）。`1` の区間で強制的に口を閉じる |

- `.vowels.json` 自体を省略しても発話できるが、3 秒待機した後に音量だけで口を開閉する簡易動作になる。

### `<name>.json`（表情・汗・モーションのキュー）

```json
[
  { "t": 0.5, "expression": "jito" },
  { "t": 1.2, "sweat": "big" },
  { "t": 3.0, "sweat": "off" },
  { "t": 5.0, "expression": "teary", "sweat": "small" },
  { "t": 7.0, "expression": "smile", "motion": "flutter" }
]
```

| フィールド | 必須 | 型・内容 |
|---|---|---|
| `t` | 必須 | 切り替え時刻（秒、`0` 以上の有限数値） |
| `expression` | 任意（※） | 表情名文字列（対応名は §3 ステップ 4 の表を参照）。`neutral` は通常顔（内部で `null`） |
| `sweat` | 任意（※） | 汗エフェクト指定：`"big"` / `"small"` / `"both"` / `"off"`（表情と独立して適用） |
| `motion` | 任意（※） | モーション名（§3 ステップ 4 の表を参照）。`t` で 1 回再生 |

※各エントリには `expression`・`sweat`・`motion` のうち少なくとも 1 つが必要（同時指定も可）。`sweat` のみのファイルでは待機のランダム表情は停止しない。

---

## 5. 開発サーバーの常駐化（Windows）

お喋り連携（Speech Inbox）は、**ローカル開発サーバー（`npm run dev`・ポート `5183`）が起動している間だけ**動作します。PC 起動時から常駐させておきたい場合は、同梱の起動スクリプトを使って Windows ログオン時に自動起動できます。  
※以下、`<repo>` はこのリポジトリを配置したフォルダのパスに読み替えること。

### 同梱の起動スクリプト

リポジトリの `tools/` に以下の 2 ファイルが配置済みです：

- `tools/start-server.cmd`：`npm run dev` を起動し、標準出力・標準エラーをリポジトリ直下の `server-autostart.log` に追記記録する。
- `tools/start-server.vbs`：コンソールウィンドウを表示せずに `tools/start-server.cmd` を起動する VBScript ランチャー。

※両スクリプト内および下記登録コマンド内のパス（`<repo>`）は、自身の環境でリポジトリを配置したフォルダのパスに合わせて書き換えてください。

### 自動起動の登録手順（PC の持ち主が 1 回だけ実施）

PowerShell で以下のコマンドを実行し、スタートアップフォルダに `LayeredAvatarStudio.lnk` を作成します（`<repo>` は自身の配置先パスに置き換え、`TargetPath` に `<repo>\tools\start-server.vbs` を指定）：

```powershell
# <repo> はこのリポジトリを配置したフォルダのパスに置き換えて実行する
$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'LayeredAvatarStudio.lnk'
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath = '<repo>\tools\start-server.vbs'
$sc.WorkingDirectory = '<repo>'
$sc.Save()
```

※代替手段として、Windows のタスクスケジューラで「ログオン時」トリガーのタスクを作成し、`wscript.exe`（引数 `"<repo>\tools\start-server.vbs"`）を実行する構成にしても同様に常駐化できます。

### 送信前の動作確認

エージェントが `inbox/` へ発話ファイルを置く前に、`GET http://127.0.0.1:5183/__talk/flandre/status` で開発サーバーの稼働と発声可能ページの存在を確認します（レスポンス形式の詳細は §3 ステップ 6 を参照）：

```powershell
Invoke-RestMethod http://127.0.0.1:5183/__talk/flandre/status
```

- 応答が得られない場合は開発サーバーが停止しています（`server-autostart.log` を確認するか、`tools\start-server.vbs` を手動実行）。
- `pages` 配列内に `sound: true` のページが 1 件以上あれば発声可能です。0 件の場合はブラウザ画面を一度クリックするか、`tools\open-flandre.cmd` で音声許可済みウィンドウを開いてください。

---

## 6. うまくいかない時（既知の罠）

| 症状 | 原因と対処 |
|---|---|
| **生成するたびに声が変わる** | キャプション＋シードのサンプリングによる Irodori-TTS の仕様。勝ちクリップ 1 本から `irodori-cpu voice` で声ファイル（`.voice.gguf`）を作成して固定し、以後は `--voice <name>.voice.gguf` を指定して生成する。 |
| **生成音声の尺が合わない・発声が崩れる** | まず入力テキストやキャプション指定、`irodori-cpu` とモデル（`irodori-tts-v5-mf`）の整合・公式案内の注意事項を確認する。また長文での語の脱落・挿入は、1 区間 70〜80 字に分割して 0.4 秒間隔で結合する。 |
| **逆の感情のセリフが引っ張られる（感情リーク）** | 声の選定文が片方の感情に偏っていた。楽しい内容と悲しい内容の両方を含む約 60 字の選定文でやり直し、声ファイル（`.voice.gguf`）作成後に楽しい文・悲しい文を 1 本ずつ生成して検証する。 |
| **ま・ば・ぱ行で口が閉じない** | 音量の谷検出だけでは鼻音（ま行）や有声（ば行）が検出できない。`tools/voice/add_close_from_text.py` に **かな読み** を渡して `close` 印を付与する（漢字のまま渡すと無視される）。 |
| **inbox に置いたのに喋らない／`expired` になる** | 1. `GET http://127.0.0.1:5183/__talk/flandre/status` に応答があるか確認（無ければ `npm run dev` が停止中）。<br>2. `pages` に `sound: true` のページがあるか確認（無ければブラウザ画面を一度クリックするか `tools\open-flandre.cmd` で開く。`sound=0` / `talk=0` が付いていないかも確認）。<br>3. `.wav` を最後に置いたか、ファイル名が `.` や `~` で始まっていないか確認。 |
| **発話が途中で `interrupted` になる** | 再生中にページを閉じる・リロードする・コード変更で開発サーバーの HMR リロードが走ると中断される。裏に隠れたタブでは描画が間引かれるため、表示ウィンドウは表に出しておく。 |
| **`result.json` が `done/` に現れない** | 失敗・タイムアウト時は `models/flandre/talk/failed/<name>.result.json` へ移動される。`done/` と `failed/` の両方を確認し、`status` と `reason` を読む。 |
