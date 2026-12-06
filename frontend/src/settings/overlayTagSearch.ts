/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { TagDictEntry } from "../api";
import { visibleDict } from "../mainscreen/seriesCondUtil";
import { ggggeeee } from "../mainscreen/tagPathUtil";

/** 画像オーバーレイにだけある擬似項目（生年月日と検査日から満年齢を計算する）。DICOM の辞書には無い。 */
export const AGE_ENTRY: TagDictEntry = { tag: "AGE", keyword: "Age", vr: "" };

/** 検索語の正規化（区切りを除き小文字化）。`visibleDict` と同じ。 */
const norm = (s: string) => (s || "").toLowerCase().replace(/[\s,()]/g, "");

/** 小さいほど上位: 番号の完全一致 → キーワードの前方一致 → ほかの部分一致。 */
function rank(e: TagDictEntry, q: string): number {
  if (norm(e.tag) === q || norm(ggggeeee(e.tag)) === q) return 0;
  if (norm(e.keyword).startsWith(q)) return 1;
  return 2;
}

export interface TagSearchResult {
  /** 表示する先頭 `limit` 件。 */
  items: TagDictEntry[];
  /** 一致した総数。`items.length` より多ければ、絞り込みを促す。 */
  total: number;
}

/**
 * dcm4che の辞書（`/api/dicom/tags`）を、名前・番号（`0018,0060`・`00180060`）で検索する。
 * 空の検索語は全件（辞書順）。`AGE` は先頭に出す（検索語が `age` に当たるときだけ検索結果に入る）。
 */
export function searchTags(dict: TagDictEntry[], query: string, limit: number): TagSearchResult {
  const q = norm(query);
  const hits = visibleDict([AGE_ENTRY, ...dict], query, new Set());
  if (q) {
    // 安定ソート（同順位は辞書の並び＝キーワード順のまま）。AGE は番号が無いので名前の一致だけで並ぶ。
    hits.sort((a, b) => rank(a, q) - rank(b, q));
  }
  return { items: hits.slice(0, limit), total: hits.length };
}
