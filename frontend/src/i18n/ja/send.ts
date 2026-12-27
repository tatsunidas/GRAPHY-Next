/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "send." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "send.noChecked": "対象のスタディがありません。一覧の左端のチェックボックスで送信するスタディを選んでください（行を選択しただけでは対象になりません。一覧の全選択は表示中の頁の分だけです）。",

  // DICOM Send（C-STORE SCU でリモート AE へ送信）
  "send.title": "DICOM 送信（C-STORE）",
  "send.dest": "送信先",
  "send.dest.manual": "（手動入力）",
  "send.aeTitle": "AE タイトル",
  "send.host": "ホスト",
  "send.port": "ポート",
  "send.tls": "TLS",
  "send.title.stow": "DICOM 送信（DICOMweb）",
  "send.proto": "送り方",
  "send.proto.dimse": "DICOM（C-STORE）",
  "send.proto.stow": "DICOMweb（STOW-RS）",
  "send.stow.url": "宛先 URL",
  "send.stow.token": "トークン",
  "send.stow.tokenHint": "毎回入力（保存されません）",
  "send.stow.note": "https の宛先だけ送れます（この PC 内の localhost は http も可）。トークンは保存・記録されず、送信のたびに入力します。URL に ? や # を含めないでください。",
  "send.commitment": "相手が保管したことも確認する",
  "send.commitment.help": "送った画像を相手（PACS）が保管したことを、Storage Commitment で確かめます。相手が対応していない場合は「未応答」または「要求できず」と表示します（送信そのものの成否は変わりません）。",
  "send.commitment.status.REQUESTED": "保管の確認: 相手の返事を待っています",
  "send.commitment.status.NO_RESPONSE": "保管の確認: 未応答（相手から結果が届いていません。届けば更新されます）",
  "send.commitment.status.COMMITTED": "保管の確認: 相手が {{total}} 件すべてを保管しました",
  "send.commitment.status.PARTIAL_FAILURE": "保管の確認: {{total}} 件のうち {{failed}} 件を相手が保管できませんでした",
  "send.commitment.status.REQUEST_FAILED": "保管の確認: 要求できませんでした",
  "send.keyOnly": "キー画像のみ送る（確定済み・下書きのキー画像）",
  "send.keyOnly.ko": "キーオブジェクトも送る",
  "send.keyOnly.unavailable": "選択したスタディに、キー画像（確定済み・下書き）がありません",
  "send.keyOnly.frameNote": "特定フレームを指すキー画像は、インスタンス全体を送ります（{{n}} 枚）",
  "send.ts": "転送構文",
  "send.ts.STORED": "保存どおり",
  "send.ts.EXPLICIT_LE": "Explicit VR LE",
  "send.ts.IMPLICIT_LE": "Implicit VR LE",
  "send.echo": "疎通確認",
  "send.echo.running": "確認中…",
  "send.echo.ok": "C-ECHO 成功（{{ms}} ms）",
  "send.echo.fail": "C-ECHO 失敗: {{message}}",
  "send.run": "送信",
  "send.running": "送信中…",
  "send.result.ok": "送信完了: {{sent}} 件",
  "send.result.partial": "{{total}} 件中 {{sent}} 件送信・{{failed}} 件失敗",
};
export default dict;
