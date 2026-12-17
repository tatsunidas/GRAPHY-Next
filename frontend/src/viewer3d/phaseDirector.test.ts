import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhaseDirector, type PhaseBlockers, type PhaseDirectorDeps } from "./phaseDirector";
import type { PhaseSource } from "./phaseVolumes";
import type { VolumeGeom } from "../viewer/labelVolume";

const G = (): VolumeGeom => ({ dims: [2, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
const NONE: PhaseBlockers = { total: 0, objects: 0, measurements: 0, endo: false, bone: false };
const sources = (n: number): PhaseSource[] => Array.from({ length: n }, (_, t) => ({ key: `t${t}`, label: `T${t + 1}`, studyUid: "S", seriesUid: "R", c: 0, t }));

function make(over: Partial<PhaseDirectorDeps> & { n?: number; geoms?: Record<number, VolumeGeom> } = {}) {
  const n = over.n ?? 4;
  const log: string[] = [];
  const built: string[] = [];
  let blockers = NONE;
  const deps: PhaseDirectorDeps = {
    sources: sources(n),
    startIndex: 0,
    hold: true,
    ensure: async (i) => {
      built.push(`b${i}`);
      return `vol${i}`;
    },
    read: (id) => {
      const i = Number(id.slice(3));
      return { values: Float32Array.of(100 * (i + 1)), geom: over.geoms?.[i] ?? G() };
    },
    currentGeom: () => G(),
    apply: (i, id, v) => log.push(`apply ${i} ${id} ${v[0]}`),
    release: (id) => log.push(`release ${id}`),
    blockers: () => blockers,
    discard: () => log.push("discard"),
    ...over,
  };
  const d = new PhaseDirector(deps);
  d.setStartVolume("vol0");
  return { d, log, built, setBlockers: (b: PhaseBlockers) => (blockers = b) };
}

describe("PhaseDirector.goTo", () => {
  it("次の時相のボリュームを用意して画素を入れ替える", async () => {
    const t = make();
    expect(await t.d.goTo(2)).toEqual({ ok: true, index: 2 });
    expect(t.log).toEqual(["apply 2 vol2 300"]);
    expect(t.d.getState().index).toBe(2);
  });
  it("範囲外・非整数は range、同じ時相は何もしない", async () => {
    const t = make();
    expect(await t.d.goTo(9)).toMatchObject({ ok: false, reason: "range" });
    expect(await t.d.goTo(1.5)).toMatchObject({ ok: false, reason: "range" });
    expect(await t.d.goTo(0)).toEqual({ ok: true, index: 0 });
    expect(t.log).toEqual([]);
  });
  it("格子が違う時相は入れ替えず、違う項目を返す（負例）", async () => {
    const bad = G();
    bad.spacing = [1, 1, 2];
    const t = make({ geoms: { 1: bad } });
    expect(await t.d.goTo(1)).toEqual({ ok: false, reason: "grid-mismatch", diff: ["spacing"] });
    expect(t.log).toEqual([]);
    expect(t.d.getState().index).toBe(0);
    expect(t.d.getState().failure).toBe("grid-mismatch");
  });
  it("格子が違うとき、保持しない設定なら作ったボリュームを外す", async () => {
    const bad = G();
    bad.dims = [3, 2, 2];
    const t = make({ hold: false, geoms: { 1: bad } });
    await t.d.goTo(1);
    expect(t.log).toEqual(["release vol1"]);
  });
  it("画素から作った物があれば、同意なしでは変えない。同意すれば捨ててから変える", async () => {
    const t = make();
    t.setBlockers({ total: 2, objects: 1, measurements: 1, endo: false, bone: false });
    const r = await t.d.goTo(1);
    expect(r).toMatchObject({ ok: false, reason: "blocked" });
    expect(t.built).toEqual([]);
    expect(t.log).toEqual([]);
    expect(await t.d.goTo(1, { discard: true })).toEqual({ ok: true, index: 1 });
    expect(t.log).toEqual(["discard", "apply 1 vol1 200"]);
  });
  it("ボリュームが作れなければ failed で、時相は変わらない", async () => {
    const t = make({ ensure: async () => { throw new Error("x"); } });
    expect(await t.d.goTo(1)).toMatchObject({ ok: false, reason: "failed" });
    expect(t.d.getState()).toMatchObject({ index: 0, busy: false });
  });
  it("保持しないときは、起動時の時相以外の前の時相を外す（起動時の時相は残す）", async () => {
    const t = make({ hold: false });
    await t.d.goTo(1);
    expect(t.log).toEqual(["apply 1 vol1 200"]);
    await t.d.goTo(2);
    expect(t.log).toEqual(["apply 1 vol1 200", "apply 2 vol2 300", "release vol1"]);
    await t.d.goTo(0);
    expect(t.log.slice(-2)).toEqual(["apply 0 vol0 100", "release vol2"]);
  });
  it("実行中の切替には busy を返す", async () => {
    let resolve!: (id: string) => void;
    const t = make({ ensure: () => new Promise<string>((r) => (resolve = r)) });
    const first = t.d.goTo(1);
    expect(await t.d.goTo(2)).toMatchObject({ ok: false, reason: "busy" });
    resolve("vol1");
    expect(await first).toEqual({ ok: true, index: 1 });
  });
});

describe("PhaseDirector 先読みと再生", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("保持するときだけ先読みし、終わるまで再生できない", async () => {
    const t = make();
    expect(t.d.canPlay).toBe(false);
    await t.d.preload();
    expect(t.built).toEqual(["b1", "b2", "b3"]); // 起動時の時相は作り直さない
    expect(t.d.getState()).toMatchObject({ loaded: 4, preloading: false });
    expect(t.d.canPlay).toBe(true);
  });
  it("保持しない設定では先読みせず、再生もできない", async () => {
    const t = make({ hold: false });
    await t.d.preload();
    expect(t.built).toEqual([]);
    expect(t.d.play(10)).toBe(false);
  });
  it("再生は全時相を巡って最初に戻る。停止で止まる", async () => {
    const t = make();
    await t.d.preload();
    expect(t.d.play(10)).toBe(true);
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(100);
    const order = t.log.filter((l) => l.startsWith("apply")).map((l) => l.split(" ")[1]);
    expect(order).toEqual(["1", "2", "3", "0", "1"]);
    t.d.stop();
    const n = t.log.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.log.length).toBe(n);
    expect(t.d.getState().playing).toBe(false);
  });
  it("画素から作った物があると再生を始めない。再生中に手で時相を変えると止まる", async () => {
    const t = make();
    await t.d.preload();
    t.setBlockers({ total: 1, objects: 1, measurements: 0, endo: false, bone: false });
    expect(t.d.play(10)).toBe(false);
    t.setBlockers(NONE);
    expect(t.d.play(10)).toBe(true);
    await t.d.goTo(3);
    expect(t.d.getState().playing).toBe(false);
  });
  it("再生中に格子の違う時相に当たったら止まる", async () => {
    const bad = G();
    bad.origin = [0, 0, 5];
    const t = make({ geoms: { 2: bad } });
    await t.d.preload();
    t.d.play(10);
    await vi.advanceTimersByTimeAsync(300);
    expect(t.d.getState().playing).toBe(false);
    expect(t.d.getState().failure).toBe("grid-mismatch");
  });

  describe("再生の周期と実際の速さ", () => {
    // 切替に switchMs かかる偽の環境（ensure が偽のタイマーで待つ。時計は偽の Date）。
    function slow(switchMs: number) {
      const t = make({ ensure: async (i) => { await new Promise((r) => setTimeout(r, switchMs)); return `vol${i}`; }, now: () => Date.now() });
      return t;
    }
    it("切替が 30 ms・10 fps では、周期が 100 ms（切替の後に待つと 130 ms になる）", async () => {
      const t = slow(30);
      await vi.advanceTimersByTimeAsync(0);
      const pre = t.d.preload();
      await vi.advanceTimersByTimeAsync(30 * 4);
      await pre;
      const base = t.log.length;
      t.d.play(10);
      await vi.advanceTimersByTimeAsync(1000);
      const applied = t.log.slice(base).filter((l) => l.startsWith("apply")).length;
      expect(applied).toBe(9); // 最初の刻みが 100 ms 後で、以降 100 ms 周期なので 1 秒で 9 回。補正が無いと 130 ms 周期で 7 回
      expect(t.d.getState().actualFps).toBeCloseTo(10, 0);
    });
    it("切替が 450 ms・10 fps では、待たずに続けて切り替わり、実際は約 2.2 fps", async () => {
      const t = slow(450);
      const pre = t.d.preload();
      await vi.advanceTimersByTimeAsync(450 * 4);
      await pre;
      t.d.play(10);
      await vi.advanceTimersByTimeAsync(6000);
      const fps = t.d.getState().actualFps!;
      expect(fps).toBeGreaterThan(2.0);
      expect(fps).toBeLessThan(2.4);
    });
    it("停止すると実際の速さは null に戻る", async () => {
      const t = slow(30);
      const pre = t.d.preload();
      await vi.advanceTimersByTimeAsync(30 * 4);
      await pre;
      t.d.play(10);
      await vi.advanceTimersByTimeAsync(1000);
      expect(t.d.getState().actualFps).not.toBeNull();
      t.d.stop();
      expect(t.d.getState().actualFps).toBeNull();
    });
  });
});
