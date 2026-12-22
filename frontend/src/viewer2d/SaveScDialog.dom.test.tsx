// @vitest-environment jsdom
/*
 * SC 保存ダイアログの DOM 煙テスト: 既定のまま保存まで通る（四隅の文字つき）／選択で画像が変わる／失敗で閉じない／連打で 1 回／送り先の注意。
 */
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { SaveScDialog } from "./SaveScDialog";
import type { CaptureOptions, TileSnapshot } from "../viewer/screenCaptureCompose";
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

/** 選択をそのまま画像の名前にする偽の撮影結果。 */
function fakeSnapshot(over: Partial<TileSnapshot> = {}): TileSnapshot {
  const render = vi.fn((o: CaptureOptions) => Promise.resolve(`img:${[o.roi, o.text, o.orient, o.colorbar].map(Number).join("")}`));
  return { available: { roi: true, text: true, orient: true, colorbar: true }, roiCount: 2, pixelSpacing: [0.7, 0.7], render, ...over };
}
async function open(snapshot: TileSnapshot, dest: ScreenCaptureDestination = { kind: "local" }, request?: ComponentProps<typeof SaveScDialog>["request"]) {
  const destination = () => Promise.resolve(dest);
  await act(async () => {
    root.render(createElement(I18nProvider, null,
      createElement(SaveScDialog, { snapshot, destination, save, onSaved, onClose, request })));
  });
}
const click = async (id: string) => { await act(async () => { q<HTMLElement>(id)!.click(); }); };
const src = () => q<HTMLImageElement>("save-sc-preview")!.getAttribute("src");

describe("SaveScDialog", () => {
  it("既定のまま保存すると、四隅の文字つきの画像（カラーバーなし）を、患者情報あり・画素間隔つきで送る", async () => {
    await open(fakeSnapshot());
    expect(src()).toBe("img:1110");
    expect(q("save-sc-text-warn")).not.toBeNull();
    expect(q("save-sc-destination")).toBeNull();
    await click("save-sc-save");
    expect(save).toHaveBeenCalledWith("img:1110", "GRAPHY SC", { containsPatientText: true, pixelSpacing: [0.7, 0.7] });
    expect(onSaved).toHaveBeenCalledWith(result);
  });

  it("選択を変えるとその画像を作り直し、四隅の文字を外すと患者情報なしで送る", async () => {
    await open(fakeSnapshot());
    await click("save-sc-include-text");
    await click("save-sc-include-colorbar");
    expect(src()).toBe("img:1011");
    expect(q("save-sc-text-warn")).toBeNull();
    await click("save-sc-save");
    expect(save).toHaveBeenCalledWith("img:1011", "GRAPHY SC", { containsPatientText: false, pixelSpacing: [0.7, 0.7] });
  });

  it("画面に無い種類は選べず、入らない", async () => {
    await open(fakeSnapshot({ available: { roi: false, text: false, orient: true, colorbar: false }, roiCount: 0, pixelSpacing: null }));
    for (const id of ["roi", "text", "colorbar"]) expect(q<HTMLInputElement>(`save-sc-include-${id}`)!.disabled, id).toBe(true);
    expect(q<HTMLInputElement>("save-sc-include-orient")!.disabled).toBe(false);
    expect(src()).toBe("img:0010");
    await click("save-sc-save");
    expect(save).toHaveBeenCalledWith("img:0010", "GRAPHY SC", { containsPatientText: false, pixelSpacing: null });
  });

  it("画像を作れなかったときは、黙って保存しない", async () => {
    await open(fakeSnapshot({ render: () => Promise.resolve(null) }));
    expect(q("save-sc-roi-failed")).not.toBeNull();
    expect(q<HTMLButtonElement>("save-sc-save")!.disabled).toBe(true);
  });

  it("失敗は中に出して閉じない。保存中の連打は 1 回", async () => {
    let reject!: (e: Error) => void;
    save.mockReturnValue(new Promise((_, r) => { reject = r; }));
    await open(fakeSnapshot());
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
    await open(fakeSnapshot(), { kind: "auto-send", aeTitle: "MAINPACS" });
    expect(q("save-sc-destination")!.textContent).toContain("MAINPACS");
    for (const kind of ["web", "unknown"] as const) {
      act(() => root.unmount());
      root = createRoot(host);
      await open(fakeSnapshot(), { kind });
      expect(q("save-sc-destination"), kind).not.toBeNull();
    }
  });

  describe("外部 AI クライアントの依頼", () => {
    const onResult = vi.fn();
    beforeEach(() => onResult.mockReset());
    const req = (init: { text?: boolean; colorbar?: boolean } = {}, description?: string) => ({ client: "tester", init, description, onResult });

    it("依頼元を表示し、チェックの初期値と説明を反映する。保存すると使った内容を返す", async () => {
      await open(fakeSnapshot(), { kind: "local" }, req({ text: false, colorbar: true }, "肝臓の記録"));
      expect(q("save-sc-requester")!.textContent).toContain("tester");
      expect(src()).toBe("img:1011");
      expect(q<HTMLInputElement>("save-sc-description")!.value).toBe("肝臓の記録");
      await click("save-sc-save");
      expect(onResult).toHaveBeenCalledTimes(1);
      expect(onResult.mock.calls[0][0]).toMatchObject({ ok: true, data: { seriesNumber: 1003, text: false, colorbar: true, containsPatientText: false, pixelSpacingWritten: true, seriesDescription: "肝臓の記録" } });
    });

    it("画面に無い要素は、依頼されても入らない", async () => {
      await open(fakeSnapshot({ available: { roi: true, text: false, orient: true, colorbar: false } }), { kind: "local" }, req({ text: true, colorbar: true }));
      expect(src()).toBe("img:1010");
    });

    it("保存せずに閉じると declined を 1 回だけ返す", async () => {
      await open(fakeSnapshot(), { kind: "local" }, req());
      act(() => root.unmount());
      expect(onResult).toHaveBeenCalledTimes(1);
      expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
      root = createRoot(host);
    });

    it("120 秒、押されなければ declined で閉じる", async () => {
      vi.useFakeTimers();
      try {
        await open(fakeSnapshot(), { kind: "local" }, req());
        await act(async () => { await vi.advanceTimersByTimeAsync(120_001); });
        expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
        expect(onClose).toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    });
  });
});
