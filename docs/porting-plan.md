# mesh-avatar-studio からの移植方針

- 移植元: [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio)
- 基準コミット: `3619620266740236327debfcf327f898a99dd7b3`（2026-11-06）。作業ツリーにはコミットされていないローカル変更（Tailscale 用の Host 許可）があるが、**移植には使わない**。基準コミットの内容（`git show 3619620:<path>`）から取る
- ライセンス: MIT（Copyright (c) 2026 Yuki Shindo）。全文は [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) に載せてある。移植したファイルには AGENTS.md の書式で先頭に注記を入れる
- 移植する時期: 工程4（スタジオの実装）の最初。骨組みの段階ではまだコピーしない

## 基本の考え方

1. 移植元とこのリポジトリは、**パラメータの id と値の組（`Record<string, number>`）だけ**でつなぐ。v1 のリグ・レンダラ・形式には依存しない。
2. v1 の `PARAMS`（`packages/runtime/src/engine/rig.js`）の代わりに、このリポジトリの `src/engine/params.ts` を作る。SPEC §6 の表をそのままコードにしたもので、v1 と同じ id は範囲も同じにする。
3. 照明（`lighting/*`）は持ってこない。関係する分岐は、移植するときに削る。
4. 中継のイベント名の接頭辞は `studio:` から `las:` に変える。両方のスタジオを同時に動かしても混ざらないように。
5. 移植したファイルのテストも一緒に持ってくる（mesh-avatar-studio の `tests/` に対応するものがあれば）。

## A. ほぼそのまま移植する

| 移植元 | 行数 | 移植先 | 変更点 |
|---|---|---|---|
| `src/live/tracking.ts` | 114 | `src/live/tracking.ts` | `PARAMS` の import を `src/engine/params.ts` に変える。新しいパラメータ（`bodyAngleY`、`eyeLSmile/eyeRSmile`、`browLY/browRY/browForm`、`armLiftL/R`）への対応は工程6で足す |
| `src/live/body-tracking.ts` | 194 | `src/live/body-tracking.ts` | なし |
| `src/live/face-tracker.ts` | 10 | `src/live/face-tracker.ts` | なし |
| `src/live/tracking-worker.js` | — | `src/live/tracking-worker.js` | なし |
| `src/live/media.ts` | 183 | `src/live/media.ts` | なし（カメラとマイク） |
| `src/live/protocol.ts` | 45 | `src/live/protocol.ts` | イベント名の接頭辞だけ |
| `src/live/clock-worker.ts` | 2 | `src/live/clock-worker.ts` | なし |
| `src/server/mediapipe-assets.ts` | 35 | `src/server/mediapipe-assets.ts` | なし |
| `packages/runtime/src/engine/lip-sync.ts` | 51 | `src/engine/lip-sync.ts` | なし（依存の無い純粋な関数） |
| `vendor/mediapipe/*` | — | `vendor/mediapipe/*` | なし。`LICENSE`（Apache-2.0）と `README.md` も一緒に。`@mediapipe/tasks-vision` は **0.10.21 に固定**（README にあるとおり、新しい版は外部への計測送信を含むため） |

## B. 削ってから移植する

| 移植元 | 行数 | 移植先 | 変更点 |
|---|---|---|---|
| `src/live/relay.ts` | 72 | `src/live/relay.ts` | 照明と照明プリセットを削る。パラメータ・表情・重ね表示の中継は残す |
| `src/server/live-relay.ts` | 40 | `src/server/live-relay.ts` | 照明を削る |
| `src/server/expression-remote.ts` | 81 | `src/server/expression-remote.ts` | 照明プリセットを削る。トークン付きの HTTP で、ほかのアプリ（ボタン操作のパネルなど）から表情を切り替える機能は残す。トークンの置き場は `models/` の外にする |
| `src/live/expression-protocol.ts` | 36 | `src/live/expression-protocol.ts` | 照明プリセットを削る。表情の名前を SPEC §8 のプリセットに置き換える |
| `src/live/overlay-protocol.ts` | 18 | `src/live/overlay-protocol.ts` | 重ね表示の名前を、`fx` パーツの切り替えに使う |
| `src/live/settings.ts` | 51 | `src/live/settings.ts` | 照明を削る。表示設定（背景・左右反転など）は残す |
| `src/live/stream.ts` | 33 | `src/live/stream.ts` | `createAvatarView` を多層レンダラに置き換える。受信して描くまでの流れは同じにする |

## C. 参考にして書き直す（コードはコピーしない）

| 移植元 | 何を参考にするか |
|---|---|
| `src/live/LiveApp.tsx`（約 21KB） | 操作画面の構成、正面の姿勢の登録、感度となめらかさ、OBS 用 URL のコピー |
| `reference/engine/physics.js` | 振り子のばねと減衰。parts.json の `rigHints.physics`（chain）に合わせて作り直す |
| `reference/engine/motion.js`・`motions.js` | アイドル動作・呼吸・まばたきの間隔 |
| `reference/engine/kana.js` | テキストから口の形を決める（必要になったら） |
| `src/live/avatar-view.ts` | 配信画面での表示の大きさ・位置の決め方 |

## D. 移植しないもの

`packages/runtime/src/rig/*`、`format/*`、`lighting/*`、`reference/engine/rig.js`・`renderer.js`・`sprites.js`・`createMeshAvatar.js`、`src/editor/*`、`src/lighting/*`、`src/server/local-projects.ts`・`project-jobs.ts`、`tools/*`。
いずれも v1 の「1枚絵ワープ＋決まった差し込み口」の形式に強く結びついているため。

## still-motion-studio（参考にするだけ）

コピーも変更もしない。ユーザー自身のツールで git の管理外。

| ファイル | 参考にするところ | 使う場所 |
|---|---|---|
| `backend/decomposer.py` | 🍌3 への指示の形、`_ecc_align_rgba` の ECC 位置合わせ | `toolkit/`（可視領域だけのマスク・ROI・variant_anchor に作り直す） |
| `web/js/gizmo.js` | 点ピン・線ピン・揺れの矢印・ウェイト塗り | `src/editor/` |
| `backend/native_render.py` | フレーム単位で書き出して ffmpeg に渡す、位相を連続させる | 録画（G2 のあと） |

## 移植の進み具合

| 区分 | 状態 |
|---|---|
| A | 未着手（追跡・中継は工程6。工程4ではまだコピーしていない） |
| B | 未着手 |
| C | 一部。`reference/engine/motion.js` のまばたき・アイドル動作の考え方を参考に `src/engine/motion.ts` を新しく書いた（コードはコピーしていない）。`physics.js` はまだ参照しておらず、今の揺れは `motion.ts` の簡易なばね（工程5で `rigHints.physics` に合わせて作り直す） |
| — | `src/engine/params.ts` は SPEC §6 から作成済み（v1 と同じ id は同じ範囲） |
