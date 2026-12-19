/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { defaultMovieSeconds, exportFlyMovie, flyFrameArcs } from "./recordFly";

const fakeCtrl = (lengthMm: number, arc: number) => {
  const me = { arc, paused: 0 };
  return { me, ctrl: { pause: () => void me.paused++, setArcMm: (mm: number) => void (me.arc = mm), getState: () => ({ u: me.arc / lengthMm, lengthMm }) } };
};

describe("flyFrameArcs", () => {
  it("コマ数は 秒 × 毎秒のコマ数。最初が始点、最後が終点で、等間隔", () => {
    const a = flyFrameArcs(90, 3, 10);
    expect(a).toHaveLength(30);
    expect(a[0]).toBe(0);
    expect(a[29]).toBeCloseTo(90, 9);
    for (let i = 1; i < a.length; i++) expect(a[i] - a[i - 1]).toBeCloseTo(90 / 29, 9);
  });
  it("範囲の外の値は丸める（秒 2〜120、毎秒 5〜60）", () => {
    expect(flyFrameArcs(10, 0, 1)).toHaveLength(10);
    expect(flyFrameArcs(10, 9999, 9999)).toHaveLength(7200);
  });
  it("既定の長さは、今の再生速度で経路を通す時間（100% で 10 秒。5〜120 秒）", () => {
    expect(defaultMovieSeconds(100)).toBe(10);
    expect(defaultMovieSeconds(50)).toBe(20);
    expect(defaultMovieSeconds(400)).toBe(5);
    expect(defaultMovieSeconds(1)).toBe(120);
  });
});

describe("exportFlyMovie", () => {
  it("撮った位置は始点から終点まで。再生を止め、終わったら元の位置へ戻す", async () => {
    const { me, ctrl } = fakeCtrl(40, 12);
    const seen: number[] = [];
    let zipLen = 0;
    const r = await exportFlyMovie({ ctrl, seconds: 2, fps: 5, capture: async () => (seen.push(me.arc), Uint8Array.of(1)), encode: async (zip) => ((zipLen = zip.length), Uint8Array.of(7)), save: async () => ({ ok: true }) });
    expect(r).toEqual({ ok: true });
    expect(seen).toHaveLength(10);
    expect([seen[0], seen[9]]).toEqual([0, 40]);
    expect(zipLen).toBeGreaterThan(10);
    expect(me.paused).toBe(1);
    expect(me.arc).toBeCloseTo(12, 9);
  });
  it("ffmpeg 無し（422）はコマの ZIP を返す。ほかの失敗は encode-failed。どちらも元の位置へ戻す", async () => {
    const a = fakeCtrl(40, 5);
    const r = await exportFlyMovie({ ctrl: a.ctrl, seconds: 2, fps: 5, capture: async () => Uint8Array.of(1), encode: async () => Promise.reject(Object.assign(new Error("x"), { status: 422 })), save: async () => ({ ok: true }) });
    expect(r.ok === false && r.reason === "needs-ffmpeg" && r.zip.length > 10).toBe(true);
    expect(a.me.arc).toBeCloseTo(5, 9);
    const r2 = await exportFlyMovie({ ctrl: a.ctrl, seconds: 2, fps: 5, capture: async () => Uint8Array.of(1), encode: async () => Promise.reject(Object.assign(new Error("x"), { status: 500 })), save: async () => ({ ok: true }) });
    expect(r2).toEqual({ ok: false, reason: "encode-failed", status: 500 });
  });
  it("中止・撮れないコマ・保存の取り消しでは成功にしない", async () => {
    const a = fakeCtrl(40, 0);
    const ac = new AbortController();
    const base = { ctrl: a.ctrl, seconds: 2, fps: 5, encode: async () => Uint8Array.of(7) };
    let saved = 0;
    expect(await exportFlyMovie({ ...base, capture: async () => Uint8Array.of(1), save: async () => (saved++, { ok: true }), onProgress: (d) => d === 3 && ac.abort(), signal: ac.signal })).toEqual({ ok: false, reason: "canceled" });
    expect(saved).toBe(0);
    expect(await exportFlyMovie({ ...base, capture: async () => null, save: async () => ({ ok: true }) })).toEqual({ ok: false, reason: "capture-failed" });
    expect(await exportFlyMovie({ ...base, capture: async () => Uint8Array.of(1), save: async () => ({ ok: false }) })).toEqual({ ok: false, reason: "save-failed" });
  });
});
