/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "cine2." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "cine2.start": "シネマティックモード: オン (β)",
  "cine2.stop": "シネマティックモード: オフ",
  "cine2.hint": "シネマティックモード：プログレッシブ Monte-Carlo ボリューム・パストレーシングによるフォトリアルな描画。現在の LUT / W-L を使用。ボリュームのみ（メッシュ重畳なし）。GPU 負荷大。",
  "cine2.progress": "シネマティックモード: {{n}} / {{max}} フレーム",
  "cine2.unsupported": "シネマティックモードには WebGL2 float バッファが必要です（この GPU では未対応）。",
  "cine2.error": "シネマティックモードがボリュームを読み込めませんでした。",
  "cine2.probing": "シネマティックモード: 画面を測っています…",
  "cine2.scale": "内部解像度 1/{{k}}（止めると精細に戻ります）",
  "cine2.confirm.title": "ソフトウェア描画で動作しています",
  "cine2.confirm.body": "この PC の GPU は使えず、ソフトウェア描画です。シネマティックモードは 1 フレームに約 {{sec}} 秒かかります。収束まで長くかかり、カメラを動かしている間は粗い画になります。開始しますか。",
  "cine2.confirm.unknown": "不明",
  "cine2.confirm.start": "開始",
  "cine2.confirm.cancel": "やめる",
  "cine2.resolution.full": "解像度 {{dims}}（元の解像度）・GPU {{mb}} MB",
  "cine2.resolution.reduced": "間引き {{src}} → {{dims}}（{{from}} → {{to}} mm）・{{why}}",
  "cine2.reason.budget": "GPU メモリの予算に合わせました（{{source}}）",
  "cine2.reason.max3d": "3D テクスチャの上限に合わせました",
  "cine2.source.user": "設定の値",
  "cine2.source.nvidia-free": "NVIDIA の空きメモリ（nvidia-smi）",
  "cine2.source.shared": "内蔵 GPU の共有メモリの見積もり",
  "cine2.source.record": "前回の失敗の記録",
  "cine2.source.unknown": "不明",
  "cine2.lost.title": "GPU のメモリ不足などでシネマティックモードが止まりました",
  "cine2.lost.body": "必要 {{need}} MB・GPU メモリの予算: {{budget}}",
  "cine2.lost.budgetUnknown": "不明",
  "cine2.lost.retry": "間引いて再開",
  "cine2.lost.close": "閉じる",
};
export default dict;
