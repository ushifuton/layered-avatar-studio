# src — スタジオ本体

| ディレクトリ | 中身 | 状態 |
|---|---|---|
| `engine/` | `params.ts`（SPEC §6 のパラメータ表）、`rig-types.ts`（`rig.layered.json` の型）、`keyform.ts`（キーフォーム補間）、`deform.ts`（ワープ・回転デフォーマの評価）、`renderer.ts`（WebGL2 の多層レンダラ。`clipTo` はステンシル）、`autorig.ts`（parts.json と切り詰め結果から仮のリグを作る）、`motion.ts`（呼吸・まばたき・視線・表情プリセット・簡易の揺れ物理）、`load.ts` | 工程4で実装 |
| `editor/` | `PreviewApp.tsx`（プレビュー画面）。多層エディタ（ピンとウェイト、キーフォームの編集）は工程5 | プレビューのみ |
| `live/` | 操作画面と配信画面。追跡・中継の部品は mesh-avatar-studio から移植する（`docs/porting-plan.md`） | 未着手（工程6） |
| `server/` | `models.ts`（`/models/<name>/` を読み取り専用で配信）、`pack-model.ts`（パーツを不透明範囲で切り詰めて `build/` に書く） | 工程4で実装 |

## しくみ

- パーツは全部 base.png と同じキャンバスの RGBA PNG（SPEC §2）。そのまま GPU に載せると 1GB を超えるため、開発サーバーが不透明範囲で切り詰めた画像と、その位置・列ごとの上端と下端（まぶたの形合わせ用）を `models/<name>/build/manifest.json` に書く。
- リグは `LayeredRig`（`rig-types.ts`）。座標はすべて base.png の画素で、休止姿勢で書く。点は一番内側のデフォーマから `root` へ順に変換される。キーフォームはブロックごとに多重線形補間し、ブロックどうしは足し合わせる（不透明度と拡大率は掛け合わせる）。
- `rig.layered.json` はまだ無い（工程5で作る）。今は `autorig.ts` が parts.json の `rigHints`・アンカー・切り詰め結果から同じ形のリグを作る。
