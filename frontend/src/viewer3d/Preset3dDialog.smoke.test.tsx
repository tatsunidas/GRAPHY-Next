// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 3D プリセットのダイアログの DOM 煙テスト: 設定 API はメモリ、ビューは偽物。既定のまま（グループなし）保存→管理で改名→上書き→削除。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { CINE_PARAM_FALLBACK } from "../viewer/cinematicPreset";
import { presetToUserLut } from "../viewer/lutProfile";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store: Record<string, string> = {};
vi.mock("../settings/settingsApi", () => ({
  fetchSettings: async () => ({ ...store }),
  saveSettings: async (u: Record<string, string>) => {
    Object.assign(store, u);
    return { ...store };
  },
}));

import { Preset3dDialog } from "./Preset3dDialog";
import { extractPresets3d } from "./preset3dStore";

const lut = presetToUserLut(
  [{ x: 0, r: 0, g: 0, b: 0 }, { x: 100, r: 1, g: 1, b: 1 }],
  [{ x: 0, o: 0 }, { x: 100, o: 0.5 }],
  "CT-Bone",
);
let cine = { ...CINE_PARAM_FALLBACK };
const view = { getUserLut: () => lut, getCinematic: () => ({ ...cine }) } as unknown as VtkVolumeView;
const onSaved = vi.fn();
const onDeleted = vi.fn();

let host: HTMLDivElement;
let root: Root;
const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
};
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const click = async (id: string) => { await act(async () => { q(id).click(); }); await flush(); };
const type = async (id: string, v: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(q(id), v); q(id).dispatchEvent(new Event("input", { bubbles: true })); });
};
const render = async (mode: "save" | "manage") => {
  await act(async () => {
    root.render(
      createElement(I18nProvider, null, createElement(Preset3dDialog, { view, modality: "CT", mode, onClose: () => {}, onSaved, onDeleted })),
    );
  });
  await flush();
};

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  cine = { ...CINE_PARAM_FALLBACK };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Preset3dDialog", () => {
  it("保存→改名→上書き→削除", async () => {
    await render("save");
    await type("preset3d-name", "mine");
    await click("preset3d-save");
    let items = extractPresets3d(store).items;
    expect(items.map((p) => [p.name, p.group, p.modality])).toEqual([["mine", "", "CT"]]);
    expect(onSaved).toHaveBeenCalled();

    await render("manage");
    await click("preset3d-rename");
    await type("preset3d-edit-name", "renamed");
    await type("preset3d-edit-group", "chest");
    await click("preset3d-edit-ok");
    items = extractPresets3d(store).items;
    expect([items[0].name, items[0].group]).toEqual(["renamed", "chest"]);

    cine = { ...cine, ambient: 0.9 };
    await click("preset3d-overwrite");
    expect(extractPresets3d(store).items[0].cine.ambient).toBe(0.9);

    await click("preset3d-delete");
    expect(extractPresets3d(store).items).toHaveLength(1);
    await click("preset3d-delete");
    expect(extractPresets3d(store).items).toHaveLength(0);
    expect(onDeleted).toHaveBeenCalledWith(items[0].id);
  });
});
