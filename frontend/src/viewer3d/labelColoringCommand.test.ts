import { describe, expect, it } from "vitest";
import { executeLabelColoringCommand, labelColoringSnapshot, type LabelColoringDeps } from "./labelColoringCommand";
import type { LabelColoring, LabelColoringStatus } from "./scene3dStore";

function make(init: Partial<LabelColoring> = {}, o: { rois?: number; effective?: boolean; status?: LabelColoringStatus } = {}) {
  let cur: LabelColoring = { enabled: false, outside: "keep", ...init };
  const deps: LabelColoringDeps = {
    get: () => cur,
    set: (p) => {
      cur = { ...cur, ...p };
    },
    status: () => o.status ?? { state: "idle" },
    roiCount: () => o.rois ?? 2,
    effective: () => o.effective ?? true,
  };
  return { deps, now: () => cur };
}

describe("executeLabelColoringCommand", () => {
  it("enabled と outside を切り替え、適用後と適用前の値を返す", () => {
    const m = make();
    const r = executeLabelColoringCommand(m.deps, { params: { enabled: true, outside: "hide" } });
    expect(r).toEqual({ ok: true, data: { enabled: true, outside: "hide", effective: true, previousEnabled: false, previousOutside: "keep" } });
    expect(m.now()).toEqual({ enabled: true, outside: "hide" });
    // 戻す（前の値で同じコマンド）
    executeLabelColoringCommand(m.deps, { params: { enabled: false, outside: "keep" } });
    expect(m.now()).toEqual({ enabled: false, outside: "keep" });
  });
  it("片方だけなら、もう片方は変えない", () => {
    const m = make({ enabled: true, outside: "hide" });
    executeLabelColoringCommand(m.deps, { params: { outside: "keep" } });
    expect(m.now()).toEqual({ enabled: true, outside: "keep" });
  });
  it("引数が無い・型違い・未知の値は、状態を変えずに断る", () => {
    const m = make();
    for (const params of [undefined, {}, { enabled: "true" }, { enabled: 1 }, { outside: "HIDE" }, { outside: 1 }]) {
      const r = executeLabelColoringCommand(m.deps, { params });
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/^bad-param:/);
    }
    expect(m.now()).toEqual({ enabled: false, outside: "keep" });
  });
  it("ROI が 0 件で enabled=true は no-rois（画面のチェックが押せないのと同じ）。false と outside は通る", () => {
    const m = make({}, { rois: 0 });
    expect(executeLabelColoringCommand(m.deps, { params: { enabled: true } })).toEqual({ ok: false, error: "no-rois" });
    expect(m.now().enabled).toBe(false);
    expect(executeLabelColoringCommand(m.deps, { params: { enabled: false } }).ok).toBe(true);
    expect(executeLabelColoringCommand(m.deps, { params: { outside: "hide" } }).ok).toBe(true);
  });
  it("シネマティックがオフ・VR 以外のときも設定は保存され、effective=false を返す", () => {
    const m = make({}, { effective: false });
    const r = executeLabelColoringCommand(m.deps, { params: { enabled: true } });
    expect(r.ok).toBe(true);
    expect(r.data?.effective).toBe(false);
    expect(m.now().enabled).toBe(true);
  });
});

describe("labelColoringSnapshot（get_3d_state に載る値）", () => {
  it("ok のときだけ labelCount・textureBytes を返す", () => {
    expect(labelColoringSnapshot(make({ enabled: true }, { status: { state: "ok", count: 82, bytes: 1234 } }).deps)).toEqual({
      enabled: true, outside: "keep", effective: true, state: "ok", labelCount: 82, textureBytes: 1234,
    });
    for (const status of [{ state: "preparing", phase: "scan", done: 1, total: 5 }, { state: "oom", bytes: 9 }, { state: "too-many", count: 300 }, { state: "idle" }] as LabelColoringStatus[]) {
      const s = labelColoringSnapshot(make({ enabled: true }, { status }).deps);
      expect(s.state).toBe(status.state);
      expect(s).not.toHaveProperty("labelCount");
      expect(s).not.toHaveProperty("textureBytes");
    }
  });
  it("ROI の名前などの余計な項目を持たない", () => {
    expect(Object.keys(labelColoringSnapshot(make().deps)).sort()).toEqual(["effective", "enabled", "outside", "state"]);
  });
});
