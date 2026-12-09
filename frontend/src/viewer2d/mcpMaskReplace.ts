/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 外部からの画素置換（createMaskedSeries）の 2D 窓側。画素・マスク・保存は画面の［画素置換…］と同じ関数を使う。
 *
 * 事前検査（dryRun）で読んだ内容を 1 つだけ持ち、承認の後の本実行は、選択と引数が同じときだけそれを保存する
 * （利用者が確認した内容と違うものを作らない）。失敗は固定の符号だけを返す（例外の文は患者情報を含み得る）。
 */
import { validateAction, type ActionResult } from "../assistant/actions/registry";
import { checkValue, maskedSeriesName, toModalityValue, type GapFill, type ReplaceSide } from "../viewer/maskReplace";
import { filledMaskOf, loadMaskReplaceSource, saveMaskedSeries, type MaskReplaceContext, type MaskReplaceSource } from "../viewer/maskReplaceSource";
import type { RoiOperand } from "../viewer/roiBooleanOps";
import type { MaskReplaceContextResult } from "../viewer/viewerCommands";
import type { ReplaceTargets } from "./replaceTargets";

/** 読んだ内容を捨てるまでの時間。main の確認の自動取り消し（120 秒）より長くする。 */
export const HOLD_MS = 180_000;

export interface MaskReplaceRunnerDeps {
  allowed(): boolean;
  selection(): ReplaceTargets | null;
  context(operands: RoiOperand[]): MaskReplaceContextResult;
  t(key: string, vars?: Record<string, string | number>): string;
  load?: typeof loadMaskReplaceSource;
  save?: typeof saveMaskedSeries;
}

export interface MaskReplaceCommand {
  params: unknown;
  dryRun: boolean;
  approved: boolean;
  choice?: GapFill;
}

interface Held {
  key: string;
  source: MaskReplaceSource;
  seriesName: string;
}

const fail = (error: string): ActionResult => ({ ok: false, error });

/** 前景のあるスライス（0 始まりのスタック番号）。 */
function roiSliceList(source: MaskReplaceSource): number[] {
  const len = source.layout.cols * source.layout.rows;
  return source.slices.flatMap((_, s) => (source.structures.some((st) => st.fg.subarray(s * len, (s + 1) * len).includes(1)) ? [s] : []));
}

const gapSliceList = (source: MaskReplaceSource) => [...new Set(source.gaps.map((g) => g.slice))].sort((a, b) => a - b);

export function createMaskReplaceRunner(deps: MaskReplaceRunnerDeps): (cmd: MaskReplaceCommand) => Promise<ActionResult> {
  const load = deps.load ?? loadMaskReplaceSource;
  const save = deps.save ?? saveMaskedSeries;
  let held: Held | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;

  const drop = () => {
    held = null;
    clearTimeout(timer);
  };

  /** 今の選択と対象。確認の前後で変わっていないかは `key` で比べる。 */
  function current(side: ReplaceSide, value: number): { error: string } | { key: string; context: MaskReplaceContext; targets: ReplaceTargets } {
    const targets = deps.selection();
    if (!targets || targets.rois.length === 0) return { error: "no-selected-roi" };
    if (!targets.canReplace) return { error: "replace-not-area" };
    const res = deps.context(targets.rois.map((r) => r.operand));
    if (!res.ok) return { error: `replace-${res.reason}` };
    const c = res.context;
    return { key: JSON.stringify([side, value, targets.rois, c.studyUid, c.seriesUid, c.imageIds]), context: c, targets };
  }

  async function inspect(side: ReplaceSide, value: number): Promise<ActionResult> {
    drop();
    const now = current(side, value);
    if ("error" in now) return fail(now.error);
    const source = await load(now.context, now.targets.rois);
    if (typeof source === "string") return fail(`replace-${source}`);
    const stored = toModalityValue(source.stats, value, source.suvScale);
    const check = checkValue(source.stats, stored.value);
    if (!check.ok) return fail(`value-${check.reason}`);

    const roi = roiSliceList(source);
    const gaps = gapSliceList(source);
    const instances = source.slices.filter(Boolean).length;
    const roundedValue = stored.rounded ? Number((stored.value * source.suvScale).toPrecision(5)) : null;
    const seriesName = maskedSeriesName(source.context.seriesDescription, side, String(roundedValue ?? value), source.unit, deps.t);
    held = { key: now.key, source, seriesName };
    timer = setTimeout(drop, HOLD_MS);
    return {
      ok: true,
      confirm: {
        sourceName: source.context.seriesDescription,
        modality: source.context.modality,
        seriesName,
        roiNames: source.roiNames,
        side,
        value,
        unit: source.unit,
        storedUnit: source.storedUnit,
        calibrated: source.suvScale !== 1,
        roundedValue,
        errorBound: check.exact ? null : Number((check.errorBound * source.suvScale).toPrecision(2)),
        instances,
        roiSliceCount: roi.length,
        roiFirst: (roi[0] ?? 0) + 1,
        roiLast: (roi[roi.length - 1] ?? 0) + 1,
        restCount: instances - new Set([...roi, ...gaps]).size,
        gaps: gaps.map((s) => s + 1),
        emptyShape: gaps.length ? filledMaskOf(source, "shape").empty.map((s) => s + 1) : [],
      },
    };
  }

  async function execute(side: ReplaceSide, value: number, choice: GapFill | undefined): Promise<ActionResult> {
    const h = held;
    drop();
    const now = current(side, value);
    if (!h || "error" in now || now.key !== h.key) return fail("selection-changed");
    const { source } = h;
    const gaps = gapSliceList(source);
    if (gaps.length && !choice) return fail("fill-required");
    const gapFill = gaps.length ? choice! : null;
    const res = await save(source, { side, value, gapFill, seriesDescription: h.seriesName });
    if (!res.ok) return fail("save-failed");
    const stored = toModalityValue(source.stats, value, source.suvScale);
    const check = checkValue(source.stats, stored.value);
    return {
      ok: true,
      masked: {
        studyUid: source.context.studyUid,
        seriesUid: res.seriesInstanceUid,
        instances: res.instanceCount,
        roiSlices: roiSliceList(source).length,
        gapSlices: gaps.length,
        gapFill,
        side,
        storedValue: stored.value,
        unit: source.storedUnit,
        exact: check.ok && check.exact,
        ...(check.ok && !check.exact ? { errorBound: check.errorBound } : {}),
        seriesDescription: h.seriesName,
        roiNames: source.roiNames,
      },
    };
  }

  return async (cmd) => {
    const v = validateAction("createMaskedSeries", cmd.params);
    if (!v.ok) return v;
    if (!cmd.dryRun && !cmd.approved) return fail("approval-required");
    if (!deps.allowed()) return fail("replace-mode");
    if (busy) return fail("busy");
    busy = true;
    const side = v.params.side as ReplaceSide;
    const value = v.params.value as number;
    try {
      return cmd.dryRun ? await inspect(side, value) : await execute(side, value, cmd.choice);
    } catch {
      return fail(cmd.dryRun ? "replace-load" : "save-failed");
    } finally {
      busy = false;
    }
  };
}
