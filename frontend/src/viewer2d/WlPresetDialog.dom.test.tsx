// @vitest-environment jsdom
/*
 * W/L プリセットの編集の DOM 煙テスト。保存先は偽物にして、実際に開いて欄を操作する。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => ({ settings: {} as Record<string, string> }));
vi.mock("../settings/settingsApi", () => ({
  fetchSettings: vi.fn(async () => store.settings),
  saveSettings: vi.fn(async (u: Record<string, string>) => Object.assign(store.settings, u)),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  store.settings = {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function mount() {
  const { I18nProvider } = await import("../i18n/i18n");
  const { WlPresetDialog } = await import("./WlPresetDialog");
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(WlPresetDialog, { open: true, onClose: () => {} })));
  });
}
const el = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const click = async (e: HTMLElement) => { await act(async () => e.click()); };
const set = async (id: string, value: string) => {
  const e = el<HTMLInputElement | HTMLSelectElement>(id);
  await act(async () => {
    const proto = e instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(e, value);
    e.dispatchEvent(new Event(e instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const saved = () => JSON.parse(store.settings["viewer.wlPresets"]) as Record<string, unknown>[];
const rowIds = () => [...document.querySelectorAll('[data-testid^="wl-preset-row-"]')].map((r) => r.getAttribute("data-testid")!.slice("wl-preset-row-".length));

describe("WlPresetDialog", () => {
  it("一覧にキー・値・未設定が出る。モダリティで絞れる", async () => {
    await mount();
    expect(rowIds()).toEqual(["brain", "soft", "lung", "bone", "abdomen", "liver", "tumor"]);
    expect(el("wl-preset-row-brain").textContent).toContain("F2");
    expect(el("wl-preset-row-tumor").textContent).toMatch(/未設定|Not set/);
    await set("wl-preset-filter", "MR");
    expect(rowIds()).toEqual([]);
  });
  it("腫瘍の枠に値を入れて保存すると、ラベルは i18n のまま残る", async () => {
    await mount();
    await click(el("wl-preset-row-tumor").querySelector("button")!);
    await click(el("wl-preset-edit"));
    await set("wl-preset-wl", "35");
    await set("wl-preset-ww", "60");
    await click(el("wl-preset-save"));
    expect(saved()[6]).toEqual({ key: "tumor", labelKey: "viewer2d.wl.tumor", center: 35, width: 60, modality: "CT", fkey: "F8" });
  });
  it("幅は 1 未満も入る。片方だけ・0 は断る", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    await mount();
    await click(el("wl-preset-new"));
    await set("wl-preset-name", "ADC");
    await set("wl-preset-form-modality", "MR");
    await set("wl-preset-wl", "0.001");
    await set("wl-preset-ww", "0");
    await click(el("wl-preset-save"));
    await set("wl-preset-ww", "");
    await click(el("wl-preset-save"));
    expect(alert).toHaveBeenCalledTimes(2);
    expect(store.settings["viewer.wlPresets"]).toBeUndefined();
    await set("wl-preset-ww", "0.002");
    await set("wl-preset-fkey", "F2");
    await click(el("wl-preset-save"));
    // MR の F2 は空いているので、CT の F2 はそのまま。
    expect(saved().filter((p) => p.fkey === "F2").map((p) => [p.modality, p.width])).toEqual([["CT", 80], ["MR", 0.002]]);
  });
  it("同じモダリティのキーは、尋ねてから移す。断れば変えない", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await mount();
    await click(el("wl-preset-row-soft").querySelector("button")!);
    await click(el("wl-preset-edit"));
    await set("wl-preset-fkey", "F2");
    await click(el("wl-preset-save"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(store.settings["viewer.wlPresets"]).toBeUndefined();
    confirm.mockReturnValue(true);
    await click(el("wl-preset-save"));
    expect(saved().slice(0, 2).map((p) => p.fkey)).toEqual(["", "F2"]);
  });
  it("行のモダリティ欄で変えられる。削除と既定に戻す", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await mount();
    await set("wl-preset-modality-lung", "");
    expect(saved()[2]).toMatchObject({ key: "lung", modality: "", fkey: "F4" });
    await click(el("wl-preset-row-brain").querySelector("button")!);
    await click(el("wl-preset-delete"));
    expect(saved().map((p) => p.key)).not.toContain("brain");
    await click(el("wl-preset-reset"));
    expect(store.settings["viewer.wlPresets"]).toBe("");
    expect(rowIds()[0]).toBe("brain");
  });
});
