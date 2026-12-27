/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "recvAnon." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "recvAnon.title": "受信時の匿名化",
  "recvAnon.help": "C-STORE・C-GET で受け取った画像を、保管庫に入れる前に匿名化します。原本は保管されません。患者 ID と UID は元の値と鍵から決まる仮名になるので、同じ患者・同じ検査の画像は、別の日・別の送信でも同じ仮名にまとまります。保存後、再起動なしで次の受信から効きます。",
  "recvAnon.enabled": "受信した画像を匿名化してから保管する",
  "recvAnon.confirm.text": "有効にすると、原本はこのアプリに残りません。画素に文字が焼き込まれている恐れのある画像（BurnedInAnnotation=YES、または属性が無い US・SC・ES・XC・GM・OT）は受け取らず、送信側にエラーを返します。仮名の鍵を失うと、以後は同じ患者でも別の仮名になります。鍵は下のボタンで書き出して保管してください。",
  "recvAnon.confirm.check": "上の内容を理解しました",
  "recvAnon.pixelNote": "画素の文字の消去は受信時には行いません（選べる項目はタグの扱いだけです）。",
  "recvAnon.prefix": "患者 ID の接頭辞",
  "recvAnon.name": "患者名",
  "recvAnon.name.placeholder": "空なら患者 ID と同じ",
  "recvAnon.saved": "保存しました。次の受信から有効です",
  "recvAnon.saveFail": "保存できませんでした: {{error}}",
  "recvAnon.err.confirm": "有効にする前に、注意事項の確認にチェックしてください",
  "recvAnon.err.prefixLong": "患者 ID の接頭辞が長すぎます（最大 54 文字）",
  "recvAnon.key.export": "鍵を書き出す",
  "recvAnon.key.exported": "鍵を書き出しました。安全な場所に保管してください",
  "recvAnon.key.exportFail": "鍵を書き出せませんでした",
  "recvAnon.status.title": "状態",
  "recvAnon.status.invalid": "プロファイルが不正です。直すまで、受信はすべて断られます。",
  "recvAnon.status.counts": "受付 {{accepted}} 件 / 拒否 {{rejected}} 件（アプリ起動後）",
  "recvAnon.status.key": "鍵の作成: {{at}}",
  "recvAnon.status.keyNone": "鍵は最初の受信のときに作られます",
  "recvAnon.status.keyNew": "今回の起動で鍵を新しく作りました。以前の鍵で受けた検査とは別の仮名になります。",
  "recvAnon.status.recent": "直近の拒否の理由:",
  "recvAnon.reason.burned": "画素に文字が焼き込まれている画像",
  "recvAnon.reason.modality": "画素に文字が入りやすい種類で、焼き込みの有無が不明",
  "recvAnon.reason.failed": "匿名化に失敗",
  "recvAnon.reason.document": "文書（PDF など）は中の文字を消せない",
  "recvAnon.reason.unknown": "理由は不明",
  "recvAnon.bar.on": "受信時の匿名化: オン（受付 {{accepted}} / 拒否 {{rejected}}）",
  "recvAnon.bar.invalid": "受信時の匿名化: 設定が不正（受信を拒否中）",
};
export default dict;
