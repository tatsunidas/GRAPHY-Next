// @vitest-environment jsdom
/*
 * プラグイン保存の確認ダイアログの DOM 煙テスト: アンギオ SR の確認で、病変の一覧があるときだけ
 * 「病変 N 件（印の位置を含む）」の行が出る。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { PluginSaveConfirmDialog, type PluginSaveRequest } from "./PluginSaveConfirmDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: PluginSaveRequest = {
  kind: "angio-sr",
  analysisKind: "qca",
  pluginName: "Angio Quant",
  pluginVersion: "0.1.0",
  seriesDescription: "QCA",
  instanceCount: 1,
  mode: "standalone",
};

let host: HTMLDivElement;
let root: Root;
const onConfirm = vi.fn();
const onCancel = vi.fn();

const mount = async (request: PluginSaveRequest) => {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(PluginSaveConfirmDialog, { request, onConfirm, onCancel })));
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const lesionsRow = () => document.querySelector('[data-testid="plugin-save-lesions"]');

describe("PluginSaveConfirmDialog の病変の行", () => {
  it("lesionCount があれば、その件数の行を出す（解析の行は従来どおり出る）", async () => {
    await mount({ ...base, lesionCount: 2 });
    expect(document.querySelector('[data-testid="plugin-save-analysis"]')).not.toBeNull();
    const row = lesionsRow();
    expect(row).not.toBeNull();
    // 件数は文の中の「その位置」に出る（他の数字と取り違えない）。
    expect(row!.textContent).toMatch(/^(病変 2 件（印の位置を含む）|2 lesion\(s\), including the marked positions)$/);
  });

  it("lesionCount が無ければ行を出さない", async () => {
    await mount(base);
    expect(document.querySelector('[data-testid="plugin-save-analysis"]')).not.toBeNull();
    expect(lesionsRow()).toBeNull();
  });

  it("確認と取り消しのボタンは従来どおり動く", async () => {
    await mount({ ...base, lesionCount: 3 });
    const buttons = Array.from(document.querySelectorAll("button"));
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    await act(async () => { buttons[buttons.length - 1].click(); });
    expect(onConfirm.mock.calls.length + onCancel.mock.calls.length).toBe(1);
  });
});
