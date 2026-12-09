// @vitest-environment jsdom
/*
 * SC 保存ダイアログの DOM 煙テスト: 既定のまま保存まで通る／失敗で閉じない／連打で 1 回／送り先の注意。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { SaveScDialog, type ScreenSnapshot } from "./SaveScDialog";
import type { ScreenCaptureDestination } from "./screenCaptureSave";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const save = vi.fn();
const onSaved = vi.fn();
const onClose = vi.fn();
const result = { seriesInstanceUid: "9", sopInstanceUid: "9.1", seriesNumber: 1003 };
const q = <T extends Element>(id: string) => document.querySelector(`[data-testid="${id}"]`) as T | null;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  save.mockReset().mockResolvedValue(result);
  onSaved.mockReset();
  onClose.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function open(snapshot: ScreenSnapshot, dest: ScreenCaptureDestination = { kind: "local" }) {
  const destination = () => Promise.resolve(dest);
  await act(async () => {
    root.render(createElement(I18nProvider, null,
      createElement(SaveScDialog, { snapshot, destination, save, onSaved, onClose })));
  });
}
const click = async (id: string) => { await act(async () => { q<HTMLElement>(id)!.click(); }); };
const withRoi: ScreenSnapshot = { plain: "data:image/png;base64,PLAIN", roiCount: 2, withRoi: "data:image/png;base64,ROI" };

describe("SaveScDialog", () => {
  it("既定のまま保存すると、ROI を重ねた画像と既定の説明を送る", async () => {
    await open(withRoi);
    expect(q<HTMLImageElement>("save-sc-preview")!.getAttribute("src")).toBe(withRoi.withRoi);
    expect(q("save-sc-destination")).toBeNull();
    await click("save-sc-save");
    expect(save).toHaveBeenCalledWith(withRoi.withRoi, "GRAPHY SC");
    expect(onSaved).toHaveBeenCalledWith(result);
  });

  it("チェックを外すと画像だけを送る。ROI が無ければチェックは使えない", async () => {
    await open(withRoi);
    await click("save-sc-include-roi");
    await click("save-sc-save");
    expect(save).toHaveBeenCalledWith(withRoi.plain, "GRAPHY SC");

    act(() => root.unmount());
    root = createRoot(host);
    await open({ plain: withRoi.plain, roiCount: 0, withRoi: null });
    expect(q<HTMLInputElement>("save-sc-include-roi")!.disabled).toBe(true);
    expect(q<HTMLImageElement>("save-sc-preview")!.getAttribute("src")).toBe(withRoi.plain);
  });

  it("ROI を重ねられなかったときは、黙って画像だけを保存しない", async () => {
    await open({ plain: withRoi.plain, roiCount: 1, withRoi: null });
    expect(q("save-sc-roi-failed")).not.toBeNull();
    expect(q<HTMLButtonElement>("save-sc-save")!.disabled).toBe(true);
  });

  it("失敗は中に出して閉じない。保存中の連打は 1 回", async () => {
    let reject!: (e: Error) => void;
    save.mockReturnValue(new Promise((_, r) => { reject = r; }));
    await open(withRoi);
    await click("save-sc-save");
    await click("save-sc-save");
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("disk full")); });
    expect(q("save-sc-error")!.textContent).toContain("disk full");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(q<HTMLButtonElement>("save-sc-save")!.disabled).toBe(false);
  });

  it("自動返送・web・設定を読めないときは、送り先の注意を出す", async () => {
    await open(withRoi, { kind: "auto-send", aeTitle: "MAINPACS" });
    expect(q("save-sc-destination")!.textContent).toContain("MAINPACS");
    for (const kind of ["web", "unknown"] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      await open(withRoi, { kind });
      expect(q("save-sc-destination"), kind).not.toBeNull();
    }
  });
});
