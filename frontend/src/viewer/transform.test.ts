/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it, vi } from "vitest";
import type { Types } from "@cornerstonejs/core";
import { hasDrawableSize, hasFiniteScale, isFinitePresentation, refitWithPresentation } from "./transform";

type Pres = ReturnType<Types.IStackViewport["getViewPresentation"]>;

/** 実装と同じ形の偽ビューポート。resetCamera は寸法 0 のとき実物と同じく NaN を作る。 */
function fakeVp(opts: { w: number; h: number; fit?: number; afterSet?: (vp: ReturnType<typeof fakeVp>, p: Pres) => void }) {
  const state = { ps: Number.NaN as number };
  const vp = {
    sWidth: opts.w,
    sHeight: opts.h,
    state,
    getCamera: () => ({ parallelScale: state.ps }),
    resetCamera: vi.fn(() => { state.ps = opts.w / opts.h > 0 ? (opts.fit ?? 60) : Number.NaN; if (!opts.w || !opts.h) state.ps = Number.NaN; }),
    setViewPresentation: vi.fn((p: Pres) => {
      if (opts.afterSet) opts.afterSet(vp, p);
      else state.ps = (opts.fit ?? 60) / (p.zoom ?? 1);
    }),
  };
  return vp;
}

describe("isFinitePresentation", () => {
  it("正例: 有限な zoom・pan・rotation", () => {
    expect(isFinitePresentation({ zoom: 1.5, pan: [3, -2], rotation: 90 })).toBe(true);
    expect(isFinitePresentation({})).toBe(true);
  });
  it("負例: NaN・Infinity・0 以下の zoom、pan の片方が NaN、null", () => {
    expect(isFinitePresentation({ zoom: Number.NaN })).toBe(false);
    expect(isFinitePresentation({ zoom: Infinity })).toBe(false);
    expect(isFinitePresentation({ zoom: 0 })).toBe(false);
    expect(isFinitePresentation({ zoom: 1, pan: [1, Number.NaN] })).toBe(false);
    expect(isFinitePresentation({ zoom: 1, pan: [Number.NaN, Number.NaN] })).toBe(false);
    expect(isFinitePresentation({ zoom: 1, rotation: Number.NaN })).toBe(false);
    expect(isFinitePresentation(null)).toBe(false);
  });
});

describe("hasDrawableSize / hasFiniteScale", () => {
  it("寸法", () => {
    expect(hasDrawableSize({ sWidth: 849, sHeight: 227 })).toBe(true);
    expect(hasDrawableSize({ sWidth: 849, sHeight: 0 })).toBe(false);
    expect(hasDrawableSize({ sWidth: 0, sHeight: 0 })).toBe(false);
    expect(hasDrawableSize({})).toBe(false);
  });
  it("parallelScale", () => {
    const mk = (ps: number) => ({ getCamera: () => ({ parallelScale: ps }) }) as unknown as Types.IStackViewport;
    expect(hasFiniteScale(mk(62.39))).toBe(true);
    expect(hasFiniteScale(mk(Number.NaN))).toBe(false);
    expect(hasFiniteScale(mk(0))).toBe(false);
  });
});

describe("refitWithPresentation", () => {
  const ok: Pres = { zoom: 2, pan: [1, 1], rotation: 0 } as Pres;
  const nan: Pres = { zoom: Number.NaN, pan: [Number.NaN, Number.NaN], rotation: 180 } as Pres;

  it("(d) 正常な退避はそのまま再適用される", () => {
    const vp = fakeVp({ w: 800, h: 400 });
    refitWithPresentation(vp as unknown as Types.IStackViewport, ok);
    expect(vp.setViewPresentation).toHaveBeenCalledTimes(1);
    expect(vp.state.ps).toBeCloseTo(30, 6);
    expect(vp.resetCamera).toHaveBeenCalledTimes(1);
  });
  it("(a) NaN の退避は再適用せず、parallelScale は有限の Fit に戻る", () => {
    const vp = fakeVp({ w: 800, h: 400 });
    refitWithPresentation(vp as unknown as Types.IStackViewport, nan);
    expect(vp.setViewPresentation).not.toHaveBeenCalled();
    expect(Number.isFinite(vp.state.ps)).toBe(true);
    expect(vp.state.ps).toBe(60);
  });
  it("(b) 再適用で NaN になったら Fit に落ちる", () => {
    const vp = fakeVp({ w: 800, h: 400, afterSet: (v) => { v.state.ps = Number.NaN; } });
    refitWithPresentation(vp as unknown as Types.IStackViewport, ok);
    expect(vp.resetCamera).toHaveBeenCalledTimes(2);
    expect(vp.state.ps).toBe(60);
  });
  it("(b2) 再適用で 50 倍超の暴走になったら Fit に落ちる（既存の動作）", () => {
    const vp = fakeVp({ w: 800, h: 400, afterSet: (v) => { v.state.ps = 60 * 100; } });
    refitWithPresentation(vp as unknown as Types.IStackViewport, ok);
    expect(vp.resetCamera).toHaveBeenCalledTimes(2);
    expect(vp.state.ps).toBe(60);
  });
  it("(c) 寸法 0 では resetCamera も再適用もしない", () => {
    const vp = fakeVp({ w: 849, h: 0 });
    vp.state.ps = 62.39;
    refitWithPresentation(vp as unknown as Types.IStackViewport, ok);
    expect(vp.resetCamera).not.toHaveBeenCalled();
    expect(vp.setViewPresentation).not.toHaveBeenCalled();
    expect(vp.state.ps).toBe(62.39);
  });
});
