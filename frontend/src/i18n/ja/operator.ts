/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "operator." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "operator.name": "表示名",
  "operator.name.help": "AI 結果の採否の記録に使います。",
  "operator.affiliation": "所属",
  "operator.role": "役割（職種）",
  "operator.role.help": "レポートの「編集者」の職種と同じ選択肢です。未指定だとレポートには自動で入れません。",
  "operator.role.unspecified": "未指定",
  "operator.note": "本人の確認（ログイン）はありません。記録には「自己申告（認証なし）」と残ります。\nPC を共用するときは、使う人が替わるたびに書き換えてください。",
  "operator.bar.unset": "操作者: 未設定",
  "operator.bar.name": "操作者: {{name}}",
  "operator.bar.nameRole": "操作者: {{name}}（{{role}}）",
  "operator.prompt.title": "操作者の名前を入力してください",
  "operator.prompt.lead": "記録には操作者の名前が要ります。名前を保存するまで記録しません。",
  "operator.prompt.affiliation": "所属（任意）",
  "operator.prompt.role": "役割（任意）",
  "operator.prompt.save": "保存して記録",
  "operator.prompt.cancel": "やめる",
  "operator.prompt.saveError": "名前を保存できませんでした。記録していません。バックエンドが動いているかを確かめて、もう一度試してください（{{error}}）",
};
export default dict;
