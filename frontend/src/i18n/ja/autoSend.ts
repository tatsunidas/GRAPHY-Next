/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "autoSend." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "autoSend.title": "作った DICOM を自動で送る",
  "autoSend.help": "GRAPHY が新しく作った DICOM（GSPS・SR・SEG・RTSTRUCT・派生シリーズなど）を、保存した直後に選んだ送信先へ自動で送ります。受信・取り込みで入ってきた画像は送りません。有効にした後に作ったものだけが対象です。送れなかったものは待ちに残して自動で再試行します。",
  "autoSend.dest": "送信先:",
  "autoSend.off": "オフ（自動で送らない）",
  "autoSend.confirm.text": "選んだ送信先へ、作った DICOM（患者情報を含みます）が自動で送られます。送ったものは取り消せません。",
  "autoSend.confirm.check": "送信先を確認しました",
  "autoSend.needConfirm": "送信先の確認にチェックを入れてください。",
  "autoSend.saved": "保存しました。以降に作った DICOM を {{ae}} へ自動で送ります。",
  "autoSend.savedOff": "保存しました。自動では送りません（待ちは残ります）。",
  "autoSend.saveFail": "失敗しました: {{error}}",
  "autoSend.status.off": "自動返送はオフです。",
  "autoSend.status.counts": "送信先 {{ae}} への待ち:",
  "autoSend.status.pending": " 件（再試行中）",
  "autoSend.status.rejected": " 件（相手が受け付けず停止）",
  "autoSend.status.lastError": "直近のエラー: {{error}}",
  "autoSend.status.lastSent": "最後に送った時刻: {{at}}",
  "autoSend.retry": "今すぐ再送",
  "autoSend.retried": "{{n}} 件を再送します。",
  "autoSend.clear": "待ちを消す",
  "autoSend.clear.ask": "待ち {{n}} 件を消します（送った分は取り消せません）。",
  "autoSend.clear.ok": "消す",
  "autoSend.cleared": "待ち {{n}} 件を消しました。",
  "autoSend.notice": "自動で送れていない DICOM が {{n}} 件あります（送信先 {{ae}}）。",
  "autoSend.notice.open": "設定を開く",
};
export default dict;
