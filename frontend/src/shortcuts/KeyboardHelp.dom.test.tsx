// @vitest-environment jsdom
/* ショートカット一覧に、W/L プリセットのキーが保存内容どおり出ること。 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../settings/settingsApi", () => ({
  fetchSettings: vi.fn(async () => ({
    "viewer.wlPresets": JSON.stringify([
      { key: "a", name: "MR の窓", center: 1, width: 2, modality: "MR", fkey: "F3" },
      { key: "b", name: "どれでも", modality: "", fkey: "F2" },
      { key: "c", name: "キーなし", center: 1, width: 2, modality: "", fkey: "" },
    ]),
  })),
  saveSettings: vi.fn(),
}));

describe("KeyboardHelp", () => {
  it("キー順に、割り当てのあるプリセットだけを出す", async () => {
    const { I18nProvider } = await import("../i18n/i18n");
    const { KeyboardHelp } = await import("./KeyboardHelp");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(createElement(I18nProvider, null, createElement(KeyboardHelp, { open: true, onClose: () => {} }))));
    const rows = [...document.querySelectorAll('[data-testid="sc-wl-presets"] tr')];
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["sc-wl-F2", "sc-wl-F3"]);
    expect(rows[1].textContent).toContain("MR の窓");
    await act(async () => root.unmount());
    host.remove();
  });
});
