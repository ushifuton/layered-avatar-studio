# tools/voice — 口パク用タイムライン生成ツール

Speech Inbox（`models/flandre/talk/inbox/`）へ渡す母音タイムライン（`.vowels.json`）を生成するための Python スクリプト群です。全体の手順はリポジトリルートの [VOICE.md](../../VOICE.md) を参照してください。

## ファイル一覧

| ファイル | 役割 | 原典・ライセンス |
|---|---|---|
| `analyze_vowels.py` | WAV をオフライン解析し、LPC フォルマント推定から 5 母音重み（`w`）と音量（`vol`）のタイムライン（`.vowels.json`）を生成する | rotejin 氏作 **Keshin2D**（MIT License, `https://github.com/rotejin/Keshin2D`）の `js/lipsync.js` の移植 |
| `add_close_from_text.py` | 台本のかな読みテキストと母音タイムラインを DP 整列し、ま・ば・ぱ行（両唇子音）の閉唇印（`close`）を付与する | 本リポジトリ（MIT License） |

## Python 依存

- Python 3.10 以上推奨
- `numpy`、`soundfile`（`analyze_vowels.py` で必須）
- `scipy`（任意：`add_close_from_text.py` の補助関数利用時）

```sh
pip install numpy soundfile scipy
```

## 基本的な使い方

```sh
# 1. WAV から母音タイムラインを作成
python tools/voice/analyze_vowels.py --wav line.wav --out line.base.vowels.json --rate 100 --scale 1.3

# 2. 台本のかな読みから閉唇印（ま・ば・ぱ行）を付与
python tools/voice/add_close_from_text.py --vowels line.base.vowels.json --text "かなよみのせりふ" --out line.vowels.json
```
