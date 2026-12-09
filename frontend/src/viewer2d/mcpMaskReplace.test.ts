import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGaps, maskedSeriesName } from "../viewer/maskReplace";
import type { MaskReplaceSource } from "../viewer/maskReplaceSource";
import type { RoiRow } from "../viewer/roiRows";
import { createMaskReplaceRunner, HOLD_MS, type MaskReplaceRunnerDeps } from "./mcpMaskReplace";
import { replaceTargets, type ReplaceTargets } from "./replaceTargets";

vi.mock("../viewer/maskReplaceSource", async () => {
  const { fillGaps } = await import("../viewer/maskReplace");
  return {
    filledMaskOf: (s: MaskReplaceSource, f: "shape" | "or" | "none") => fillGaps(s.structures, s.gaps, s.layout, f),
    loadMaskReplaceSource: vi.fn(),
    saveMaskedSeries: vi.fn(),
  };
});

const context = { studyUid: "1.2.3.4", seriesUid: "1.2.3.5", seriesDescription: "CT", modality: "CT", imageIds: ["a", "b", "c", "d"] };
const targets: ReplaceTargets = { rois: [{ operand: { kind: "painted", maskId: "m", segIndex: undefined }, name: "liver" }], canReplace: true };

/** 4×1 の 4 枚。`on` のスライスに ROI がある。 */
function source(on: number[], over: Partial<MaskReplaceSource> = {}): MaskReplaceSource {
  const fg = new Uint8Array(16);
  for (const s of on) fg[s * 4 + 1] = 1;
  const layout = { cols: 4, rows: 1, order: [0, 1, 2, 3], positions: [0, 1, 2, 3] };
  const structures = [{ name: "liver", fg }];
  return {
    context, roiNames: ["liver"], structures, layout, gaps: findGaps(structures, layout),
    slices: [0, 1, 2, 3].map(() => ({}) as never), stats: { min: -1000, max: 100, integral: true },
    suvScale: 1, unit: "HU", storedUnit: "HU", ...over,
  } as MaskReplaceSource;
}

function make(over: Partial<MaskReplaceRunnerDeps> = {}, src = source([1])) {
  const state = { selection: targets as ReplaceTargets | null };
  const save = vi.fn(async () => ({ ok: true as const, seriesInstanceUid: "1.2.3.9", instanceCount: 4 }));
  const load = vi.fn(async () => src);
  const run = createMaskReplaceRunner({
    allowed: () => true,
    selection: () => state.selection,
    context: () => ({ ok: true, context }),
    t: (key, vars) => `${key}:${vars?.value}`,
    load,
    save,
    ...over,
  });
  const params = { side: "outside", value: -1000 };
  return {
    state, save, load,
    dry: (p: unknown = params) => run({ params: p, dryRun: true, approved: false }),
    exec: (choice?: "shape" | "or" | "none", p: unknown = params) => run({ params: p, dryRun: false, approved: true, choice }),
    unapproved: () => run({ params: params, dryRun: false, approved: false }),
  };
}

describe("createMaskReplaceRunner", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("確認用の値を返し、承認の後は画面と同じ関数へ同じ内容を渡す", async () => {
    const m = make();
    const pre = await m.dry();
    expect(pre).toMatchObject({ ok: true, confirm: { instances: 4, roiSliceCount: 1, roiFirst: 2, roiLast: 2, restCount: 3, gaps: [], unit: "HU", calibrated: false, roundedValue: null, errorBound: null } });
    expect(m.save).not.toHaveBeenCalled();
    const res = await m.exec();
    expect(res).toMatchObject({ ok: true, masked: { seriesUid: "1.2.3.9", instances: 4, roiSlices: 1, gapSlices: 0, gapFill: null, storedValue: -1000, unit: "HU", exact: true } });
    expect(m.save).toHaveBeenCalledWith(expect.objectContaining({ context }), { side: "outside", value: -1000, gapFill: null, seriesDescription: maskedSeriesName("CT", "outside", "-1000", "HU", (k, v) => `${k}:${v.value}`) });
    expect(m.load).toHaveBeenCalledTimes(1);
  });

  it("欠けがあれば、埋め方は choice からだけ決まる", async () => {
    const m = make({}, source([0, 2]));
    expect(await m.dry()).toMatchObject({ confirm: { gaps: [2], restCount: 1, emptyShape: [] } });
    expect(await m.exec()).toEqual({ ok: false, error: "fill-required" });
    expect(m.save).not.toHaveBeenCalled();
    await m.dry();
    expect(await m.exec("or")).toMatchObject({ masked: { gapFill: "or", gapSlices: 1 } });
    expect(m.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gapFill: "or" }));
    // 引数に埋め方は無い
    expect(await m.dry({ side: "outside", value: 0, gapFill: "or" })).toEqual({ ok: false, error: "unknown-param:gapFill" });
  });

  it("選択・面でない ROI・表示・環境・値の拒否", async () => {
    const m = make();
    m.state.selection = null;
    expect(await m.dry()).toEqual({ ok: false, error: "no-selected-roi" });
    m.state.selection = { rois: [], canReplace: false };
    expect(await m.dry()).toEqual({ ok: false, error: "no-selected-roi" });
    m.state.selection = { ...targets, canReplace: false };
    expect(await m.dry()).toEqual({ ok: false, error: "replace-not-area" });
    expect(await make({ allowed: () => false }).dry()).toEqual({ ok: false, error: "replace-mode" });
    expect(await make({ context: () => ({ ok: false, reason: "thickSlab" }) }).dry()).toEqual({ ok: false, error: "replace-thickSlab" });
    expect(await make({ load: async () => "color" }).dry()).toEqual({ ok: false, error: "replace-color" });
    expect(await make().dry({ side: "outside", value: 0.5 })).toEqual({ ok: false, error: "value-integer-range" });
    expect(await make().unapproved()).toEqual({ ok: false, error: "approval-required" });
  });

  it("確認の後に選択・引数が変わったら作らない。時間が経った内容も使わない", async () => {
    const m = make();
    await m.dry();
    m.state.selection = { rois: [{ ...targets.rois[0], name: "other" }], canReplace: true };
    expect(await m.exec()).toEqual({ ok: false, error: "selection-changed" });
    m.state.selection = targets;
    await m.dry();
    expect(await m.exec(undefined, { side: "inside", value: -1000 })).toEqual({ ok: false, error: "selection-changed" });
    await m.dry();
    vi.advanceTimersByTime(HOLD_MS + 1);
    expect(await m.exec()).toEqual({ ok: false, error: "selection-changed" });
    expect(m.save).not.toHaveBeenCalled();
  });

  it("保存の失敗の本文は返さない", async () => {
    const m = make({ save: async () => ({ ok: false, error: "500 SECRET" }) });
    await m.dry();
    expect(await m.exec()).toEqual({ ok: false, error: "save-failed" });
    const t = make({ save: async () => { throw new Error("SECRET"); } });
    await t.dry();
    expect(await t.exec()).toEqual({ ok: false, error: "save-failed" });
  });

  it("実行中に重ねて呼ぶと busy", async () => {
    let release!: (s: MaskReplaceSource) => void;
    const m = make({ load: () => new Promise<MaskReplaceSource>((r) => { release = r; }) });
    const first = m.dry();
    expect(await m.dry()).toEqual({ ok: false, error: "busy" });
    release(source([1]));
    expect(await first).toMatchObject({ ok: true });
  });
});

describe("replaceTargets", () => {
  const painted = { rowKind: "painted", maskId: "m", segIndex: 2, single: false, name: "p" } as unknown as RoiRow;
  const area = { rowKind: "shape", kind: "area", uid: "u1", tool: "RectangleROI" } as unknown as RoiRow;
  const line = { rowKind: "shape", kind: "line", uid: "u2", tool: "SplineROI" } as unknown as RoiRow;

  it("塗りと面の図形だけが対象。名前は付けた名前、無ければツール名", () => {
    expect(replaceTargets([painted, area], () => undefined)).toEqual({
      canReplace: true,
      rois: [
        { operand: { kind: "painted", maskId: "m", segIndex: 2 }, name: "p" },
        { operand: { kind: "shape", uid: "u1" }, name: "RectangleROI" },
      ],
    });
    expect(replaceTargets([area], () => "肝").rois[0].name).toBe("肝");
    expect(replaceTargets([area, line], () => undefined).canReplace).toBe(false);
    expect(replaceTargets([], () => undefined).canReplace).toBe(false);
  });
});
