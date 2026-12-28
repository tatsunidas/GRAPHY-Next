/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "share." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // 検査共有リンクの受け手の画面
  "share.title": "共有された検査",
  "share.notice": "研究・教育用の閲覧です。診断・治療方針の決定には用いないでください。このリンクには有効期限があります。",
  "share.invalid": "このリンクは無効か、期限が切れています。送信元に新しいリンクを依頼してください。",
  "share.retry": "再試行",
  "share.backToSeries": "シリーズ一覧",
};
export default dict;
