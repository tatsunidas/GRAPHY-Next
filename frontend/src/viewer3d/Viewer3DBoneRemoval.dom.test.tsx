// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { BoneRemovalController, type BoneHighlight } from "./boneRemovalController";
import { makePhantom, type Phantom } from "./boneRemoval.phantom";
import { clearUndo, undo } from "./undoStore";
import { VolumeCutController } from "./volumeCutController";
import { Viewer3DBoneClickOverlay } from "./Viewer3DBoneClickOverlay";
import { Viewer3DBoneRemovalPanel, type BoneClick } from "./Viewer3DBoneRemovalPanel";
import { Viewer3DVolumeCutPanel } from "./Viewer3DVolumeCutPanel";

vi.mock("../viewer/vtkVolumeView", () => ({ vtkImageDataFromVolume: () => null }));
vi.mock("./scene3d", () => ({ pickSurfacePoint: () => null, surfaceTransformOf: () => null, addRoiObject: () => null, removeObject: () => undefined, setObjectDisplayMode: () => undefined, getObjectLabelVolume: () => null }));
// 色で出した物体の一覧（チェックボックスの状態はここから決まる）。
const scene = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("./scene3dStore", () => {
  const list = () => [...scene.ids].map((id) => ({ id }));
  return { useSceneObjects: list, getSceneObjects: list };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SIZE = 400;
const HALF_MM = 33.6;
let ph: Phantom;
let data: Float32Array;
let original: Float32Array;

// z の手前から奥（+z）を見る正射影。画面の x・y がそのまま患者座標の x・y。
const camera = {
  getViewMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  getProjectionMatrix: () => [1 / HALF_MM, 0, 0, 0, 0, 1 / HALF_MM, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};
const geom = () => ({
  dims: ph.dims,
  spacing: ph.spacing,
  origin: [(-(ph.dims[0] - 1) / 2) * ph.spacing[0], (-(ph.dims[1] - 1) / 2) * ph.spacing[1], 0] as [number, number, number],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
});
const view = {
  getSceneParts: () => {
    const g = geom();
    return {
      renderer: { getActiveCamera: () => camera },
      imageData: {
        getDimensions: () => g.dims,
        getSpacing: () => g.spacing,
        getOrigin: () => g.origin,
        getDirection: () => g.direction,
        getPointData: () => ({ getScalars: () => ({ getData: () => data, getRange: () => [-100, 1300] }) }),
      },
    };
  },
  // 200 HU を超えた所が不透明（軟部は透ける）。
  getPickState: () => ({ model: { opacity: (v: number) => (v > 200 ? 1 : 0), sampleDistance: 0.35, unitDistance: 1, gradient: null }, clipExtent: [0, ph.dims[0] - 1, 0, ph.dims[1] - 1, 0, ph.dims[2] - 1] }),
  getClipPlanes: () => [],
} as unknown as VtkVolumeView;

beforeAll(() => {
  ph = makePhantom();
});

let root: Root;
let host: HTMLDivElement;
const el = <T extends Element = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const wait = (ms = 20) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

beforeEach(() => {
  clearUndo();
  scene.ids.clear();
  localStorage.setItem("graphy.locale", "ja");
  data = ph.data.slice();
  original = ph.data.slice();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: SIZE, height: SIZE } as DOMRect);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function make(opts: { usable?: "ok" | "not-ct"; budget?: number } = {}) {
  const cut = new VolumeCutController({
    geom: geom(), voxelMm3: 0.49,
    getData: () => data as never, setData: (d) => (data = d as never),
    original: (i) => original[i], sourceArray: () => null, scale: () => 1, commit: () => undefined,
  });
  const shown = new Map<string, number>();
  const samples = new Map<string, number>();
  let next = 1;
  const highlight: BoneHighlight = {
    add: (lv, _name, kind) => {
      const id = `h${next++}`;
      (kind === "sample" ? samples : shown).set(id, lv.data.reduce((s, v) => s + v, 0));
      scene.ids.add(id);
      return id;
    },
    remove: (id) => void (shown.delete(id), samples.delete(id), scene.ids.delete(id)),
    exists: (id) => shown.has(id) || samples.has(id),
  };
  const bone = new BoneRemovalController({ cut, usable: () => opts.usable ?? "ok", budgetBytes: () => opts.budget ?? 2 ** 30, highlight, highlightName: () => "h", sampleName: () => "s" });
  return { cut, bone, shown, samples };
}

function Harness({ cut, bone, mode }: { cut: VolumeCutController; bone: BoneRemovalController; mode: "VR" | "MIP" }) {
  const [click, setClick] = useState<BoneClick | null>(null);
  return (
    <I18nProvider>
      <Viewer3DVolumeCutPanel controller={cut} usable active={false} onToggle={() => undefined} />
      <Viewer3DBoneRemovalPanel controller={bone} modeUsable click={click} onClickMode={setClick} />
      {click && <Viewer3DBoneClickOverlay view={view} mode={mode} controller={bone} kind={click} onDone={() => setClick(null)} />}
    </I18nProvider>
  );
}

const render = (c: ReturnType<typeof make>, mode: "VR" | "MIP" = "VR") => act(async () => root.render(<Harness cut={c.cut} bone={c.bone} mode={mode} />));
const press = (id: string) => act(async () => el<HTMLButtonElement>(id)!.click());
const pointer = (target: Element, type: string, extra: MouseEventInit = {}) =>
  act(async () => void target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...extra })));
/** 患者座標 (x, y) mm の画素をクリックして、処理が終わるまで待つ。 */
async function clickAt(c: ReturnType<typeof make>, x: number, y: number, shiftKey = false) {
  await pointer(el("viewer3d-bone-click")!, "pointerdown", { clientX: ((x / HALF_MM + 1) / 2) * SIZE, clientY: ((1 - y / HALF_MM) / 2) * SIZE, shiftKey });
  for (let i = 0; i < 500 && c.bone.getState().progress !== null; i++) await wait(10);
  await wait();
}
const changed = () => {
  let n = 0;
  for (let i = 0; i < data.length; i++) if (data[i] !== original[i]) n++;
  return n;
};
const numberIn = (id: string, re: RegExp) => Number(el(id)!.textContent!.match(re)![1].replace(/,/g, ""));

describe("骨を除く（画面）", () => {
  it("既定のまま 血管 → 骨 → 一覧 1 件 → 比べる → 色の表示 → 戻す", async () => {
    const c = make();
    await render(c);
    expect(el<HTMLButtonElement>("viewer3d-bone-start")!.disabled).toBe(true);

    await press("viewer3d-bone-lumen");
    await clickAt(c, 14, 4);
    expect(el("viewer3d-bone-click")).toBeNull(); // 血管の指定は 1 回で終わる
    const mean = numberIn("viewer3d-bone-stats", /平均 ([\d.]+) HU/);
    expect(Math.abs(mean - 350)).toBeLessThan(2);
    const T = numberIn("viewer3d-bone-threshold", /T = ([\d.]+) HU/);
    expect(T).toBeGreaterThan(400);
    expect(T).toBeLessThan(450);
    expect(el("viewer3d-bone-manual")).toBeNull();
    expect(changed()).toBe(0);

    await press("viewer3d-bone-start");
    await clickAt(c, 20, 0); // 大動脈の中: 近くに骨が無い
    expect(el("viewer3d-bone-message")!.dataset.key).toBe("bone.msg.noSeed");
    expect(changed()).toBe(0);
    await clickAt(c, -12, 8); // 椎体
    const items = host.querySelectorAll('[data-testid="viewer3d-bone-item"]');
    expect(items).toHaveLength(1);
    const voxels = Number((items[0] as HTMLElement).dataset.voxels);
    expect(numberIn("viewer3d-bone-message", /^([\d,]+) ボクセルを除きました/)).toBe(voxels);
    expect(numberIn("viewer3d-bone-item-text", /#1　([\d.]+) mL/)).toBeCloseTo((voxels * 0.49) / 1000, 2);
    const removed = data.slice();
    let bone = 0;
    let gone = 0;
    for (let i = 0; i < data.length; i++)
      if (ph.sdf.vertebra[i] <= 0) {
        bone++;
        if (data[i] !== original[i]) gone++;
      }
    expect(gone / bone).toBeGreaterThan(0.995);
    expect(el("viewer3d-vcut-bone-note")!.textContent).toContain("1 件");
    expect(el<HTMLButtonElement>("viewer3d-vcut-export")!.disabled).toBe(true);

    const compare = el("viewer3d-bone-compare")!;
    await pointer(compare, "pointerdown");
    expect(changed()).toBe(0);
    await pointer(compare, "pointerup");
    expect(data).toEqual(removed);

    await press("viewer3d-bone-highlight");
    expect([...c.shown.values()]).toEqual([voxels]);
    await press("viewer3d-bone-restore");
    expect(changed()).toBe(0);
    expect(c.shown.size).toBe(0);
    expect(host.querySelectorAll('[data-testid="viewer3d-bone-item"]')).toHaveLength(0);
    await act(async () => undo());
    expect(data).toEqual(removed);
    expect(host.querySelectorAll('[data-testid="viewer3d-bone-item"]')).toHaveLength(1);
    await press("viewer3d-bone-restore-all");
    expect(changed()).toBe(0);
  }, 60_000);

  it("T を手で変えると「手入力」。除いた後に血管を守ると重なりが戻り、1 手で取り消せる", async () => {
    const c = make();
    await render(c);
    await press("viewer3d-bone-lumen");
    await clickAt(c, 14, 4);
    const input = el<HTMLInputElement>("viewer3d-bone-t-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "430");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("viewer3d-bone-t-apply");
    expect(el("viewer3d-bone-manual")).not.toBeNull();
    expect(numberIn("viewer3d-bone-threshold", /T = ([\d.]+) HU/)).toBe(430);

    await press("viewer3d-bone-start");
    await clickAt(c, -12, 8);
    const removed = data.slice();
    const lo = c.bone.getState().lumen!.mean - 3 * c.bone.getState().lumen!.sd;
    // 内腔の範囲の値で除かれていた大動脈側の画素（守ると戻るはずの対象）。
    const aortaShell = () => {
      let n = 0;
      for (let i = 0; i < data.length; i++) if (ph.sdf.aorta[i] < 0 && original[i] >= lo && original[i] < 430 && data[i] !== original[i] && ph.sdf.vertebra[i] > 0) n++;
      return n;
    };
    const before = aortaShell();
    await clickAt(c, 14, 4, true);
    expect(el("viewer3d-bone-message")!.dataset.key).toBe("bone.msg.protected");
    expect(el("viewer3d-bone-protects")!.dataset.protects).toBe("1");
    expect(aortaShell()).toBe(0);
    const restored = numberIn("viewer3d-bone-message", /戻した ([\d,]+)/);
    let diff = 0;
    for (let i = 0; i < data.length; i++) if (data[i] !== removed[i]) diff++;
    expect(diff).toBe(restored);
    expect(restored).toBeGreaterThanOrEqual(before);
    await act(async () => void c.cut.undoLast());
    expect(data).toEqual(removed);
    expect(el("viewer3d-bone-protects")!.dataset.protects).toBe("0");
  }, 60_000);

  it("軟部を指定すると受け付けず理由を出す。受け付けると標本を色で出し、外せる", async () => {
    const c = make();
    await render(c, "MIP"); // MIP は何も無い所でも最大値の点（軟部の雑音）を拾う
    await press("viewer3d-bone-lumen");
    await clickAt(c, 25, 28);
    expect(el("viewer3d-bone-message")!.dataset.key).toBe("bone.msg.lumenDim");
    expect(el("viewer3d-bone-click")).not.toBeNull(); // 指定し直せる
    expect(el("viewer3d-bone-stats")).toBeNull();
    expect(el<HTMLButtonElement>("viewer3d-bone-start")!.disabled).toBe(true);
    expect(c.samples.size).toBe(0);

    await clickAt(c, 14, 4);
    expect(el("viewer3d-bone-message")!.dataset.key).toBe("bone.msg.lumen");
    const n = numberIn("viewer3d-bone-stats", /^標本 ([\d,]+) 個/);
    expect([...c.samples.values()]).toEqual([n]);
    expect(el<HTMLInputElement>("viewer3d-bone-sample")!.checked).toBe(true);
    const at = c.bone.getState().sample!.at.map((f, a) => Math.round(f * (ph.dims[a] - 1)));
    expect(ph.sdf.aorta[ph.index(at[0], at[1], at[2])]).toBeLessThan(0); // 直交断面の位置は血管の中
    await press("viewer3d-bone-sample");
    expect(c.samples.size).toBe(0);
    await press("viewer3d-bone-sample");
    expect([...c.samples.values()]).toEqual([n]);

    // MIP のクリックで骨が除ける。同じ所をもう一度指すと、計算せずに「すでに除いています」
    await press("viewer3d-bone-start");
    await clickAt(c, -12, 8);
    expect(host.querySelectorAll('[data-testid="viewer3d-bone-item"]')).toHaveLength(1);
    const after = changed();
    const pick = { lps: [-22.4, 0, 40] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
    expect(original[ph.indexAt(pick.lps[0], 0, pick.lps[2])]).toBeGreaterThan(c.bone.getState().lumen!.T);
    await act(async () => void expect(await c.bone.removeBone(pick)).toBe(0));
    expect(el("viewer3d-bone-message")!.dataset.key).toBe("bone.msg.already");
    expect(changed()).toBe(after);

    // 受け付けられない指定をやり直すと、前の値と標本は残らない
    await press("viewer3d-bone-lumen");
    await clickAt(c, 25, 28);
    expect(el("viewer3d-bone-stats")).toBeNull();
    expect(c.samples.size).toBe(0);
  }, 60_000);

  it("CT でない・メモリが足りないときは、理由を出して押せない", async () => {
    const mr = make({ usable: "not-ct" });
    await render(mr);
    expect(el("viewer3d-bone-reason")!.textContent).toContain("CT");
    expect(el<HTMLButtonElement>("viewer3d-bone-lumen")!.disabled).toBe(true);

    act(() => root.unmount());
    root = createRoot(host);
    const small = make({ budget: 1024 * 1024 });
    await render(small);
    expect(el("viewer3d-bone-reason")!.textContent).toMatch(/必要なメモリ \d+ MB が上限 1 MB/);
    expect(el<HTMLButtonElement>("viewer3d-bone-lumen")!.disabled).toBe(true);
  });
});

describe("血管の指定の内側の探し方", () => {
  it("拾った点より暗い所は、より一様でも起点にしない（奥の軟部から標本を採らない）", async () => {
    // 手前の縁（z=7・260 HU）→ 内腔の層（z=8〜13・500 HU・雑音大）→ 奥の軟部（40 HU・雑音小）を +z に見る。
    const dims: [number, number, number] = [64, 64, 24];
    let seed = 1;
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * Math.sqrt(12);
    const volume = Float32Array.from({ length: 64 * 64 * 24 }, (_, i) => {
      const z = Math.floor(i / 4096);
      if (z >= 8 && z <= 13) return 500 + 30 * noise();
      return z === 7 ? 260 : 40 + 15 * noise();
    });
    let shown = volume.slice();
    const cut = new VolumeCutController({
      geom: { dims, spacing: [1, 1, 0.5], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, voxelMm3: 0.5,
      getData: () => shown as never, setData: (d) => (shown = d as never),
      original: (i) => volume[i], sourceArray: () => null, scale: () => 1, commit: () => undefined,
    });
    const highlight: BoneHighlight = { add: () => null, remove: () => undefined, exists: () => false };
    const bone = new BoneRemovalController({ cut, usable: () => "ok", budgetBytes: () => 2 ** 30, highlight, highlightName: () => "h", sampleName: () => "s" });
    expect(await bone.setLumen({ lps: [32, 32, 3.5], dir: [0, 0, 1] })).toBe(true);
    expect(Math.abs(bone.getState().lumen!.mean - 500)).toBeLessThan(5);
  });
});
