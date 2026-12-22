/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { closePluginSurfaceChannel, listPluginSurfaces, nextPluginSurfaceSeq, putPluginSurface, subscribePluginSurfaces, type PluginSurfaceEntry } from "./pluginSurfaceStore";

const entry = (over: Partial<PluginSurfaceEntry> = {}): PluginSurfaceEntry => ({
  key: "k", seriesUid: "S1", points: new Float32Array(9), triangles: new Uint32Array([0, 1, 2]), values: new Float32Array([1, 2, 3]),
  label: "L", unit: "", producer: { id: "p", name: "P", version: "1" }, seq: nextPluginSurfaceSeq(), ...over,
});

afterEach(() => closePluginSurfaceChannel());

describe("pluginSurfaceStore", () => {
  it("同じシリーズ・同じ key は新しい seq で置き換わり、古い seq は無視する", () => {
    const a = entry();
    const b = entry({ values: new Float32Array([9, 9, 9]) });
    putPluginSurface(a);
    putPluginSurface(b);
    expect(listPluginSurfaces()).toHaveLength(1);
    expect(Array.from(listPluginSurfaces()[0].values as Float32Array)).toEqual([9, 9, 9]);
    putPluginSurface({ ...a, seq: a.seq - 1000 }); // 古い
    expect(Array.from(listPluginSurfaces()[0].values as Float32Array)).toEqual([9, 9, 9]);
  });
  it("別シリーズの同じ key は別物として持つ", () => {
    putPluginSurface(entry({ seriesUid: "S1" }));
    putPluginSurface(entry({ seriesUid: "S2" }));
    expect(listPluginSurfaces().map((e) => e.seriesUid).sort()).toEqual(["S1", "S2"]);
  });
  it("購読者へ通知し、解除すると来ない", () => {
    const fn = vi.fn();
    const off = subscribePluginSurfaces(fn);
    putPluginSurface(entry());
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    putPluginSurface(entry({ key: "k2" }));
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("古い seq の再送は通知しない（ループしない）", () => {
    const a = entry();
    putPluginSurface(a);
    const fn = vi.fn();
    subscribePluginSurfaces(fn);
    putPluginSurface(a);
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
      const win1 = await import("./pluginSurfaceStore"); // プラグインの窓
      win1.putPluginSurface(entry({ key: "early" }));
      vi.resetModules();
      const win2 = await import("./pluginSurfaceStore"); // 後から開く 3D 窓
      expect(win2).not.toBe(win1);
      const fn = vi.fn();
      win2.subscribePluginSurfaces(fn); // 購読＝チャンネル参加＝request → win1 が sync
      expect(win2.listPluginSurfaces().map((e) => e.key)).toEqual(["early"]);
      expect(win2.listPluginSurfaces()[0].values).toBeInstanceOf(Float32Array);
      expect(fn).toHaveBeenCalled();
      win1.putPluginSurface(entry({ key: "late" }));
      expect(win2.listPluginSurfaces().map((e) => e.key).sort()).toEqual(["early", "late"]);
      win1.closePluginSurfaceChannel();
      win2.closePluginSurfaceChannel();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
