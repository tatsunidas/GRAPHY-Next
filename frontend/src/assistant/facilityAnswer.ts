/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 「施設の資料」モードの答え。検索は製品マニュアルと同じ searchDocs（2 文字組＋語の重み）を使い、定数と前処理だけ別に持つ。
// 🔴 資料に無いときは、モデルを呼ばずに「該当なし」を返す（この関数が結果を決める。プロンプトの依頼には頼らない）。
import { searchDocs, tokenize, type DocHit } from "./docsIndex";
import type { FacilityChunk } from "./facilityDocs";

/** 1 質問で出す項目の数。実装案（案内役と同じ「上位 3 件」）。 */
export const FACILITY_K = 3;
/** 点を付ける本文の長さ。設定の本文の上限に近い値。 */
export const FACILITY_MAX_CHARS = 1500;
/** これ未満の点は返さない（製品マニュアルと同じ値）。 */
export const FACILITY_MIN_SCORE = 2;
/**
 * 質問の語（2 文字組）の**過半**が 1 つの項目に含まれることを求める（COMMON_DF と同じ「過半数」の線。データから当てた値ではない）。
 * 資料は数十項目と小さく、「カー」「ビュ」「ップ」のような別の語の断片の偶然の一致でも点が高くなる
 * （「サッカーのワールドカップ…」が「ペースメーカー」「ステップ」に当たった）。偶然の一致は質問の語の一部にしかならないので、
 * 割合で弾く。評価（facilityAnswer.test.ts）では、資料にある質問の下限 0.60・資料に無い質問の上限 0.38 の間に入る。
 */
export const FACILITY_MIN_COVERAGE = 0.5;

export type FacilityHit = DocHit & FacilityChunk & { coverage: number };

export type FacilityAnswer = { kind: "hits"; hits: FacilityHit[] } | { kind: "none" };

/** ひらがなの連続（助詞・送り仮名・語尾）を空白にして、内容語（漢字・カタカナ・英数字）だけにする。全部ひらがなの質問はそのまま。 */
export function contentQuery(q: string): string {
  const c = q.replace(/[぀-ゟ]+/g, " ");
  return tokenize(c).length ? c : q;
}

export function answerFacility(chunks: FacilityChunk[], query: string): FacilityAnswer {
  const q = contentQuery(query);
  const tokens = Array.from(new Set(tokenize(q)));
  if (!tokens.length || !chunks.length) return { kind: "none" };
  const scored = searchDocs(chunks, q, { k: chunks.length, maxChars: FACILITY_MAX_CHARS, minScore: FACILITY_MIN_SCORE }) as (DocHit & FacilityChunk)[];
  const hits: FacilityHit[] = [];
  for (const h of scored) {
    const have = new Set([...tokenize(h.text), ...tokenize(h.heading)]);
    const coverage = tokens.filter((t) => have.has(t)).length / tokens.length;
    if (coverage > FACILITY_MIN_COVERAGE) hits.push({ ...h, coverage });
  }
  return hits.length ? { kind: "hits", hits: hits.slice(0, FACILITY_K) } : { kind: "none" };
}
