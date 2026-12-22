// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Series, Study } from "../api";
import { I18nProvider } from "../i18n/i18n";
import type { SettingsMap } from "../settings/settingsApi";
import { HangingProtocolSaveDialog } from "./HangingProtocolSaveDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const series = (uid: string, n: number, desc: string): Series => ({
  seriesInstanceUid: uid, modality: "MR", seriesNumber: n, seriesDescription: desc,
  sopClassUid: "1.2.840.10008.5.1.4.1.1.4", numberOfInstances: 1,
});
const list = [series("a", 1, "T1 post"), series("b", 2, "T1"), series("c", 3, "T2")];
const study: Study = { studyInstanceUid: "S", patientId: "P", patientName: null, studyDate: null, studyDescription: "brain", modality: "MR" } as Study;

let store: SettingsMap = {};
const load = vi.fn(async () => ({ ...store }));
const save = vi.fn(async (u: SettingsMap) => { store = { ...store, ...u }; return { ...store }; });
const onSaved = vi.fn();
let host: HTMLDivElement;
let root: Root;

const mount = async () => {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(HangingProtocolSaveDialog, {
      study,
      tiles: [list[2], list[1]].map((s) => ({ studyUid: "S", series: s, virtual: false })),
      grid: { rows: 1, cols: 2 },
      loadSeries: async () => list,
      load, save, onSaved, onClose: vi.fn(),
    })));
  });
};
beforeEach(() => {
  vi.clearAllMocks();
  store = {};
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const el = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const all = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)] as HTMLElement[];
const click = async (id: string) => { await act(async () => { el(id)!.click(); }); };
const type = (id: string, value: string) => {
  const input = el(id) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};
const stored = () => Object.entries(store).filter(([k]) => k.startsWith("hanging.protocol.")).map(([, v]) => JSON.parse(v));

describe("HangingProtocolSaveDialog", () => {
  it("名前だけ入れて、既定のまま保存できる。同じ名前はもう一度保存すると上書き", async () => {
    await mount();
    expect(all("hanging-save-row").map((r) => r.dataset.same)).toEqual(["true", "true"]);
    expect(all("hanging-save-by").map((x) => (x as HTMLSelectElement).value)).toEqual(["description", "number"]);
    await click("hanging-save-commit");
    expect(el("hanging-save-errors")).not.toBeNull();
    expect(save).not.toHaveBeenCalled();
    type("hanging-save-name", "頭部");
    await click("hanging-save-commit");
    expect(onSaved).toHaveBeenCalledWith("頭部");
    expect(stored()).toHaveLength(1);
    expect(stored()[0].slots.map((s: { series: unknown }) => s.series)).toEqual([
      { modality: "MR", descriptionContains: "T2" },
      { modality: "MR", numberEquals: 2 },
    ]);
    // 実際の画面は保存で閉じる。開き直して同じ名前を入れる。
    act(() => root.unmount());
    root = createRoot(host);
    await mount();
    type("hanging-save-name", "頭部");
    expect(el("hanging-save-overwrite-note")).not.toBeNull();
    await click("hanging-save-commit");
    expect(stored()).toHaveLength(1);
  });

  it("再現できない指定は行に出し、保存の失敗は理由を出して成功にしない", async () => {
    await mount();
    type("hanging-save-name", "x");
    type("hanging-save-value", "T1");
    expect(all("hanging-save-row")[0].dataset.same).toBe("false");
    save.mockRejectedValueOnce(new Error("403"));
    await click("hanging-save-commit");
    expect(el("hanging-save-errors")!.textContent).toContain("403");
    expect(onSaved).not.toHaveBeenCalled();
  });
});
