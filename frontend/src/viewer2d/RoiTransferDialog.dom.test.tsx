// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 宛先選択ダイアログの煙テスト: 既定のまま「写す」で先頭の候補が渡る／選び直すとそちらが渡る／キャンセル。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { RoiTransferDialog } from "./RoiTransferDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const cands = [
  { id: "ct|1", label: "2: CT AXIAL", modality: "CT" },
  { id: "pet|1", label: "5: PET", modality: "PT" },
];
async function mount(onConfirm: (id: string) => void, onClose: () => void, candidates = cands) {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(RoiTransferDialog, { roiName: "Liver", candidates, onConfirm, onClose })));
  });
}
beforeEach(() => {
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("RoiTransferDialog（煙テスト）", () => {
  it("既定のまま［写す］で先頭の候補が渡る（選び直さなくても通る）", async () => {
    const onConfirm = vi.fn();
    await mount(onConfirm, vi.fn());
    expect(q("roi-transfer-dialog")!.textContent).toContain("Liver");
    expect((q("roi-transfer-tile-ct|1") as HTMLInputElement).checked).toBe(true);
    await act(async () => q("roi-transfer-confirm")!.click());
    expect(onConfirm).toHaveBeenCalledWith("ct|1");
  });
  it("選び直すとそちらが渡る。キャンセルは閉じるだけで確定しない", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    await mount(onConfirm, onClose);
    await act(async () => q("roi-transfer-tile-pet|1")!.click());
    await act(async () => q("roi-transfer-confirm")!.click());
    expect(onConfirm).toHaveBeenCalledWith("pet|1");
    await act(async () => q("roi-transfer-cancel")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  it("負例: 候補が無いときは［写す］が押せない（空の宛先を渡さない）", async () => {
    const onConfirm = vi.fn();
    await mount(onConfirm, vi.fn(), []);
    expect((q("roi-transfer-confirm") as HTMLButtonElement).disabled).toBe(true);
  });
});
