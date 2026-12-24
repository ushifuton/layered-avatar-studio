# tools — コマンドライン補助ツール

リポジトリのルートから実行する補助スクリプト群です。

| ファイル | 役割 | 実行例 |
|---|---|---|
| `pack-model.ts` | `models/<name>/parts/*.png` を不透明範囲で切り詰めて `models/<name>/build/` と `manifest.json` を生成する | `npm run pack-model -- models/flandre` |
| `export-rig.ts` | 自動リグまたは調整済みオプションから `models/<name>/rig.layered.json` を書き出す | `npm run export-rig -- models/flandre` |
| `gemini-gen.py` | Gemini API 経由でパーツ画像（抽出・補完・レイヤー分解）を生成し、`parts/raw/api-gen-log.jsonl` に記録する | 下記参照 |
| `open-flandre.cmd` | Windows 向け：音声自動再生を許可した専用 Edge ウィンドウでフランドールを開く | `tools\open-flandre.cmd` |
| `voice/` | 口パク用母音タイムライン生成・閉唇印付与スクリプト（`analyze_vowels.py` / `add_close_from_text.py`） | [tools/voice/README.md](voice/README.md) / [VOICE.md](../VOICE.md) |

---

## `gemini-gen.py` の API キー設定と使い方

`tools/gemini-gen.py` は既定ではリポジトリ外の個人パスを参照しません。API キーは次の優先順で読み込みます。

1. **`--key-file <パス>` オプション**（明示指定時はこのファイルのみ参照）
2. **環境変数 `GEMINI_API_KEY`**（未設定時は `GOOGLE_API_KEY` も参照）
3. **リポジトリ直下の `.env`**（`.gitignore` 対象。`GEMINI_API_KEY=...` を記載）

キーファイルは「API キーの文字列だけを 1 行で書いたテキストファイル」、または `GEMINI_API_KEY=...` 形式のどちらでも読み込めます。

### 環境変数で渡す例

```powershell
# PowerShell
$env:GEMINI_API_KEY = "your-api-key"
uv run --project toolkit python tools/gemini-gen.py --list-models
```

```bash
# bash / zsh
export GEMINI_API_KEY="your-api-key"
uv run --project toolkit python tools/gemini-gen.py --list-models
```

### `--key-file` で外部キーファイルを渡す例

リポジトリ外に置いたキーファイルを毎回指定して運用する場合の実行例です。

```powershell
# 利用可能な画像モデルの一覧を確認
uv run --project toolkit python tools/gemini-gen.py --list-models --key-file <キーファイルのパス>

# 入力とキー読み込みのみ検証（API は呼ばない）
uv run --project toolkit python tools/gemini-gen.py models/flandre <target> --key-file <キーファイルのパス> --dry-run

# 生成実行（既存出力の上書きを許可する場合）
uv run --project toolkit python tools/gemini-gen.py models/flandre <target> --key-file <キーファイルのパス> --overwrite

# スタンドアロン実行（入力画像・出力先・プロンプトを直接指定）
uv run --project toolkit python tools/gemini-gen.py models/flandre <target> `
  --key-file <キーファイルのパス> `
  --input <input.png> --output <out.png> --prompt-file <prompt.txt>

# 累計コスト・生成ログの集計表示（API キー不要）
uv run --project toolkit python tools/gemini-gen.py models/flandre --summary
```

> **注意**: API キーやキーファイル本体はリポジトリ内に置かないでください。ログやエラー出力にもキー値は出力されません。
