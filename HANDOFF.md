# HANDOFF

更新: 2026-12-23 09:47 / マシン: meerkat

## 0. 次にやること
1. 開発の次の一手を利用者が選ぶ。候補と状況は非公開の開発計画リポジトリ（graphy-next-roadmap）の `HANDOFF.md` 冒頭を参照。
2. ブランチ `fix/viewer3d-ja-cinematic-wording` の扱いを決める（下の 1.）。
3. FFR 検証（DESKTOP-6J714UB の 2026-10-28 の引き継ぎ。下の 3.）。

## 1. 現在の状態
- 公開済みの最新は v0.10.0（2026-12-22 公開）。
- 主作業コピー `~/graphy-workspace/GRAPHY-Next`（meerkat）はブランチ `fix/viewer3d-ja-cinematic-wording`。**未 push・PR なし**。中身は 3D ビューアの日本語文言「パストレース」→「シネマティックモード」の置換（`frontend/src/i18n/ja.ts`・`docs/viewer3d.md`）で、origin/main には未反映（main の `ja.ts` に「パストレース」を含む行が 2、このブランチは 1）。
- 同じ作業コピーの未追跡ファイル（`automator/src/spike/` の `craftHeadNeck.ts`・`holdLung*.ts`・`zzHistDbg.ts`・`__pycache__/`）は、この引き継ぎを書いたセッションの作ったものではない。コミット・削除しない。
- 開いたままの PR: #380・#382（4D の時間軸と時系列の host API）、#391〜#406（3D ROI の台帳。積み重ね）、#972（下書き。Linux の印刷で固まる件）。

## 2. 決めたこと・理由
- 目で見る確認待ちが上限を超えている間は、新しい機能の実装を始めない（不具合の修正・実装案・確認の消化はよい）。上限と現在の件数は roadmap の `scripts/review_gate.py`。

## 3. FFR 検証（2026-10-28 時点。以後の状況は未確認）
全文は `git show f0254b2d:HANDOFF.md`。
- 本体の #580（本体の 2D/3D QCA 削除）・#582（校正再読込の修正）は 2026-10-29 にマージ済み。
- **利用者の判断待ち**: 試行 C の実症例の 1 つで、左主幹入口・LAD 起始部が片方の方向で同定できない。推奨案は「症例ごとに解析区間を 1 つにする（始点＝両方向で同定できる最も近位の点、終点＝遠位端）。QFR を計算する前にプロトコルの変更履歴へ記録」。
- 承認後の手順、点の対応、検査の実行方法は上記の全文と、プラグイン側の `docs/ffr-cases-protocol.md` を参照。
- 実症例の画像・結果（`automator/.results/`）と `ffrPairCheck.ts` はコミット・再配布しない。
