import { describe, expect, it } from "vitest";
import { buildThresholdSurface, SurfaceTooManyError, type SurfaceGeom } from "../viewer/thresholdSurface";
import type { SurfaceJob, SurfaceRunner } from "../viewer/thresholdSurfaceClient";
import type { SceneObject } from "./scene3dStore";
import {
  abortSurfaceCreation,
  createThresholdSurfaces,
  executeThresholdSurfaceCommand,
  isSurfaceBusy,
  SURFACE_OBJECTS_MAX,
  type CreateDeps,
  type SurfaceSource,
  type ThresholdCommandDeps,
} from "./thresholdSurfaceCommands";

const N = 24;
const geom: SurfaceGeom = { dims: [N, N, N], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };

function makeData(): Int16Array {
  const d = new Int16Array(N * N * N);
  for (let k = 0; k < N; k++)
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const r = Math.hypot(i - 12, j - 12, k - 12);
        d[(k * N + j) * N + i] = r < 8 ? 600 : r < 10 ? 100 : -1000; // 内=骨、外殻=皮膚
      }
  return d;
}

const syncRunner: SurfaceRunner = (data, g, o, onProgress) => {
  onProgress?.(0.5);
  return { promise: Promise.resolve(buildThresholdSurface(data, g, o)), abort: () => {} };
};

function setup(over: Partial<CreateDeps> = {}) {
  const data = makeData();
  const before = data.slice();
  const added: { name: string; color: unknown; opacity: number; source: unknown }[] = [];
  const objects: SceneObject[] = [];
  const received: ArrayLike<number>[] = [];
  const src: SurfaceSource = { data: data as unknown as SurfaceSource["data"], geom, unit: "HU", range: [-1000, 600] };
  const deps: ThresholdCommandDeps = {
    getSource: () => src,
    runner: (d, g, o, p) => (received.push(d), syncRunner(d, g, o, p)),
    budgetMb: 2048,
    addMesh: (_pd, o) => {
      const id = `mesh-${added.length + 1}`;
      added.push(o);
      objects.push({ id, kind: "mesh", name: o.name, source: o.source } as unknown as SceneObject);
      return id;
    },
    listObjects: () => objects,
    removeObject: (id) => {
      const k = objects.findIndex((o) => o.id === id);
      if (k >= 0) objects.splice(k, 1);
    },
    ...over,
  };
  return { deps, data, before, added, objects, received };
}

const row = (threshold: number) => ({ threshold, color: [1, 0.5, 0.2] as [number, number, number], opacity: 0.4, largestOnly: false });

describe("createThresholdSurfaces", () => {
  it("2 行で 2 面を作り、由来（しきい値・単位）を持たせ、元の画素は変えない", async () => {
    const { deps, data, before, added, received } = setup();
    const out = await createThresholdSurfaces(deps, [row(0), row(400)], { smooth: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.results.map((r) => r.status)).toEqual(["ok", "ok"]);
    expect(added).toHaveLength(2);
    expect(added[0].source).toMatchObject({ origin: "threshold", threshold: { value: 0, unit: "HU", smoothIterations: 0, largestOnly: false } });
    expect(added[0].opacity).toBe(0.4);
    expect(received.every((r) => r !== (data as unknown))).toBe(true); // コピーを渡している
    expect(Array.from(data)).toEqual(Array.from(before));
    expect(isSurfaceBusy()).toBe(false);
  });

  it("値域の外の行は empty、ほかの行は作る", async () => {
    const { deps, added } = setup();
    const out = await createThresholdSurfaces(deps, [row(5000), row(400)], { smooth: false });
    expect(out.ok && out.results.map((r) => r.status)).toEqual(["empty", "ok"]);
    expect(added).toHaveLength(1);
  });

  it("中止すると、1 面目が終わっていても物体は 1 つも増えない", async () => {
    const { deps, added } = setup();
    let calls = 0;
    const runner: SurfaceRunner = (data, g, o, p) => {
      calls++;
      if (calls === 1) return syncRunner(data, g, o, p);
      let rej: (e: Error) => void = () => {};
      const promise = new Promise<null>((_, r) => (rej = r));
      return { promise, abort: () => rej(new Error("aborted")) } as SurfaceJob;
    };
    const p = createThresholdSurfaces({ ...deps, runner }, [row(0), row(400)], { smooth: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(isSurfaceBusy()).toBe(true);
    abortSurfaceCreation();
    const out = await p;
    expect(out).toEqual({ ok: false, error: "aborted" });
    expect(added).toHaveLength(0);
    expect(isSurfaceBusy()).toBe(false);
  });

  it("メモリ不足は作らず理由を返す／行数 0・3 は bad-param／計算中の 2 本目は busy／画素が無ければ no-volume", async () => {
    const mem = setup({ budgetMb: 10 });
    expect(await createThresholdSurfaces(mem.deps, [row(0)], { smooth: false })).toMatchObject({ ok: false, error: "surface-unavailable" });
    expect(mem.received).toHaveLength(0);
    const { deps } = setup();
    expect(await createThresholdSurfaces(deps, [], { smooth: false })).toEqual({ ok: false, error: "bad-param" });
    expect(await createThresholdSurfaces(deps, [row(0), row(1), row(2)], { smooth: false })).toEqual({ ok: false, error: "bad-param" });
    expect(await createThresholdSurfaces({ ...deps, getSource: () => null }, [row(0)], { smooth: false })).toEqual({ ok: false, error: "no-volume" });
    let release: (v: null) => void = () => {};
    const slow: SurfaceRunner = () => ({ promise: new Promise<null>((r) => (release = r)), abort: () => {} });
    const first = createThresholdSurfaces({ ...deps, runner: slow }, [row(0)], { smooth: false });
    expect(await createThresholdSurfaces(deps, [row(0)], { smooth: false })).toEqual({ ok: false, error: "busy" });
    release(null);
    await first;
  });
});

describe("三角形の上限", () => {
  it("1 行でも上限を超えたら、1 面目ができていても物体は 1 つも増えず、三角形数と上限を返す", async () => {
    const { deps, added } = setup();
    let calls = 0;
    const runner: SurfaceRunner = (data, g, o, p) => {
      calls++;
      if (calls === 1) return syncRunner(data, g, o, p);
      return { promise: Promise.reject(new SurfaceTooManyError(4_100_000)), abort: () => {} };
    };
    const out = await createThresholdSurfaces({ ...deps, runner }, [row(0), row(400)], { smooth: false });
    expect(out).toEqual({ ok: false, error: "too-many-triangles", triangles: 4_100_000, maxTriangles: 3_000_000 });
    expect(added).toHaveLength(0);
    expect(isSurfaceBusy()).toBe(false);
  });
  it("MCP は too-many-triangles を返す（固定の語）", async () => {
    const { deps } = setup({ runner: () => ({ promise: Promise.reject(new SurfaceTooManyError(5)), abort: () => {} }) });
    expect(await executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params: { threshold: 400 } })).toEqual({ ok: false, error: "too-many-triangles" });
  });
  it("Worker が数えた closed をそのまま addMesh へ渡す（主スレッドで調べ直さない）", async () => {
    const { deps, added } = setup();
    await createThresholdSurfaces(deps, [row(0)], { smooth: false });
    expect(typeof (added[0] as unknown as { closed: unknown }).closed).toBe("boolean");
  });
});

describe("executeThresholdSurfaceCommand（MCP）", () => {
  it("作成: id・三角形数・面積・閉じているかだけを返す（名前は返さない）", async () => {
    const { deps } = setup();
    const r = await executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params: { threshold: 400, smooth: false, opacity: 0.5, color: [0, 1, 0] } });
    expect(r.ok).toBe(true);
    expect(Object.keys(r.data!).sort()).toEqual(["areaMm2", "closed", "objectId", "triangles"]);
    expect(r.data!.triangles as number).toBeGreaterThan(100);
    expect(r.data!.areaMm2 as number).toBeGreaterThan(100);
    expect(r.data!.closed).toBe(true); // ボリューム内に収まる球
  });

  it("不正な引数は bad-param、範囲外は empty-surface、画素なしは no-volume", async () => {
    const { deps } = setup();
    const run = (params: unknown) => executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params });
    for (const [params, err] of [
      [{}, "bad-param:threshold"],
      [{ threshold: "1" }, "bad-param:threshold"],
      [{ threshold: NaN }, "bad-param:threshold"],
      [{ threshold: 1, color: [1, 1] }, "bad-param:color"],
      [{ threshold: 1, color: [2, 0, 0] }, "bad-param:color"],
      [{ threshold: 1, opacity: -1 }, "bad-param:opacity"],
      [{ threshold: 1, largestOnly: 1 }, "bad-param:largestOnly"],
      [{ threshold: 1, smooth: "y" }, "bad-param:smooth"],
    ] as const) expect((await run(params)).error).toBe(err);
    expect((await run({ threshold: 99999 })).error).toBe("empty-surface");
    const none = await executeThresholdSurfaceCommand({ ...deps, getSource: () => null }, { kind: "create3dThresholdSurface", params: { threshold: 1 } });
    expect(none.error).toBe("no-volume");
    expect((await executeThresholdSurfaceCommand(deps, { kind: "other" })).error).toBe("bad-command");
  });

  it("threshold 由来の面が上限に達したら limit", async () => {
    const { deps } = setup();
    for (let i = 0; i < SURFACE_OBJECTS_MAX; i++) {
      expect((await executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params: { threshold: 400, smooth: false } })).ok).toBe(true);
    }
    expect((await executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params: { threshold: 400 } })).error).toBe("limit");
  });

  it("削除: しきい値で作った面だけ。利用者の ROI・メッシュは消せない", async () => {
    const { deps, objects } = setup();
    objects.push({ id: "roi-1", kind: "roi", name: "ROI 1" } as unknown as SceneObject);
    objects.push({ id: "mesh-9", kind: "mesh", name: "Mesh 9", source: { origin: "2d" } } as unknown as SceneObject);
    const c = await executeThresholdSurfaceCommand(deps, { kind: "create3dThresholdSurface", params: { threshold: 400, smooth: false } });
    const id = c.data!.objectId as string;
    const run = (objectId: unknown) => executeThresholdSurfaceCommand(deps, { kind: "remove3dThresholdSurface", params: { objectId } });
    expect((await run("roi-1")).error).toBe("not-threshold-surface");
    expect((await run("mesh-9")).error).toBe("not-threshold-surface");
    expect((await run("mesh-404")).error).toBe("not-found");
    expect((await run(5)).error).toBe("bad-param:objectId");
    expect(objects.map((o) => o.id)).toContain("roi-1");
    expect((await run(id)).ok).toBe(true);
    expect(objects.map((o) => o.id)).not.toContain(id);
  });
});
