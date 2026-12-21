/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { closePluginLinesChannel, listPluginLines, nextPluginLinesSeq, putPluginLines, subscribePluginLines, type PluginLinesEntry } from "./pluginLinesStore";

const entry = (over: Partial<PluginLinesEntry> = {}): PluginLinesEntry => ({
  key: "k", seriesUid: "S1", points: new Float32Array(9), offsets: new Uint32Array([0, 3]), colors: new Uint8Array([1, 2, 3, 1, 2, 3, 1, 2, 3]),
  colorSource: "plugin", view: "ortho", label: "L", producer: { id: "p", name: "P", version: "1" }, seq: nextPluginLinesSeq(), ...over,
});

afterEach(() => closePluginLinesChannel());

describe("pluginLinesStore", () => {
  it("同じシリーズ・同じ key は新しい seq で置き換わり、古い seq は無視する", () => {
    const a = entry();
    const b = entry({ colors: new Uint8Array(9).fill(9) });
    putPluginLines(a);
    putPluginLines(b);
    expect(listPluginLines()).toHaveLength(1);
    expect(Array.from(listPluginLines()[0].colors.slice(0, 3))).toEqual([9, 9, 9]);
    putPluginLines({ ...a, seq: a.seq - 1000 }); // 古い
    expect(Array.from(listPluginLines()[0].colors.slice(0, 3))).toEqual([9, 9, 9]);
  });
  it("別シリーズの同じ key は別物として持つ", () => {
    putPluginLines(entry({ seriesUid: "S1" }));
    putPluginLines(entry({ seriesUid: "S2" }));
    expect(listPluginLines().map((e) => e.seriesUid).sort()).toEqual(["S1", "S2"]);
  });
  it("持つのは新しい 3 件まで（古いものから外す）", () => {
    for (const k of ["a", "b", "c", "d"]) putPluginLines(entry({ key: k }));
    expect(listPluginLines().map((e) => e.key)).toEqual(["b", "c", "d"]);
  });
  it("購読者へ通知し、解除すると来ない", () => {
    const fn = vi.fn();
    const off = subscribePluginLines(fn);
    putPluginLines(entry());
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    putPluginLines(entry({ key: "k2" }));
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("古い seq の再送は通知しない（ループしない）", () => {
    const a = entry();
    putPluginLines(a);
    const fn = vi.fn();
    subscribePluginLines(fn);
    putPluginLines(a);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("窓間の握手（偽の BroadcastChannel で 2 つのウィンドウ）", () => {
  it("後から開いた窓は request で過去の分を受け取り、以後の put も届く", async () => {
    const bus = new Map<string, Set<{ onmessage: ((e: { data: unknown }) => void) | null }>>();
    class FakeChannel {
      onmessage: ((e: { data: unknown }) => void) | null = null;
      constructor(public name: string) { (bus.get(name) ?? bus.set(name, new Set()).get(name)!).add(this); }
      postMessage(data: unknown) {
        // 構造化複製と同じく、受け手には別の実体を渡す。自分には届かない。
        for (const c of bus.get(this.name)!) if (c !== this) c.onmessage?.({ data: structuredClone(data) });
      }
      close() { bus.get(this.name)?.delete(this); }
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    try {
      vi.resetModules();
      const win1 = await import("./pluginLinesStore"); // プラグインの窓
      win1.putPluginLines(entry({ key: "early" }));
      vi.resetModules();
      const win2 = await import("./pluginLinesStore"); // 後から開く 3D 窓
      expect(win2).not.toBe(win1);
      const fn = vi.fn();
      win2.subscribePluginLines(fn); // 購読＝チャンネル参加＝request → win1 が sync
      expect(win2.listPluginLines().map((e) => e.key)).toEqual(["early"]);
      expect(win2.listPluginLines()[0].points).toBeInstanceOf(Float32Array);
      expect(win2.listPluginLines()[0].colors).toBeInstanceOf(Uint8Array);
      expect(fn).toHaveBeenCalled();
      win1.putPluginLines(entry({ key: "late" }));
      expect(win2.listPluginLines().map((e) => e.key).sort()).toEqual(["early", "late"]);
      win1.closePluginLinesChannel();
      win2.closePluginLinesChannel();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
