/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "dbImport." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "dbImport.button": "荷物を取り込む…",
  "dbImport.title": "荷物を今の DB に取り込む",
  "dbImport.help": "外付けドライブなどにコピーした荷物（「別の DB へ…」で書き出したフォルダ）を、今の DB に取り込みます。今の DB にあるデータは上書きしません。取り込み元は変更しません。フォルダの選択と内容の確認は、次の画面で行います。",
  "dbImport.choose": "取り込み元を選ぶ…",
  "dbImport.running": "取り込んでいます。大きな検査は時間がかかります。",
  "dbImport.done": "取り込みが終わりました（この DB にある荷物の検査 {{studies}} 件）",
  "dbImport.stopped": "取り込みが途中で止まりました。もう一度取り込むと、足りない分だけが入ります。",
  "dbImport.package": "荷物 {{n}}",
  "dbImport.counts": "画像: 取り込み {{imported}}・既にあり飛ばした {{skipped}}・失敗 {{failed}} ／ 付随データ: 追加 {{added}}・同一 {{same}}・衝突 {{conflicts}}",
  "dbImport.kept": "衝突した付随データと取り込めなかったファイルは、上書きせず DB フォルダの inbox に残してあります。取り込めなかった荷物は、移し元でコピーし直してください。",
  "dbImport.outcome.imported": "取り込みました",
  "dbImport.outcome.too-new": "新しい版で作られた荷物です。GRAPHY-Next を更新してください。何も取り込んでいません。",
  "dbImport.outcome.invalid-manifest": "荷物の目録が読めないか、形が正しくありません。何も取り込んでいません。",
  "dbImport.outcome.incomplete": "ファイルが足りません。何も取り込んでいません。",
  "dbImport.outcome.damaged": "ファイルが目録と一致しません（壊れているか、書き換えられています）。何も取り込んでいません。",
  "dbImport.outcome.failed": "取り込めませんでした。",
  "dbImport.reason.busy": "別の取り込みを実行中です。終わってからやり直してください。",
  "dbImport.reason.no-packages": "選んだフォルダに荷物がありません。「別の DB へ…」で書き出したフォルダを選んでください。",
  "dbImport.reason.only-interrupted": "途中で止まった荷物しかありません。移し元でコピーし直してください。",
  "dbImport.reason.too-new": "新しい版で作られた荷物です。GRAPHY-Next を更新してください。",
  "dbImport.reason.invalid-manifest": "荷物の目録が読めないか、形が正しくありません。",
  "dbImport.reason.not-enough-space": "空き容量が足りません（取り込みの途中は、荷物の 2 倍ほどの空きが要ります）。",
  "dbImport.reason.source-is-current": "今使っている DB のフォルダ（またはその親・中）は、取り込み元にできません。",
  "dbImport.reason.other": "取り込みを始められませんでした（{{code}}）。",
};
export default dict;
