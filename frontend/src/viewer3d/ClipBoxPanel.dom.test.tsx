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
  };
}

function mount(point: [number, number, number] | null) {
  const view = fakeView();
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => createRoot(host).render(<I18nProvider><ClipBoxPanel view={view} point={point} onSave={null} /></I18nProvider>));
  const el = <T extends Element = HTMLInputElement>(id: string) => host.querySelector(`[data-testid="viewer3d-clipbox-${id}"]`) as unknown as T;
  const type = (id: string, value: string) => {
    const input = el(id);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  };
  return { view, el, type };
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
});
