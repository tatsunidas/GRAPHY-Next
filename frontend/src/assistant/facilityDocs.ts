/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// アシスタントが「施設の資料」を探すための断片。施設の設定ファイル（リンク集・参照カード）の項目 1 つが断片 1 つ。
// 製品の操作マニュアル（docsBundle.ts）とは別の検索対象で、混ぜない。リンク先のページの中身は取得しない（設定にある文字列だけ）。
import type { FacilityConfig, FacilityGroup, FacilityItem } from "../settings/facilityView";
import type { DocChunk } from "./docsIndex";

export interface FacilityChunk extends DocChunk {
  item: FacilityItem;
  /** 親のグループの題名の並び（外側から）。 */
  path: string[];
}

export const FACILITY_FILE = "facility";

/** 設定 → 断片。見出しは「親グループ › … › 項目の題名」、本文はメモ・カード本文・URL。 */
export function facilityChunks(config: FacilityConfig | null): FacilityChunk[] {
  const out: FacilityChunk[] = [];
  const walk = (gs: FacilityGroup[], path: string[]) => {
    for (const g of gs) {
      const here = [...path, g.title];
      for (const item of g.items) {
        out.push({
          file: FACILITY_FILE,
          heading: [...here, item.title].join(" › "),
          text: [item.note, item.body, item.url].filter((s): s is string => !!s).join("\n"),
          item,
          path: here,
        });
      }
      walk(g.groups, here);
    }
  };
  if (config) walk(config.groups, []);
  return out;
}
