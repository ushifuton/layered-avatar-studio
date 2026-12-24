# Layered Avatar Studio — エージェント向けの約束

Claude Code・AGY（Antigravity）・Codex など、このリポジトリで作業するすべてのエージェントが守ること。

## 正となる文書

- モデルの仕様は `models/<name>/spec/SPEC.md`。工程・担当・受け入れ基準・スキーマはここに従う。
- `parts.json` は**手で直さない**。`spec/gen-parts.mjs` を直してから、リポジトリのルートで次を実行して作り直す。
  `node models/<name>/spec/gen-parts.mjs models/<name>/spec/parts.json`
- mesh-avatar-studio からの移植は `docs/porting-plan.md` に従う。

## 触ってはいけないもの

- `../mesh-avatar-studio`（他人の OSS。現行のアバターが運用中）と `../still-motion-studio`（ユーザーの別のツール）は、**読むだけ**にする。
- 移植するときはコピーしてから、このリポジトリの中で直す。元のリポジトリには書き込まない。

## 移植したコード

- ファイルの先頭に次の形の注記を入れる。
  `// Ported from mesh-avatar-studio (MIT, Copyright (c) 2026 Yuki Shindo): <元のパス> @ <コミット>. Modified: <変更点>.`
- 移植したら、`docs/porting-plan.md` の表の状態を更新する。

## 画像の扱い

- 原画と、そこから作った画像は `models/<name>/` の中に置く。画像は git にコミットしない（`.gitignore` で除外してある）。
- 外部サービスに画像を送ってよいのは、SPEC で AGY の担当と決めた工程（🍌3 による抽出）だけ。ほかの工程では送らない。
- 生成した画像は、報告する前に必ず目で確認し、残っている不具合を報告に書く。

## 引き継ぎ

- 工程が終わるたびに `models/<name>/handoff/<工程番号>-<担当>.md` を書く。やったこと／未解決の不具合／次の担当への依頼。
- 抽出のたびに `parts/raw/extract-log.json` に記録を足す（プロンプト・ROI・cc 値・変換行列・リトライ回数）。

## 実装の前提

- スタジオ: Node.js 22.17 以上、Vite + React + TypeScript（工程4で用意する）。
- ツールキット: Python 3.10 以上と uv。`toolkit/README.md` を参照。
- パラメータの id は SPEC §6 に従う（mesh-avatar-studio の v1 と同じ id は変えない。移植した追跡部品をそのまま使うため）。
