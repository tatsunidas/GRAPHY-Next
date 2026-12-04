/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({
  cache: { getVolume: () => undefined, removeVolumeLoadObject: () => undefined },
  metaData: { get: () => undefined, addProvider: () => undefined },
  imageLoader: {},
  utilities: {},
  registerImageLoader: () => undefined,
}));

vi.mock("./mpr", () => ({ buildMprVolume: async () => ({}) }));
vi.mock("./slicer", () => ({ resliceVolumeFromCache: () => null }));
vi.mock("./volumeMemoryGuard", () => ({ confirmVolumeMemory: async () => ({ proceed: true }) }));

import { SliceDuplicatesError } from "./depthVolume";
import {
  IDLE_EVICT_MS,
  __setReformatVolumeDeps,
  acquireReformatVolume,
  releaseReformatVolume,
  reformatVolumeCount,
  reformatVolumeKey,
  resetReformatVolumes,
  type ReformatVolumeRequest,
} from "./reformatVolume";
import { VolumeMemoryExceededError, setAppliedVolumeMaxMb } from "./volumeMemory";

const fakeVol = { id: "v" } as never;
const req = (over: Partial<ReformatVolumeRequest> = {}): ReformatVolumeRequest => ({
  key: reformatVolumeKey("S", 0, 0),
  imageIds: ["a", "b", "c"],
  modality: "CT",
  layoutDto: null,
  interactive: true,
  t18n: (k) => k,
  ...over,
});

let timers: { fn: () => void; ms: number; live: boolean }[];
let built: number;
let removed: string[];
function install(over: Record<string, unknown> = {}) {
  __setReformatVolumeDeps({
    build: (async () => {
      built++;
      await Promise.resolve();
      return { sortedImageIds: ["a", "b", "c"] };
    }) as never,
    toReslice: () => fakeVol,
    removeVolume: (id: string) => removed.push(id),
    confirm: (async () => ({ proceed: true })) as never,
    setTimer: (fn: () => void, ms: number) => {
      const t = { fn, ms, live: true };
      timers.push(t);
      return t;
    },
    clearTimer: (h: unknown) => {
      (h as { live: boolean }).live = false;
    },
    ...over,
  });
}

beforeEach(() => {
  timers = [];
  built = 0;
  removed = [];
  setAppliedVolumeMaxMb(2048);
  install();
});
afterEach(() => __setReformatVolumeDeps());

describe("reformatVolume", () => {
  it("同じ鍵の同時の取得は構築を 1 本にまとめ、同じ体積を返す", async () => {
    const [a, b] = await Promise.all([acquireReformatVolume(req()), acquireReformatVolume(req())]);
    expect(built).toBe(1);
    expect(a.ok && b.ok).toBe(true);
    expect(a.ok && b.ok && a.serial === b.serial).toBe(true);
    expect(reformatVolumeCount()).toBe(1);
  });

  it("参照が 0 になってから IDLE_EVICT_MS 後に破棄し、参照が残るうちは破棄しない", async () => {
    const r1 = await acquireReformatVolume(req());
    const r2 = await acquireReformatVolume(req());
    expect(r1.ok && r2.ok).toBe(true);
    releaseReformatVolume(req().key);
    expect(timers.filter((t) => t.live)).toHaveLength(0); // まだ 1 つ持っている
    releaseReformatVolume(req().key);
    const t = timers.find((x) => x.live)!;
    expect(t.ms).toBe(IDLE_EVICT_MS);
    t.fn();
    expect(reformatVolumeCount()).toBe(0);
    expect(removed).toEqual([`graphy-reformat-vol:${req().key}`]);
  });

  it("待ちの間にもう一度借りたら、破棄の予約は取り消される（向きを戻してすぐ戻す操作で作り直さない）", async () => {
    await acquireReformatVolume(req());
    releaseReformatVolume(req().key);
    const t = timers.find((x) => x.live)!;
    const again = await acquireReformatVolume(req());
    expect(again.ok).toBe(true);
    expect(t.live).toBe(false);
    expect(built).toBe(1);
  });

  it("取り消された取得は参照を持たず cancelled を返し、体積は誰も使わないまま予約で破棄される", async () => {
    let cancelled = false;
    const p = acquireReformatVolume(req(), () => cancelled);
    cancelled = true;
    const r = await p;
    expect(r).toEqual({ ok: false, reason: "cancelled" });
    const t = timers.find((x) => x.live);
    expect(t).toBeTruthy();
    t!.fn();
    expect(reformatVolumeCount()).toBe(0);
  });

  it("構築中にシリーズを閉じた（reset）ら、古い結果を返さない", async () => {
    const p = acquireReformatVolume(req());
    resetReformatVolumes();
    expect(await p).toEqual({ ok: false, reason: "cancelled" });
  });

  it("失敗の翻訳: 重複・メモリ超過・その他", async () => {
    install({ build: async () => { throw new SliceDuplicatesError(); } });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "duplicates" });
    install({ build: async () => { throw new VolumeMemoryExceededError(2e9, 1e9); } });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "memory" });
    install({ build: async () => { throw new Error("CACHE_SIZE_EXCEEDED"); } });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "memory" });
    install({ build: async () => { throw new Error("boom"); } });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "failed" });
    install({ toReslice: () => null });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "failed" });
    expect(reformatVolumeCount()).toBe(0);
    expect(removed.length).toBeGreaterThanOrEqual(5); // 失敗のたびに作りかけを片付ける
  });

  it("利用者が確認で断ったら構築しない", async () => {
    install({ confirm: async () => ({ proceed: false }) });
    expect(await acquireReformatVolume(req())).toEqual({ ok: false, reason: "declined" });
    expect(built).toBe(0);
  });

  it("非対話（外部クライアント）: 予算を超える予測は確認を出さず拒否、収まるなら構築する", async () => {
    const confirm = vi.fn(async () => ({ proceed: true }));
    install({ confirm });
    const dto = { imageWidth: 512, imageHeight: 512, pixelFormat: { bitsAllocated: 16, pixelRepresentation: 1, samplesPerPixel: 1, rescaleSlope: 1, rescaleIntercept: -1024 } } as never;
    setAppliedVolumeMaxMb(128);
    const big = await acquireReformatVolume(req({ interactive: false, layoutDto: dto, imageIds: Array.from({ length: 2000 }, (_x, i) => `i${i}`) }));
    expect(big).toEqual({ ok: false, reason: "memory" });
    expect(built).toBe(0);
    setAppliedVolumeMaxMb(2048);
    const small = await acquireReformatVolume(req({ interactive: false, layoutDto: dto }));
    expect(small.ok).toBe(true);
    expect(confirm).not.toHaveBeenCalled(); // 非対話では確認を出さない
  });
});
