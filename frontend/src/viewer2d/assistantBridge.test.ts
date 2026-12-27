import { executeExportImage, executeMaskReplace, executeSaveSc, type ExportImageReply, type MaskReplaceDeps, type SaveScReply } from "./assistantBridge";
import { describe, expect, it, vi } from "vitest";
import { executeCaptureView, executeCommand, type BridgeDeps } from "./assistantBridge";
import { createPaintedHandles } from "./paintedHandles";
import { buildTools, projectState, validateAction, validateProposal } from "../assistant/actions/registry";

function makeDeps(over: Partial<BridgeDeps> = {}) {
  const calls: string[] = [];
  const cmds = new Proxy({}, { get: (_t, k) => (...a: unknown[]) => calls.push(`${String(k)}(${a.join(",")})`) });
  const deps: BridgeDeps = {
    targets: () => ["t1"],
    allTiles: () => ["t1", "t2"],
    readInfo: () =>
      ({ sliceIndex: 7, sliceCount: 50, modality: "CT", patientKey: "PID123", studyUid: "1.2.3", seriesUid: "1.2.4", imageId: "wadouri:http://x/1.2.3", apiBase: "http://localhost:1", seriesLabel: "TARO YAMADA CT", t: 1, tCount: 3, c: 0, cCount: 2, tLabel: "TARO PHASE" }) as never,
    readView: () => ({ windowCenter: 40, windowWidth: 400, unit: "HU", colormap: null, invert: false, flipH: false, flipV: false, rotation: 0, zoom: 1 }) as never,
    readOrientation: () => ({ orientation: "native", loading: false, available: true, sliceCount: 50 }),
    readNavigator: () => ({ available: true, open: false, nT: 3, nZ: 50, nC: 2, c: 0, missing: [{ t: 1, z: 4 }], labels: ["TARO PHASE", "B", "C"] }),
    readRois: () => [],
    captureTile: async () => null,
    run: (_ids, fn) => fn(cmds as never),
    runSeries: (_ids, fn) => fn({ goTo: (d: unknown) => calls.push(`goTo(${JSON.stringify(d)})`) } as never),
    activeTool: () => "WindowLevel",
    layoutCols: () => 2,
    setTool: (t) => calls.push(`setTool(${t})`),
    setLayoutCols: (n) => calls.push(`setLayoutCols(${n})`),
    presets: () => [{ key: "lung", label: "肺野", center: -600, width: 1500 }],
    toolId: (s) => (s === "windowLevel" ? "WindowLevel" : s === "pan" ? "Pan" : s),
    createRoi: (id, req) => {
      calls.push(`createRoi(${id},${JSON.stringify(req)})`);
      return { ok: true, roiUid: "uid-1", centerLps: [0, 0, 0] };
    },
    removeAssistantRoi: (uid) => {
      calls.push(`removeAssistantRoi(${uid})`);
      return uid === "uid-1";
    },
    handles: createPaintedHandles(),
    readPainted: () => [],
    maskToContours: (id, maskId, segIndex, name) => {
      calls.push(`maskToContours(${id},${maskId},${segIndex},${name})`);
      return { ok: true, created: 2, slices: 2, holes: 1, failed: 0, uids: ["uid-1", "uid-2"] };
    },
    setMaskVisible: (maskId, segIndex, visible) => calls.push(`setMaskVisible(${maskId},${segIndex},${visible})`),
    readPoints: () => [],
    goToPoint: () => ({ moved: 1, restore: () => calls.push("restore") }),
    ...over,
  };
  return { deps, calls };
}

describe("validateAction", () => {
  it("accepts in-range values", () => {
    expect(validateAction("setWindowLevel", { center: 40, width: 400 }).ok).toBe(true);
    expect(validateAction("goToSlice", { index: 0 }).ok).toBe(true);
    expect(validateAction("rotate90", {}).ok).toBe(true);
  });
  it("rejects NaN, out of range, wrong types, unknown keys and ids", () => {
    for (const [id, a] of [
      ["setWindowLevel", { center: NaN, width: 400 }],
      ["setWindowLevel", { center: 40, width: 0 }],
      ["setWindowLevel", { center: 40, width: Infinity }],
      ["setWindowLevel", { center: "40", width: 400 }],
      ["setWindowLevel", { center: 40 }],
      ["goToSlice", { index: 1.5 }],
      ["goToSlice", { index: -1 }],
      ["setLayout", { cols: 9 }],
      ["setLayout", { cols: -1 }],
      ["setLayout", { cols: 1.5 }],
      ["setTool", { tool: "brush" }],
      ["rotate90", { times: 4 }],
      ["flipH", { extra: 1 }],
    ] as const) expect(validateAction(id, a).ok, `${id} ${JSON.stringify(a)}`).toBe(false);
  });
  it("data-changing ids are not in the registry (clearMeasurements は effect:write として別に入れた。承認が要る)", () => {
    for (const id of ["saveSegmentation", "clearRois", "saveDerivedSeries", "deleteStudy", "getState", "fit", "__proto__"])
      expect(validateAction(id, {})).toEqual({ ok: false, error: "unknown-action" });
  });
  it("tools list has every action plus getState and propose_steps, with valid names", () => {
    const names = buildTools().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["getState", "propose_steps", "setWindowLevel", "goToSlice"]));
    expect(names.every((n) => /^[A-Za-z0-9_-]{1,64}$/.test(n))).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
  it("validateProposal", () => {
    expect(validateProposal({ title: "t", steps: ["a"] }).ok).toBe(true);
    expect(validateProposal({ title: "", steps: ["a"] }).ok).toBe(false);
    expect(validateProposal({ title: "t", steps: [] }).ok).toBe(false);
    expect(validateProposal({ title: "t", steps: [1] }).ok).toBe(false);
  });
});

describe("projectState (PHI allow-list)", () => {
  const { deps } = makeDeps();
  const state = (labels: boolean) => {
    const r = executeCommand(deps, { kind: "getState", includeLabels: labels });
    expect(r.ok).toBe(true);
    return (r as { state: Record<string, unknown> }).state;
  };
  it("never contains identifiers", () => {
    const s = JSON.stringify(state(true));
    for (const secret of ["PID123", "1.2.3", "1.2.4", "wadouri", "localhost", "patientKey", "studyUid", "apiBase"]) expect(s).not.toContain(secret);
  });
  it("seriesLabel only for local", () => {
    expect(JSON.stringify(state(false))).not.toContain("YAMADA");
    expect(JSON.stringify(state(true))).toContain("YAMADA");
  });
  it("ignores unknown extra keys on a tile", () => {
    const s = projectState({ tiles: [{ modality: "CT", patientName: "X", studyUid: "9" }] }, { includeLabels: true });
    expect(JSON.stringify(s)).not.toMatch(/patientName|studyUid|"9"/);
  });
  it("tiles are ordinals", () => {
    expect((state(false).tiles as { tile: string }[]).map((t) => t.tile)).toEqual(["tile1", "tile2"]);
  });
});

describe("executeCommand", () => {
  it("setWindowLevel runs and returns an inverse with previous values", () => {
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "setWindowLevel", params: { center: 100, width: 200 } });
    expect(calls).toContain("setWindowLevel(100,200)");
    expect(r).toEqual({ ok: true, inverse: [{ id: "setWindowLevel", params: { center: 40, width: 400 } }] });
  });
  it("invalid args do not touch the viewer", () => {
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "setWindowLevel", params: { center: 0, width: -5 } });
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });
  it("unknown / data ids are refused without calling", () => {
    const { deps, calls } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "clearRois" }).ok).toBe(false);
    expect(calls).toEqual([]);
  });
  it("preset by key and by label; unknown preset refused", () => {
    const a = makeDeps();
    expect(executeCommand(a.deps, { kind: "action", id: "applyWlPreset", params: { name: "LUNG" } }).ok).toBe(true);
    expect(a.calls).toContain("setWindowLevel(-600,1500)");
    const b = makeDeps();
    expect(executeCommand(b.deps, { kind: "action", id: "applyWlPreset", params: { name: "肺野" } }).ok).toBe(true);
    const c = makeDeps();
    expect(executeCommand(c.deps, { kind: "action", id: "applyWlPreset", params: { name: "nope" } })).toEqual({ ok: false, error: "unknown-preset" });
    expect(c.calls).toEqual([]);
  });
  it("モダリティ指定のあるプリセットは、タイル側の判定を通す", () => {
    const { deps, calls } = makeDeps();
    const withModality = { ...deps, presets: () => [{ key: "pt", label: "pt", center: 3, width: 6, modality: "PT" }] };
    expect(executeCommand(withModality, { kind: "action", id: "applyWlPreset", params: { name: "pt" } }).ok).toBe(true);
    expect(calls.some((c) => c.startsWith("applyWlPreset("))).toBe(true);
    expect(calls.some((c) => c.startsWith("setWindowLevel("))).toBe(false);
  });
  it("rotate90 times:n inverts with 4-n", () => {
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "rotate90", params: { times: 3 } });
    expect(calls.filter((c) => c.startsWith("rotate90")).length).toBe(3);
    expect(r).toMatchObject({ inverse: [{ id: "rotate90", params: { times: 1 } }] });
  });
  it("setOrientation: 非対話（interactive:false）で依頼し、逆操作は今の向きに戻す。値の範囲外は検証で落ちる", () => {
    const calls: string[] = [];
    const { deps } = makeDeps({
      readOrientation: () => ({ orientation: "axial", loading: false, available: true, sliceCount: 80 }),
      runSeries: (_ids, fn) => fn({ setOrientation: (o: string, opts: unknown) => calls.push(`setOrientation(${o},${JSON.stringify(opts)})`) } as never),
    });
    const r = executeCommand(deps, { kind: "action", id: "setOrientation", params: { orientation: "coronal" } });
    expect(calls).toEqual(['setOrientation(coronal,{"interactive":false})']);
    expect(r).toMatchObject({ ok: true, inverse: [{ id: "setOrientation", params: { orientation: "axial" } }] });
    expect(validateAction("setOrientation", { orientation: "oblique" }).ok).toBe(false);
    expect(validateAction("setOrientation", {}).ok).toBe(false);
  });
  it("setOrientation: 使えないタイルには何も依頼せず reformat-unavailable（原画像へ戻す操作は常に通る）", () => {
    const calls: string[] = [];
    const { deps } = makeDeps({
      readOrientation: () => ({ orientation: "native", loading: false, available: false, reason: "modality", sliceCount: 1 }),
      runSeries: (_ids, fn) => fn({ setOrientation: (o: string) => calls.push(o) } as never),
    });
    expect(executeCommand(deps, { kind: "action", id: "setOrientation", params: { orientation: "sagittal" } })).toEqual({ ok: false, error: "reformat-unavailable" });
    expect(calls).toEqual([]);
    expect(executeCommand(deps, { kind: "action", id: "setOrientation", params: { orientation: "native" } }).ok).toBe(true);
    expect(calls).toEqual(["native"]);
  });
  it("getState に orientation / reformatAvailable が出て、理由や患者情報は出ない", () => {
    const { deps } = makeDeps({ readOrientation: () => ({ orientation: "coronal", loading: true, available: true, sliceCount: 64 }) });
    const r = executeCommand(deps, { kind: "getState" }) as { ok: true; state: { tiles: Record<string, unknown>[] } };
    expect(r.state.tiles[0]).toMatchObject({ orientation: "coronal", reformatAvailable: true, reformatLoading: true });
    expect(JSON.stringify(r.state)).not.toMatch(/PID123|YAMADA|1\.2\.3/);
  });
  it("getState に orientationScheme（人／四足の符号だけ）が出る。不正な値は出ない", () => {
    const mk = (v: unknown) => makeDeps({ readOrientation: () => ({ orientation: "native", loading: false, available: true, sliceCount: 5, labelScheme: v as never }) }).deps;
    type R = { state: { tiles: Record<string, unknown>[] } };
    expect((executeCommand(mk("quadruped"), { kind: "getState" }) as unknown as R).state.tiles[0]).toMatchObject({ orientationScheme: "quadruped" });
    expect((executeCommand(mk("biped"), { kind: "getState" }) as unknown as R).state.tiles[0]).toMatchObject({ orientationScheme: "biped" });
    expect((executeCommand(mk("<script>"), { kind: "getState" }) as unknown as R).state.tiles[0]).not.toHaveProperty("orientationScheme");
  });
  it("goToSlice inverse returns to the previous slice", () => {
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "goToSlice", params: { index: 20 } });
    expect(calls).toContain('goTo({"z":20})');
    expect(r).toMatchObject({ inverse: [{ id: "goToSlice", params: { index: 7 } }] });
  });
  it("goToPhase: validates, moves T, and the inverse returns to the previous phase", () => {
    expect(validateAction("goToPhase", { index: 0 }).ok).toBe(true);
    expect(validateAction("goToPhase", { index: -1 }).ok).toBe(false);
    expect(validateAction("goToPhase", { index: 1.5 }).ok).toBe(false);
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "goToPhase", params: { index: 2 } });
    expect(calls).toContain('goTo({"t":2})');
    expect(r).toMatchObject({ inverse: [{ id: "goToPhase", params: { index: 1 } }] });
  });
  it("setPhaseMatrix: validates, opens with a channel, the inverse restores the previous state; refuses when unavailable", () => {
    expect(validateAction("setPhaseMatrix", { state: "open" }).ok).toBe(true);
    expect(validateAction("setPhaseMatrix", { state: "toggle" }).ok).toBe(false);
    expect(validateAction("setPhaseMatrix", { state: "open", channel: -1 }).ok).toBe(false);
    const nav: unknown[] = [];
    const { deps } = makeDeps({ runSeries: (_ids, fn) => fn({ setNavigator: (o: boolean, c?: number) => nav.push([o, c]) } as never) });
    const r = executeCommand(deps, { kind: "action", id: "setPhaseMatrix", params: { state: "open", channel: 1 } });
    expect(nav).toEqual([[true, 1]]);
    expect(r).toMatchObject({ inverse: [{ id: "setPhaseMatrix", params: { state: "closed", channel: 0 } }] });
    const off = makeDeps({ readNavigator: () => ({ available: false, reason: "single-phase", open: false, nT: 1, nZ: 5, nC: 1, c: 0, missing: [] }) });
    expect(executeCommand(off.deps, { kind: "action", id: "setPhaseMatrix", params: { state: "open" } })).toEqual({ ok: false, error: "navigator-unavailable" });
  });
  it("getPhaseMatrix: returns shape and missing cells; phase labels only with labels", () => {
    type R = { matrix: Record<string, unknown> };
    const { deps } = makeDeps();
    const plain = (executeCommand(deps, { kind: "getPhaseMatrix" }) as unknown as R).matrix;
    expect(plain).toMatchObject({ available: true, open: false, nT: 3, nZ: 50, nC: 2, c: 0, missing: [{ t: 1, z: 4 }] });
    expect(JSON.stringify(plain)).not.toContain("TARO");
    expect(plain).not.toHaveProperty("phaseLabels");
    const withL = (executeCommand(deps, { kind: "getPhaseMatrix", includeLabels: true }) as unknown as R).matrix;
    expect(withL.phaseLabels).toEqual(["TARO PHASE", "B", "C"]);
    const none = makeDeps({ readNavigator: () => null, targets: () => [], allTiles: () => [] });
    expect(executeCommand(none.deps, { kind: "getPhaseMatrix" })).toEqual({ ok: false, error: "no-tile" });
  });
  it("getState reports phase/channel counts; the phase label only with labels", () => {
    type R = { state: { tiles: Array<Record<string, unknown>> } };
    const { deps } = makeDeps();
    const s = (executeCommand(deps, { kind: "getState" }) as unknown as R).state.tiles[0];
    expect(s).toMatchObject({ phaseCount: 3, phase: 1, channelCount: 2, channel: 0 });
    expect(JSON.stringify(s)).not.toContain("TARO");
    expect(s).not.toHaveProperty("phaseLabel");
  });
  it("setLayout: the inverse restores the previous layout, including automatic (0), and 0 is accepted", () => {
    expect(validateAction("setLayout", { cols: 0 }).ok).toBe(true);
    expect(validateAction("setLayout", { cols: 8 }).ok).toBe(true);
    // 自動のとき: 実際の列数（getState が返す。ここでは 2）と、設定値（0 = 自動）は別。逆操作は設定値で戻す
    const auto = makeDeps({ layoutCols: () => 2, layoutSetting: () => 0 });
    expect(executeCommand(auto.deps, { kind: "action", id: "setLayout", params: { cols: 3 } })).toMatchObject({ inverse: [{ id: "setLayout", params: { cols: 0 } }] });
    expect(auto.calls).toContain("setLayoutCols(3)");
    const fixed = makeDeps({ layoutCols: () => 2, layoutSetting: () => 2 });
    // layoutSetting が無い依存は、従来どおり実際の列数で戻す
    expect(executeCommand(makeDeps({ layoutCols: () => 3 }).deps, { kind: "action", id: "setLayout", params: { cols: 1 } })).toMatchObject({ inverse: [{ id: "setLayout", params: { cols: 3 } }] });
    expect(executeCommand(fixed.deps, { kind: "action", id: "setLayout", params: { cols: 4 } })).toMatchObject({ inverse: [{ id: "setLayout", params: { cols: 2 } }] });
    // 逆操作そのもの（cols: 0）を実行すると、自動に戻る
    const back = makeDeps({ layoutCols: () => 3 });
    executeCommand(back.deps, { kind: "action", id: "setLayout", params: { cols: 0 } });
    expect(back.calls).toContain("setLayoutCols(0)");
  });
  it("setTool: inverse only when the previous tool is a display tool", () => {
    const a = makeDeps();
    expect(executeCommand(a.deps, { kind: "action", id: "setTool", params: { tool: "pan" } })).toMatchObject({ inverse: [{ id: "setTool", params: { tool: "windowLevel" } }] });
    const b = makeDeps({ activeTool: () => "Brush" });
    const r = executeCommand(b.deps, { kind: "action", id: "setTool", params: { tool: "pan" } });
    expect(r).toEqual({ ok: true, inverse: undefined });
  });
  it("no tiles → no-tile", () => {
    const { deps } = makeDeps({ targets: () => [] });
    expect(executeCommand(deps, { kind: "action", id: "flipH" })).toEqual({ ok: false, error: "no-tile" });
  });
});

describe("getMeasurements (PHI allow-list)", () => {
  const roi = (over: Record<string, unknown> = {}) => ({
    tileIndex: 1,
    roiUid: "UID-SECRET-1",
    patientKey: "PID123",
    studyUid: "1.2.3.STUDY",
    seriesUid: "1.2.4.SERIES",
    sopInstanceUid: "1.2.5.SOP",
    studyDate: "2026-01-02",
    points: [[10.5, 20.5]],
    spacing: [0.7, 0.7],
    tool: "EllipticalROI",
    label: "TARO YAMADA liver",
    sliceIndex: 12,
    visible: true,
    zScope: 12,
    measurements: { area: 123.4, mean: 55.5, stdDev: 6.1, min: 10, max: 99, unit: "HU", longAxisMm: 14.2, shortAxisMm: 9.9, hidden: "X" },
    ...over,
  });
  const run = (rois: unknown[], labels = false) => {
    const { deps } = makeDeps({ readRois: () => rois as never });
    const r = executeCommand(deps, { kind: "getMeasurements", includeLabels: labels });
    expect(r.ok).toBe(true);
    return (r as unknown as { measurements: { rois: Record<string, unknown>[]; truncated?: boolean } }).measurements;
  };
  it("passes the values the viewer shows", () => {
    expect(run([roi()]).rois[0]).toEqual({
      roi: "roi1", tile: "tile2", tool: "EllipticalROI", sliceIndex: 12, visible: true,
      areaMm2: 123.4, mean: 55.5, stdDev: 6.1, min: 10, max: 99, unit: "HU", longAxisMm: 14.2, shortAxisMm: 9.9,
    });
  });
  it("never contains identifiers, coordinates or unknown fields", () => {
    const s = JSON.stringify(run([roi()], false));
    for (const secret of ["UID-SECRET", "PID123", "STUDY", "SERIES", "SOP", "2026-01-02", "10.5", "0.7", "YAMADA", "hidden", "zScope"]) expect(s).not.toContain(secret);
  });
  it("label only for local", () => {
    expect(JSON.stringify(run([roi()], true))).toContain("YAMADA");
    expect(JSON.stringify(run([roi()], false))).not.toContain("YAMADA");
  });
  it("omits missing values instead of filling them", () => {
    const r = run([roi({ measurements: { mean: 3, unit: "HU", area: undefined, stdDev: NaN } })]).rois[0];
    expect(r).not.toHaveProperty("areaMm2");
    expect(r).not.toHaveProperty("stdDev");
    expect(r.mean).toBe(3);
  });
  it("flags an uncalibrated (raw) unit", () => {
    expect(run([roi({ measurements: { mean: 3, unit: "raw" } })]).rois[0].calibrated).toBe(false);
    expect(run([roi()]).rois[0]).not.toHaveProperty("calibrated");
  });
  it("caps at 50 and reports truncation; empty is an empty list", () => {
    const m = run(Array.from({ length: 51 }, () => roi()));
    expect(m.rois).toHaveLength(50);
    expect(m.truncated).toBe(true);
    expect(run([])).toEqual({ rois: [] });
  });
  it("is not an action and does not touch the viewer", () => {
    const { deps, calls } = makeDeps({ readRois: () => [roi()] as never });
    expect(validateAction("getMeasurements", {}).ok).toBe(false);
    executeCommand(deps, { kind: "getMeasurements" });
    expect(calls).toEqual([]);
    expect(buildTools().map((t) => t.name)).toContain("getMeasurements");
  });
});

describe("executeCaptureView", () => {
  const img = { dataUrl: "data:image/png;base64,AAAA", mimeType: "image/png" as const, w: 8, h: 8 };
  const mk = (over: Partial<BridgeDeps> = {}) => {
    const calls: Array<[string, boolean]> = [];
    const { deps } = makeDeps({
      targets: () => ["tileB"],
      allTiles: () => ["tileA", "tileB"],
      captureTile: async (id, withRoi) => {
        calls.push([id, withRoi]);
        return img;
      },
      ...over,
    });
    return { deps, calls };
  };

  it("captures the selected tile, with or without ROIs", async () => {
    const { deps, calls } = mk();
    expect(await executeCaptureView(deps, { kind: "captureView", withRoi: true })).toEqual({ ok: true, image: img });
    expect(await executeCaptureView(deps, { kind: "captureView" })).toEqual({ ok: true, image: img });
    expect(await executeCaptureView(deps, { kind: "captureView", withRoi: "yes" as unknown as boolean })).toEqual({ ok: true, image: img });
    expect(calls).toEqual([["tileB", true], ["tileB", false], ["tileB", false]]);
  });

  it("crop: passes crop=true only for a boolean true; a refusal string becomes the error and no image is returned", async () => {
    const seen: boolean[] = [];
    const { deps } = mk({ captureTile: async (_id, _w, crop) => { seen.push(crop); return crop ? "no-selected-roi" : img; } });
    expect(await executeCaptureView(deps, { kind: "captureView", crop: true })).toEqual({ ok: false, error: "no-selected-roi" });
    expect(await executeCaptureView(deps, { kind: "captureView" })).toEqual({ ok: true, image: img });
    expect(await executeCaptureView(deps, { kind: "captureView", crop: "yes" as unknown as boolean })).toEqual({ ok: true, image: img });
    expect(seen).toEqual([true, false, false]);
    const off = mk({ captureTile: async () => "roi-not-visible" });
    expect(await executeCaptureView(off.deps, { kind: "captureView", crop: true })).toEqual({ ok: false, error: "roi-not-visible" });
  });

  it("falls back to the first tile when nothing is selected", async () => {
    const { deps, calls } = mk({ targets: () => [] });
    await executeCaptureView(deps, { kind: "captureView" });
    expect(calls[0][0]).toBe("tileA");
  });

  it("reports no-tile without tiles and capture-failed when the capture fails or throws", async () => {
    expect(await executeCaptureView(mk({ targets: () => [], allTiles: () => [] }).deps, { kind: "captureView" })).toEqual({ ok: false, error: "no-tile" });
    expect(await executeCaptureView(mk({ captureTile: async () => null }).deps, { kind: "captureView" })).toEqual({ ok: false, error: "capture-failed" });
    expect(
      await executeCaptureView(mk({ captureTile: async () => { throw new Error("gl"); } }).deps, { kind: "captureView" }),
    ).toEqual({ ok: false, error: "capture-failed" });
  });

  it("is not reachable through the model-facing action path", () => {
    const { deps } = mk();
    expect(executeCommand(deps, { kind: "action", id: "captureView" })).toEqual({ ok: false, error: "unknown-action" });
  });
});

describe("createRoi / removeAssistantRoi", () => {
  const ok = { shape: "ellipse", u: 0.25, v: 0.75, radiusXmm: 20, radiusYmm: 10 };
  it("未承認は実行しない（deps を呼ばない）", () => {
    const { deps, calls } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "createRoi", params: ok })).toEqual({ ok: false, error: "approval-required" });
    expect(executeCommand(deps, { kind: "action", id: "createRoi", params: ok, approved: false })).toEqual({ ok: false, error: "approval-required" });
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([]);
  });
  it("承認つきで 1 回だけ作り、取り消し用の inverse を返す", () => {
    const { deps, calls } = makeDeps();
    const r = executeCommand(deps, { kind: "action", id: "createRoi", params: ok, approved: true });
    expect(r).toEqual({ ok: true, inverse: [{ id: "removeAssistantRoi", params: { roiUid: "uid-1" } }] });
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([
      'createRoi(t1,{"tool":"EllipticalROI","centerView":[0.25,0.75],"radiiMm":[20,10]})',
    ]);
    executeCommand(deps, { kind: "action", id: "createRoi", params: { ...ok, shape: "rectangle" }, approved: true });
    expect(calls[calls.length - 1]).toContain('"tool":"RectangleROI"');
  });
  it("範囲外・未知キー・NaN は検証で落ちて deps を呼ばない", () => {
    const { deps, calls } = makeDeps();
    for (const p of [
      { ...ok, u: 1.1 }, { ...ok, v: -0.1 }, { ...ok, radiusXmm: 0 }, { ...ok, radiusYmm: 501 }, { ...ok, u: NaN },
      { ...ok, shape: "polygon" }, { ...ok, centerLps: [0, 0, 0] }, { shape: "ellipse", u: 0.5, v: 0.5, radiusXmm: 1 },
    ])
      expect(executeCommand(deps, { kind: "action", id: "createRoi", params: p, approved: true }).ok).toBe(false);
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([]);
  });
  it("作成の失敗理由をそのまま返し、inverse は付けない", () => {
    const { deps } = makeDeps({ createRoi: () => ({ ok: false, reason: "too-large" }) });
    expect(executeCommand(deps, { kind: "action", id: "createRoi", params: ok, approved: true })).toEqual({ ok: false, error: "roi-too-large" });
  });
  it("removeAssistantRoi: 消せない uid（手描き・他者・ロック・無い）は not-removable", () => {
    const { deps } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "removeAssistantRoi", params: { roiUid: "uid-1" } })).toEqual({ ok: true, inverse: undefined });
    expect(executeCommand(deps, { kind: "action", id: "removeAssistantRoi", params: { roiUid: "hand-drawn" } })).toEqual({ ok: false, error: "not-removable" });
  });
});

describe("dryRun（main が確認の前に送る検証だけの往復）", () => {
  const ok = { shape: "ellipse", u: 0.5, v: 0.5, radiusXmm: 20, radiusYmm: 10 };
  it("write 操作: 正しい引数なら何も実行せず ok（approved も要らない）", () => {
    const { deps, calls } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "createRoi", params: ok, dryRun: true })).toEqual({ ok: true });
    expect(executeCommand(deps, { kind: "action", id: "clearMeasurements", params: {}, dryRun: true })).toEqual({ ok: true });
    expect(calls).toEqual([]);
  });
  it("write 操作: 不正な引数・対象なしは検証のエラーを返す", () => {
    const { deps } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "createRoi", params: { ...ok, u: 2 }, dryRun: true })).toEqual({ ok: false, error: "out-of-range:u" });
    const none = makeDeps({ targets: () => [] });
    expect(executeCommand(none.deps, { kind: "action", id: "createRoi", params: ok, dryRun: true })).toEqual({ ok: false, error: "no-tile" });
  });
  it("write 以外に dryRun を付けても実行されず bad-command（表示操作を空振りで成功させない）", () => {
    const { deps, calls } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "flipH", params: {}, dryRun: true })).toEqual({ ok: false, error: "bad-command" });
    expect(executeCommand(deps, { kind: "action", id: "setWindowLevel", params: { center: 1, width: 1 }, dryRun: true })).toEqual({ ok: false, error: "bad-command" });
    expect(calls).toEqual([]);
  });
});

describe("createContourRoi（多角形・自由曲線）", () => {
  const sq = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]];
  const ok = { shape: "polygon", points: sq };
  it("未承認は実行しない。承認つきで 1 回作り、割合の頂点をそのまま渡して inverse を返す", () => {
    const { deps, calls } = makeDeps();
    expect(executeCommand(deps, { kind: "action", id: "createContourRoi", params: ok })).toEqual({ ok: false, error: "approval-required" });
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([]);
    const r = executeCommand(deps, { kind: "action", id: "createContourRoi", params: ok, approved: true });
    expect(r).toEqual({ ok: true, inverse: [{ id: "removeAssistantRoi", params: { roiUid: "uid-1" } }] });
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([
      'createRoi(t1,{"tool":"PolygonROI","verticesView":[[0.2,0.2],[0.8,0.2],[0.8,0.8],[0.2,0.8]]})',
    ]);
    executeCommand(deps, { kind: "action", id: "createContourRoi", params: { ...ok, shape: "freehand" }, approved: true });
    expect(calls[calls.length - 1]).toContain('"tool":"FreehandROI"');
  });
  it("負例: 蝶ネクタイ・共線・点数不足/超過・範囲外・非配列・要素数違い・未知キーは検証で落ち、deps を呼ばない", () => {
    const { deps, calls } = makeDeps();
    const many = Array.from({ length: 65 }, (_, i) => [0.1 + (i % 8) * 0.1, 0.1 + Math.floor(i / 8) * 0.1]);
    const cases: [unknown, string][] = [
      [{ ...ok, points: [[0.2, 0.2], [0.8, 0.8], [0.8, 0.2], [0.2, 0.8]] }, "self-intersecting:points"],
      [{ ...ok, points: [[0.1, 0.1], [0.5, 0.5], [0.9, 0.9]] }, "degenerate:points"],
      [{ ...ok, points: [[0.1, 0.1], [0.1, 0.1], [0.5, 0.5], [0.5, 0.5]] }, "degenerate:points"],
      [{ ...ok, points: [[0.1, 0.1], [0.9, 0.9]] }, "out-of-range:points"],
      [{ ...ok, points: many }, "out-of-range:points"],
      [{ ...ok, points: [[0.1, 0.1], [1.1, 0.5], [0.5, 0.9]] }, "out-of-range:points"],
      [{ ...ok, points: [[0.1, 0.1], [NaN, 0.5], [0.5, 0.9]] }, "bad-param:points"],
      [{ ...ok, points: [[0.1, 0.1, 0.2], [0.9, 0.5], [0.5, 0.9]] }, "bad-param:points"],
      [{ ...ok, points: "0.1,0.1" }, "bad-param:points"],
      [{ ...ok, shape: "ellipse" }, "bad-param:shape"],
      [{ ...ok, radiusXmm: 5 }, "unknown-param:radiusXmm"],
      [{ shape: "polygon" }, "missing-param:points"],
    ];
    for (const [p, err] of cases) expect(executeCommand(deps, { kind: "action", id: "createContourRoi", params: p, approved: true }), err).toEqual({ ok: false, error: err });
    expect(calls.filter((c) => c.startsWith("createRoi"))).toEqual([]);
  });
  it("対照: 非凸の L 字は通る（検査が常に落ちているのではない）。dryRun は実行せず ok、不正は同じ理由", () => {
    const { deps, calls } = makeDeps();
    const L = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.4], [0.3, 0.4], [0.3, 0.9], [0.1, 0.9]];
    expect(executeCommand(deps, { kind: "action", id: "createContourRoi", params: { shape: "polygon", points: L }, dryRun: true })).toEqual({ ok: true });
    expect(executeCommand(deps, { kind: "action", id: "createContourRoi", params: { shape: "polygon", points: [[0.2, 0.2], [0.8, 0.8], [0.8, 0.2], [0.2, 0.8]] }, dryRun: true })).toEqual({ ok: false, error: "self-intersecting:points" });
    expect(calls).toEqual([]);
  });
  it("作成の失敗理由をそのまま返す", () => {
    const { deps } = makeDeps({ createRoi: () => ({ ok: false, reason: "off-slice" }) });
    expect(executeCommand(deps, { kind: "action", id: "createContourRoi", params: ok, approved: true })).toEqual({ ok: false, error: "roi-off-slice" });
  });
});

describe("塗りの ROI の一覧と輪郭化", () => {
  const painted = (over: Record<string, unknown> = {}) => ({ maskId: "graphy-seg-secret-1", segIndex: 1, name: "TARO YAMADA liver", slices: 2, visible: true, blocked: null, ...over });
  const byTile = (map: Record<string, ReturnType<typeof painted>[]>) => ({ readPainted: (id: string) => (map[id] ?? []) as never });
  const run = (deps: BridgeDeps, params: object, extra: object = { approved: true }) => executeCommand(deps, { kind: "action", id: "maskToContour", params, ...extra });

  it("一覧は符号だけを出し、内部の ID は出さない。名前は includeLabels のときだけ。符号は塗りが増減しても変わらない", () => {
    const map = { t1: [painted()], t2: [painted({ maskId: "graphy-seg-secret-2", segIndex: 3 })] };
    const { deps } = makeDeps(byTile(map));
    const off = executeCommand(deps, { kind: "getPaintedRois" });
    expect(off).toEqual({ ok: true, painted: { painted: [
      { mask: "m1", tile: "tile1", segment: 1, slices: 2, visible: true },
      { mask: "m2", tile: "tile2", segment: 3, slices: 2, visible: true },
    ] } });
    expect(JSON.stringify(off)).not.toMatch(/secret|YAMADA/);
    expect(JSON.stringify(executeCommand(deps, { kind: "getPaintedRois", includeLabels: true }))).toContain("TARO YAMADA liver");
    map.t1 = [];
    expect(executeCommand(deps, { kind: "getPaintedRois" })).toMatchObject({ painted: { painted: [{ mask: "m2" }] } });
  });

  it("事前検査は何も作らず、確認用の名前と枚数を返す。承認が無ければ実行しない", () => {
    const { deps, calls } = makeDeps(byTile({ t2: [painted()] }));
    expect(run(deps, { mask: "m1" }, { dryRun: true })).toEqual({ ok: true, confirm: { name: "TARO YAMADA liver", slices: 2 } });
    expect(run(deps, { mask: "m1" }, {})).toEqual({ ok: false, error: "approval-required" });
    expect(calls).toEqual([]);
  });

  it("実行は塗りを出しているタイルで行い、元を隠す。取り消しは作った輪郭だけ消して表示に戻し、2 回は効かない", () => {
    const { deps, calls } = makeDeps(byTile({ t2: [painted()] }));
    const r = run(deps, { mask: "m1" });
    expect(r).toEqual({ ok: true, inverse: [{ id: "undoMaskContours", params: { token: "u1" } }], result: { created: 2, slices: 2, holes: 1, failed: 0 } });
    expect(calls).toEqual(["maskToContours(t2,graphy-seg-secret-1,1,TARO YAMADA liver)", "setMaskVisible(graphy-seg-secret-1,1,false)"]);
    calls.length = 0;
    expect(executeCommand(deps, { kind: "action", id: "undoMaskContours", params: { token: "u1" } })).toEqual({ ok: true });
    expect(calls).toEqual(["removeAssistantRoi(uid-1)", "removeAssistantRoi(uid-2)", "setMaskVisible(graphy-seg-secret-1,1,true)"]);
    expect(executeCommand(deps, { kind: "action", id: "undoMaskContours", params: { token: "u1" } })).toEqual({ ok: false, error: "not-removable" });
  });

  it("符号を省くと、選んだタイルの塗りが 1 つのときだけ対象にする", () => {
    expect(run(makeDeps(byTile({ t1: [painted()] })).deps, {})).toMatchObject({ ok: true });
    expect(run(makeDeps(byTile({ t1: [painted(), painted({ segIndex: 2 })] })).deps, {})).toEqual({ ok: false, error: "mask-ambiguous" });
    expect(run(makeDeps(byTile({ t2: [painted()] })).deps, {})).toEqual({ ok: false, error: "mask-not-found" });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["空の塗り", { slices: 0 }, "mask-empty"],
    ["ThickSlab", { blocked: "thick-slab" }, "roi-thick-slab"],
    ["断面の組み直し", { blocked: "reformat" }, "roi-reformat"],
  ])("%s は事前検査で断り、何も呼ばない", (_n, over, error) => {
    const { deps, calls } = makeDeps(byTile({ t1: [painted(over)] }));
    executeCommand(deps, { kind: "getPaintedRois" });
    expect(run(deps, { mask: "m1" }, { dryRun: true })).toEqual({ ok: false, error });
    expect(calls).toEqual([]);
  });

  it("知らない符号は断る", () => {
    const { deps, calls } = makeDeps(byTile({ t1: [painted()] }));
    expect(run(deps, { mask: "m9" }, { dryRun: true })).toEqual({ ok: false, error: "mask-not-found" });
    expect(calls).toEqual([]);
  });
});

describe("点の ROI（目印）", () => {
  const point = (uid: string, label: string) => ({ uid, tileIndex: 0, lps: [1.234, -2, 3] as [number, number, number], visible: true, label, patientKey: "TARO", forUid: "F", seriesUid: "S" });
  const make = (n: number, over: Record<string, unknown> = {}) => makeDeps({ readPoints: () => [point("uid-a", "SECRET-A"), point("uid-b", "SECRET-B")].slice(0, n), ...over });

  it("一覧は符号と座標。内部の ID は出さず、名前は許したときだけ", () => {
    const { deps } = make(2);
    const off = JSON.stringify(executeCommand(deps, { kind: "getRefPoints" }));
    expect(off).toContain('"point":"p1","tile":"tile1","x":1.23,"y":-2,"z":3');
    expect(off).not.toMatch(/uid-|SECRET|TARO/);
    expect(JSON.stringify(executeCommand(deps, { kind: "getRefPoints", includeLabels: true }))).toContain("SECRET-B");
  });

  it("移動して、取り消すと戻る（2 度目は戻せない）", () => {
    const { deps, calls } = make(2);
    executeCommand(deps, { kind: "getRefPoints" });
    const r = executeCommand(deps, { kind: "action", id: "goToRefPoint", params: { point: "p2" } });
    expect(r).toEqual({ ok: true, inverse: [{ id: "restoreSlices", params: { token: "r1" } }], result: { moved: 1 } });
    expect(executeCommand(deps, { kind: "action", id: "restoreSlices", params: { token: "r1" } })).toEqual({ ok: true });
    expect(calls).toEqual(["restore"]);
    expect(executeCommand(deps, { kind: "action", id: "restoreSlices", params: { token: "r1" } })).toEqual({ ok: false, error: "not-removable" });
  });

  it("無い・決められない・固定中は理由を返す", () => {
    const go = (n: number, params: Record<string, unknown>, over: Record<string, unknown> = {}) => executeCommand(make(n, over).deps, { kind: "action", id: "goToRefPoint", params });
    expect(go(2, {})).toEqual({ ok: false, error: "point-ambiguous" });
    expect(go(0, {})).toEqual({ ok: false, error: "point-not-found" });
    expect(go(1, { point: "p9" })).toEqual({ ok: false, error: "point-not-found" });
    expect(go(1, {}, { goToPoint: () => null })).toEqual({ ok: false, error: "slice-locked" });
  });
});

describe("executeMaskReplace", () => {
  const bridge = { targets: () => ["tile1"] } as unknown as BridgeDeps;
  const context = { ok: true as const, context: { studyUid: "1", seriesUid: "2", seriesDescription: "x", modality: "CT", imageIds: [] } };
  const data = { seriesInstanceUid: "9", instanceCount: 3, side: "outside" as const, value: 0, gapSlices: 0, gapFill: null, seriesDescription: "x", roiNames: ["liver"] };
  const make = (over: Partial<MaskReplaceDeps> = {}) => {
    const open = vi.fn(async () => ({ ok: true as const, data }));
    const replace: MaskReplaceDeps = { selectedRoiUids: () => ["a"], roisOf: () => [{ roiUid: "a", tool: "Ellipse", label: "liver" }], context: () => context, isOpen: () => false, open, ...over };
    return { replace, open };
  };
  const cmd = { params: { side: "outside", value: 0 }, client: "c" };

  it("選んでいる図形 ROI で窓を開き、名前は指定が無ければ落とす", async () => {
    const { replace, open } = make();
    const r = await executeMaskReplace(bridge, replace, cmd);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ client: "c", side: "outside", value: 0, rois: [{ operand: { kind: "shape", uid: "a" }, name: "liver" }] }));
    expect(r).toMatchObject({ ok: true, data: { seriesDescription: "", roiNames: [] } });
    expect(await executeMaskReplace(bridge, replace, { ...cmd, includeLabels: true })).toMatchObject({ data: { roiNames: ["liver"] } });
  });

  it("対象が無い・窓が開いている・置けないときは、窓を開かない", async () => {
    for (const [over, error] of [
      [{ selectedRoiUids: () => [] }, "no-selected-roi"],
      [{ isOpen: () => true }, "busy"],
      [{ context: () => ({ ok: false as const, reason: "thick-slab" as const }) }, "replace-thick-slab"],
    ] as Array<[Partial<MaskReplaceDeps>, string]>) {
      const { replace, open } = make(over);
      expect(await executeMaskReplace(bridge, replace, cmd)).toEqual({ ok: false, error });
      expect(open).not.toHaveBeenCalled();
    }
  });
});

describe("executeSaveSc", () => {
  const ok: SaveScReply = { ok: true, data: { seriesInstanceUid: "1.2", seriesNumber: 1003, roi: true, text: true, orient: true, colorbar: false, containsPatientText: true, pixelSpacingWritten: true, seriesDescription: "YAMADA" } };
  const run = (cmd: Parameters<typeof executeSaveSc>[1], isOpen = false) => {
    const open = vi.fn(async () => ok);
    return executeSaveSc({ isOpen: () => isOpen, open }, cmd).then((r) => ({ r, open }));
  };

  it("検査を通った依頼だけ窓を開く。引数はそのまま初期値になる", async () => {
    const { r, open } = await run({ client: "c", params: { text: false, description: "記録" }, includeLabels: true });
    expect(open).toHaveBeenCalledWith({ client: "c", description: "記録", init: { roi: undefined, text: false, orient: undefined, colorbar: undefined } });
    expect(r).toEqual(ok);
  });

  it("不正な引数・窓が既に開いているときは、窓を開かずに失敗を返す", async () => {
    for (const [params, error] of [[{ text: "no" }, "bad-param:text"], [{ description: "a\nb" }, "bad-param:description"], [{ description: "x".repeat(65) }, "bad-param:description"], [{ image: "x" }, "unknown-param:image"]] as const) {
      const { r, open } = await run({ params });
      expect(r, JSON.stringify(params)).toEqual({ ok: false, error });
      expect(open).not.toHaveBeenCalled();
    }
    const busy = await run({ params: {} }, true);
    expect(busy.r).toEqual({ ok: false, error: "busy" });
    expect(busy.open).not.toHaveBeenCalled();
  });

  it("患者情報を返さない設定では、説明を空にして返す", async () => {
    const { r } = await run({ params: {}, includeLabels: false });
    expect(r.ok && r.data.seriesDescription).toBe("");
  });
});

describe("executeExportImage", () => {
  const ok: ExportImageReply = { ok: true, data: { saved: true, format: "png", content: "pixels", range: "series", count: 12, width: 512, height: 512, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: false, dicomDisplay: null } };
  const run = (cmd: Parameters<typeof executeExportImage>[1], isOpen = false) => {
    const open = vi.fn(async () => ok);
    return executeExportImage({ isOpen: () => isOpen, open }, cmd).then((r) => ({ r, open }));
  };

  it("検査を通った依頼だけ窓を開く。引数はそのまま初期値になり、結果は窓のものを返す", async () => {
    const { r, open } = await run({ client: "c", params: { content: "pixels", range: "series", format: "tiff", text: false, crop: true } });
    expect(open).toHaveBeenCalledWith({ client: "c", init: { content: "pixels", range: "series", format: "tiff", roi: undefined, text: false, orient: undefined, colorbar: undefined, crop: true } });
    expect(r).toEqual(ok);
  });

  it("引数が空でも窓を開く", async () => {
    const { r, open } = await run({ params: undefined });
    expect(open).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
  });

  it("format に dicom と dicomDisplay を渡せる。不正な dicomDisplay は拒否", async () => {
    const { open } = await run({ client: "c", params: { format: "dicom", dicomDisplay: "keep" } });
    expect(open).toHaveBeenCalledWith({ client: "c", init: expect.objectContaining({ format: "dicom", dicomDisplay: "keep" }) });
    const bad = await run({ params: { dicomDisplay: "burn" } });
    expect(bad.r).toEqual({ ok: false, error: "bad-param:dicomDisplay" });
    expect(bad.open).not.toHaveBeenCalled();
  });

  it("不正な引数（語・型・未知・パス・品質・倍率）は、窓を開かずに失敗を返す", async () => {
    for (const [params, error] of [
      [{ content: "raw" }, "bad-param:content"], [{ range: "all" }, "bad-param:range"], [{ format: "gif" }, "bad-param:format"],
      [{ roi: "yes" }, "bad-param:roi"], [{ crop: 1 }, "bad-param:crop"], [{ content: 1 }, "bad-param:content"],
      [{ path: "/tmp/x" }, "unknown-param:path"], [{ quality: 50 }, "unknown-param:quality"], [{ scale: 2 }, "unknown-param:scale"], [{ fileName: "a.png" }, "unknown-param:fileName"],
    ] as const) {
      const { r, open } = await run({ params });
      expect(r, JSON.stringify(params)).toEqual({ ok: false, error });
      expect(open).not.toHaveBeenCalled();
    }
  });

  it("窓が既に開いているときは busy で、窓を開かない", async () => {
    const { r, open } = await run({ params: {} }, true);
    expect(r).toEqual({ ok: false, error: "busy" });
    expect(open).not.toHaveBeenCalled();
  });
});
