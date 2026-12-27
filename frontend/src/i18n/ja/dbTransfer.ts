/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "dbTransfer." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "dbTransfer.button": "別の DB へ…",
  "dbTransfer.title": "別の DB フォルダへコピー・移動",
  "dbTransfer.help": "選んだ DB の受け取り箱に置きます。その DB に切り替えたときに取り込まれます。レポート・ROI・位置合わせ・プラグインの記録・GLAM・XA の校正も一緒に運び、移し先に同じものがあれば上書きせずに残します。",
  "dbTransfer.target": "移し先",
  "dbTransfer.noTargets": "移し先の候補がありません。「フォルダを選ぶ…」で DB フォルダか空のフォルダを選んでください。",
  "dbTransfer.pick": "フォルダを選ぶ…",
  "dbTransfer.pickTitle": "移し先の DB フォルダを選択",
  "dbTransfer.mode": "方法",
  "dbTransfer.copy": "コピー（この DB にも残す）",
  "dbTransfer.move": "移動（運び終えて照合できたら、この DB から消す）",
  "dbTransfer.runCopy": "コピーする",
  "dbTransfer.runMove": "移動する",
  "dbTransfer.running": "運んでいます…",
  "dbTransfer.moveConfirm": "「{{desc}}」を {{target}} へ移動し、この DB から消します。よろしいですか？",
  "dbTransfer.doneCopy": "{{files}} 件（{{size}}）をコピーしました。移し先の DB に切り替えると取り込まれます。",
  "dbTransfer.doneMove": "{{files}} 件（{{size}}）を移動しました。移し先の DB に切り替えると取り込まれます。",
  "dbTransfer.doneMovePartial": "移し先へのコピーは終わりましたが、移し元の {{remaining}} 件の画像はファイルを消せず、元の DB に残っています。",
  "dbTransfer.reason.targetMissing": "移し先を選んでください",
  "dbTransfer.reason.targetNotFound": "移し先のフォルダが見つかりません",
  "dbTransfer.reason.targetNotWritable": "移し先のフォルダに書き込めません",
  "dbTransfer.reason.targetHasSemicolon": "「;」を含む場所は使えません",
  "dbTransfer.reason.targetIsCurrent": "今使っている DB には運べません",
  "dbTransfer.reason.targetNotDbFolder": "DB フォルダか空のフォルダを選んでください",
  "dbTransfer.reason.notEnoughSpace": "移し先の空き容量が足りません",
  "dbTransfer.reason.studyNotFound": "検査が見つかりません（一覧を読み直してください）",
  "dbTransfer.reason.localOnly": "この PC からしか使えない操作です",
  "dbTransfer.inbox.title": "他の DB から届いた検査を取り込みました",
  "dbTransfer.inbox.result": "{{from}} から: 取り込み {{imported}} 件・既にあり飛ばした {{skipped}} 件・失敗 {{failed}} 件・付随データの衝突 {{conflicts}} 件",
  "dbTransfer.inbox.kept": "衝突した付随データと取り込めなかったファイルは、上書きせず DB フォルダの inbox に残してあります。",
  "dbTransfer.inbox.stale": "途中で止まった荷物が {{count}} 件あります（取り込んでいません）。移し元でやり直してください。",
  "dbTransfer.plugin.missing": "プラグイン「{{id}}」はこの PC に入っていません。記録は取り込みました。移し元の版（{{from}}）を入れると使えます。",
  "dbTransfer.plugin.different": "プラグイン「{{id}}」の版が違います（移し元 {{from}}・この PC {{to}}）。記録は取り込みました。",
  "dbTransfer.plugin.unknown": "プラグイン「{{id}}」の記録を取り込みました。移し元の版は分かりません（この PC は {{to}}）。",
  "dbTransfer.reason.cacheModeUnsupported": "この DB は Drive が正本のため、コピー・移動はできません。先に「環境設定 → データ → Drive → すべてローカルに保存」を実行してください",
};
export default dict;
