/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「現在の配置をプロトコルとして保存」の下書き。並んでいるタイルから規則を作る。**純関数だけ**。
 *
 * <p>規則の指定の仕方は、同じ検査に適用して同じ並びになるものを既定にする。説明は部分一致なので、
 * 「T1」は「T1 post」にも当たる。その場合はシリーズ番号に切り替える。
 */
import { classifySeriesRenderability } from "../viewer/seriesRenderable";
import {
  arrange,
  MAX_TEXT,
  normalizeText,
  parseHangingProtocol,
  type HangingGrid,
  type HangingProtocol,
  type HangingSeriesRule,
  type ParseResult,
} from "./hangingProtocol";
import type { HangingPlanSeries } from "./hangingApply";

export interface DraftTile<S> {
  studyUid: string;
  series: S;
  /** 連結・一時タイル（保管庫の 1 シリーズに対応しない）。 */
  virtual: boolean;
}

export interface DraftSkipped {
  otherStudy: number;
  virtual: number;
  duplicate: number;
}

/** 保存の対象にするシリーズを、並んでいる順に取り出す。 */
export function pickDraftSeries<S extends HangingPlanSeries>(
  tiles: readonly DraftTile<S>[],
  studyUid: string,
): { series: S[]; skipped: DraftSkipped } {
  const skipped: DraftSkipped = { otherStudy: 0, virtual: 0, duplicate: 0 };
  const seen = new Set<string>();
  const series: S[] = [];
  for (const tile of tiles) {
    if (tile.virtual) skipped.virtual++;
    else if (tile.studyUid !== studyUid) skipped.otherStudy++;
    else if (seen.has(tile.series.seriesInstanceUid)) skipped.duplicate++;
    else {
      seen.add(tile.series.seriesInstanceUid);
      series.push(tile.series);
    }
  }
  return { series, skipped };
}

export type DraftBy = "description" | "number" | "modality";

export interface DraftSlot {
  by: DraftBy;
  description: string;
  /** 入力欄の値そのまま（空もありうる）。 */
  number: string;
  modality: string;
}

export function slotRule(slot: DraftSlot): HangingSeriesRule {
  const rule: HangingSeriesRule = {};
  if (slot.modality.trim()) rule.modality = slot.modality.trim();
  if (slot.by === "description") rule.descriptionContains = slot.description.trim();
  if (slot.by === "number") rule.numberEquals = slot.number.trim() === "" ? NaN : Number(slot.number);
  return rule;
}

const usableRule = (r: HangingSeriesRule): boolean =>
  (r.descriptionContains === undefined || normalizeText(r.descriptionContains) !== "") &&
  (r.numberEquals === undefined || Number.isInteger(r.numberEquals)) &&
  Object.keys(r).length > 0;

/**
 * 各スロットがこの検査でどのシリーズを選ぶか（適用と同じ順に取り合う）。書きかけで使えない規則と、
 * 合うシリーズが無いスロットは null。
 */
export function previewSlots<S extends HangingPlanSeries>(slots: readonly DraftSlot[], all: readonly S[]): (S | null)[] {
  const images = all.filter(
    (s) => classifySeriesRenderability({ sopClassUid: s.sopClassUid ?? null, modality: s.modality ?? null }).renderable,
  );
  const rules = slots.map(slotRule);
  const usable = rules.filter(usableRule);
  const protocol: HangingProtocol = {
    id: "preview", name: "preview", version: 1, match: {}, slots: usable.map((series) => ({ series })),
    grid: { rows: 0, cols: 0 }, extra: {},
  };
  const a = arrange(protocol, images, { portrait: false });
  const unfilled = new Set(a.unfilledSlots);
  let used = 0;
  let index = 0;
  return rules.map((r) => {
    if (!usableRule(r)) return null;
    if (unfilled.has(index++)) return null;
    const uid = a.seriesUids[used++];
    return images.find((s) => s.seriesInstanceUid === uid) ?? null;
  });
}

/** 並んでいるシリーズから、同じ並びを再現する指定の仕方を選ぶ。 */
export function suggestSlots<S extends HangingPlanSeries>(wanted: readonly S[], all: readonly S[]): DraftSlot[] {
  const slots: DraftSlot[] = [];
  wanted.forEach((s, i) => {
    const base = {
      description: (s.seriesDescription ?? "").trim().slice(0, MAX_TEXT),
      number: s.seriesNumber == null ? "" : String(s.seriesNumber),
      modality: s.modality ?? "",
    };
    const kinds: DraftBy[] = [];
    if (normalizeText(base.description) !== "") kinds.push("description");
    if (base.number !== "") kinds.push("number");
    kinds.push("modality");
    const by = kinds.find((k) => previewSlots([...slots, { ...base, by: k }], all)[i]?.seriesInstanceUid === s.seriesInstanceUid);
    slots.push({ ...base, by: by ?? kinds[0] });
  });
  return slots;
}

export interface DraftForm {
  name: string;
  /** カンマ区切り。空なら条件にしない。 */
  modality: string;
  /** null なら条件にしない。 */
  studyText: string | null;
  slots: DraftSlot[];
  grid: HangingGrid;
  gridPortrait: HangingGrid | null;
}

/** 下書きから保存する形を作る。検証は取り込みと同じ {@link parseHangingProtocol}。 */
export function buildProtocol(id: string, form: DraftForm, keep: Record<string, unknown> = {}): ParseResult {
  const modality = form.modality.split(",").map((m) => m.trim()).filter(Boolean);
  const match: Record<string, unknown> = {};
  if (modality.length > 0) match.modality = modality;
  if (form.studyText !== null) match.studyDescriptionContains = form.studyText.trim();
  return parseHangingProtocol({
    ...keep,
    id,
    name: form.name.trim(),
    version: 1,
    match,
    slots: form.slots.map((s) => ({ series: slotRule(s) })),
    grid: form.grid,
    ...(form.gridPortrait ? { gridPortrait: form.gridPortrait } : {}),
  });
}

/** 新しい保存キーの id。名前は日本語がありうるので、時刻から作る。 */
export const newProtocolId = (now: number): string => `p-${now.toString(36)}`;
