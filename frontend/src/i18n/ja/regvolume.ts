/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "regvolume." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "regvolume.shifted": "スライスの面内の位置のずれが一定でないため、このシリーズは使えません。位置や体積が誤るためです。",
  "regvolume.nonUniform": "スライス間隔が一定でないため（{{kind}}、{{min}}〜{{max}} mm）、このシリーズは使えません。位置や体積が誤るためです。",
};
export default dict;
