// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { processMesh } from "../viewer/meshQuality";
import type { MeshQualityRunner } from "../viewer/meshQualityClient";
import { MeshQualityDialog } from "./MeshQualityDialog";
import { executeMeshQualityCommand, type MeshQualityDeps } from "./meshQualityCommands";
import type { SceneObject } from "./scene3dStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 正八面体（閉じた 8 三角形）。
const poly = {
  getPoints: () => ({ getData: () => [10, 0, 0, -10, 0, 0, 0, 10, 0, 0, -10, 0, 0, 0, 10, 0, 0, -10] }),
  getPolys: () => ({ getData: () => [3, 0, 2, 4, 3, 2, 1, 4, 3, 1, 3, 4, 3, 3, 0, 4, 3, 2, 0, 5, 3, 1, 2, 5, 3, 3, 1, 5, 3, 0, 3, 5] }),
};
const base = { id: "mesh-1", kind: "mesh", name: "bone", color: [1, 0, 0], opacity: 0.5 } as unknown as SceneObject;

let objects: SceneObject[];
let hang = false;
const abort = vi.fn();
const runner: MeshQualityRunner = (mesh, opts) => {
  let reject: (e: Error) => void = () => {};
  const promise = hang
    ? new Promise<never>((_, r) => { reject = r; })
    : processMesh(mesh, opts);
  return { promise, abort: () => { abort(); reject(new Error("aborted")); } };
};
const addMesh = vi.fn((_pd: unknown, o: Parameters<MeshQualityDeps["addMesh"]>[1]) => {
  const id = `mesh-${objects.length + 1}`;
  objects.push({ ...base, id, name: o.name, source: o.source });
  return id;
});
const deps: MeshQualityDeps = { listObjects: () => objects, getPolyData: () => poly, addMesh, runner };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  objects = [base];
  hang = false;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const el = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const click = async (id: string) => { await act(async () => { el(id).click(); }); };
const mount = () => act(async () => {
  root.render(createElement(I18nProvider, null, createElement(MeshQualityDialog, { objectId: "mesh-1", deps, onClose: vi.fn() })));
});

describe("MeshQualityDialog", () => {
  it("既定のまま 計算 → 面を追加。指定を変えると追加は押せない", async () => {
    await mount();
    expect((el("mesh-quality-keep") as HTMLInputElement).value).toBe("50");
    expect((el("mesh-quality-add") as HTMLButtonElement).disabled).toBe(true);
    await click("mesh-quality-compute");
    expect(el("mesh-quality-triangles-before").textContent).toBe("8");
    await click("mesh-quality-add");
    expect(addMesh).toHaveBeenCalledTimes(1);
    expect(addMesh.mock.calls[0][1]).toMatchObject({ name: "bone (50%)", color: [1, 0, 0], opacity: 0.5, source: { origin: "quality" } });
    expect((el("mesh-quality-add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("中止すると面は増えない", async () => {
    hang = true;
    await mount();
    await click("mesh-quality-compute");
    await click("mesh-quality-cancel");
    expect(abort).toHaveBeenCalled();
    expect(addMesh).not.toHaveBeenCalled();
    expect(el("mesh-quality-compute")).not.toBeNull();
  });
});

describe("executeMeshQualityCommand", () => {
  const run = (params: object) => executeMeshQualityCommand(deps, { kind: "simplify3dSurface", params });

  it("面を足して数値を返す。名前は返さない", async () => {
    const out = await run({ objectId: "mesh-1", keepPercent: 100 });
    expect(out.ok).toBe(true);
    expect(out.data).toMatchObject({ objectId: "mesh-2", trianglesBefore: 8, triangles: 8, closed: true });
    expect(JSON.stringify(out.data)).not.toContain("bone");
  });

  it("引数・対象の誤りと、上限", async () => {
    expect((await run({ objectId: "mesh-1", keepPercent: 0 })).error).toBe("bad-param:keepPercent");
    expect((await run({ objectId: "mesh-1", smoothing: "x" })).error).toBe("bad-param:smoothing");
    expect((await run({ objectId: "mesh-9" })).error).toBe("not-found");
    objects = [{ ...base, id: "roi-1", kind: "roi" }];
    expect((await run({ objectId: "roi-1" })).error).toBe("not-mesh");
    objects = [base, ...[2, 3, 4, 5].map((n) => ({ ...base, id: `mesh-${n}`, source: { origin: "quality" as const } }))];
    expect((await run({ objectId: "mesh-1" })).error).toBe("limit");
  });
});
