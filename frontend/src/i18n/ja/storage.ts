/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "storage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "storage.unavailable.offline": "Drive に接続できないため、手元に無い画像を開けません。接続を確かめてください",
  "storage.unavailable.needs-login": "Google へのログインが必要です。環境設定の Drive でログインしてください",
  "storage.unavailable.drive-disabled": "Drive との連携が無効なため、手元に無い画像を取り寄せられません",
  "storage.unavailable.md5-mismatch": "Drive から取得した内容が一致しませんでした。もう一度お試しください",
  "storage.unavailable.no-checksum": "Drive の内容を照合できないため、取り寄せませんでした",
  "storage.unavailable.not-on-drive": "Drive 上に画像が見つかりません",
  "storage.unavailable.drive-error": "Drive から取り寄せられませんでした。しばらくしてからお試しください",
  "storage.unavailable.unknown": "手元に無い画像を Drive から取り寄せられませんでした",
};
export default dict;
