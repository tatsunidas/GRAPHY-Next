// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { BoxExtent, PatientBox } from "../viewer/patientBox";
import { ClipBoxPanel } from "./ClipBoxPanel";
import type { useSavedBoxes } from "./useSavedBoxes";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const full: PatientBox = { center: [0, 0, 0], size: [100, 80, 60], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], frameOfReferenceUid: null };

function fakeView() {
  let listener: (b: PatientBox) => void = () => {};
  const applied: PatientBox[] = [];
  return {
    applied,
    setClipBox(box: PatientBox): BoxExtent {
      applied.push(box);
      listener(box);
      return { ok: true, extent: [0, 1, 0, 1, 0, 1], clamped: [false, false, false, false, false, false] };
    },
    resetClipBox() {
      listener(full);
    },
    subscribeClipBox(cb: (b: PatientBox) => void) {
      listener = cb;
      cb(full);
      return () => {};
    },
    trimmed: true,
    autoCropBox() {
      return { box: { ...full, size: [90, 80, 60] as [number, number, number] }, trimmed: this.trimmed };
    },
    getVoxelSpacing: (): [number, number, number] => [1, 2, 3],
  };
}

type Saved = ReturnType<typeof useSavedBoxes>;
function fakeSaved(forUid: string | null = "for-1") {
  const out: Saved & { removed: string[] } = {
    forUid,
    boxes: [],
    removed: [],
    async save(label, box) {
      out.boxes.push({ ...box, id: `b${out.boxes.length}`, label, studyUid: "st", seriesUid: "se", updatedAt: "t" });
      return true;
    },
    async remove(id) {
      out.removed.push(id);
      return true;
    },
  };
  return out;
}

function mount(point: [number, number, number] | null, points: Array<[number, number, number]> = [], saved = fakeSaved()) {
  const view = fakeView();
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => createRoot(host).render(<I18nProvider><ClipBoxPanel view={view} point={point} points={points} saved={saved} onSave={null} /></I18nProvider>));
  const el = <T extends Element = HTMLInputElement>(id: string) => host.querySelector(`[data-testid="viewer3d-clipbox-${id}"]`) as unknown as T;
  const type = (id: string, value: string) => {
    const input = el(id);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  };
  const click = async (id: string) => { await act(async () => el("" + id).click()); };
  return { view, el, type, click, saved };
}

describe("ClipBoxPanel", () => {
  it("箱を表示し、数値を入れると反映する。変えていない欄は反映しない", () => {
    const { view, el, type } = mount(null);
    expect(el("size-0").value).toBe("100.0");
    type("size-0", "100.0");
    expect(view.applied).toHaveLength(0);
    type("size-0", "24");
    expect(view.applied.at(-1)!.size).toEqual([24, 80, 60]);
    expect(el("point").hasAttribute("disabled")).toBe(true);
  });

  it("立方体は一番長い辺にそろえ、以後は 3 辺を同時に変える。目印を中心にする", () => {
    const { view, el, type } = mount([1, 2, 3]);
    act(() => el("cube").click());
    expect(view.applied.at(-1)!.size).toEqual([100, 100, 100]);
    type("size-2", "10");
    expect(view.applied.at(-1)!.size).toEqual([10, 10, 10]);
    act(() => el("point").click());
    expect(view.applied.at(-1)!.center).toEqual([1, 2, 3]);
    act(() => el("reset").click());
    expect(el("size-0").value).toBe("100.0");
  });

  it("目印を囲む。幅が 0 の向きはボクセル 1 個分で、理由を出す", async () => {
    const { view, el, click } = mount(null, [[0, 0, 5], [10, 0, 9]]);
    await click("surround");
    expect(view.applied.at(-1)!.size).toEqual([10, 2, 4]);
    expect(view.applied.at(-1)!.center).toEqual([5, 0, 7]);
    expect(el("message").textContent).toContain("one voxel");
  });

  it("目印が無ければ囲めない", () => {
    expect(mount(null).el("surround").hasAttribute("disabled")).toBe(true);
  });

  it("自動クロップは帯の無いとき理由を出す", async () => {
    const { view, el, click } = mount(null);
    await click("auto");
    expect(view.applied.at(-1)!.size).toEqual([90, 80, 60]);
    expect(el<HTMLElement>("message")).toBeNull();
    view.trimmed = false;
    await click("auto");
    expect(el("message").textContent).toContain("No constant border");
  });

  it("コピーして貼り付けると同じ箱。別の座標系の箱は断る", async () => {
    let clip = "";
    Object.assign(navigator, { clipboard: { writeText: async (s: string) => void (clip = s), readText: async () => clip } });
    const { view, el, type, click } = mount(null);
    type("size-0", "24");
    await click("copy");
    await click("reset");
    await click("paste");
    expect(view.applied.at(-1)!.size).toEqual([24, 80, 60]);
    clip = clip.replace("for-1", "for-2");
    const before = view.applied.length;
    await click("paste");
    expect(view.applied).toHaveLength(before);
    expect(el("message").textContent).toContain("another frame of reference");
  });

  it("名前を付けて保存し、選んで呼び出し・削除する", async () => {
    const saved = fakeSaved();
    const { view, el, type, click } = mount(null, [], saved);
    expect(el("recall").hasAttribute("disabled")).toBe(true);
    // 名前の欄を空に戻す更新で、一覧が描き直される（本物の持ち主は保存のたびに描き直す）。
    type("name", "内耳");
    await click("store");
    expect(saved.boxes.map((b) => b.label)).toEqual(["内耳"]);
    expect(el<HTMLSelectElement>("list").options).toHaveLength(2);
    act(() => {
      const list = el<HTMLSelectElement>("list");
      list.value = "b0";
      list.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("recall");
    expect(view.applied.at(-1)!.size).toEqual(full.size);
    await click("delete");
    expect(saved.removed).toEqual(["b0"]);
  });

  it("座標系の無い画像では、保存と貼り付けを出さない", () => {
    const { el } = mount(null, [], fakeSaved(null));
    expect(el<HTMLElement>("list")).toBeNull();
    expect(el("paste").hasAttribute("disabled")).toBe(true);
  });
});
