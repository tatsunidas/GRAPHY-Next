// @vitest-environment jsdom
/*
 * AI の下書きの窓の DOM 煙テスト: チェックは全部外れた状態／選んだ画像だけを送る／選んだ文の番号だけが返る／
 * 根拠を確かめられない文に枠を出さない／モデル未確認なら画像を用意しない／確認の窓で取り消すと何も残さない。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import { AiDraftDialog } from "./AiDraftDialog";

const bridge = { aiReportDraftCheck: vi.fn(), aiReportDraft: vi.fn() };
const receive = vi.fn();
const render = vi.fn();
vi.mock("../desktopBridge", () => ({ desktop: () => bridge }));
vi.mock("../api", () => ({
  fetchSeries: async () => [{ seriesInstanceUid: "1.2", seriesNumber: 2 }],
  receiveReportAiDraft: (...a: unknown[]) => receive(...a),
}));
vi.mock("./aiDraftImages", () => ({
  MAX_IMAGE_CHARS: 100,
  MAX_TOTAL_CHARS: 1000,
  base64Of: (s: string) => s.split(",")[1],
  fitImage: async (s: string) => s,
  renderDraftImage: (...a: unknown[]) => render(...a),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const onInsert = vi.fn();
const onClose = vi.fn();
const all = <T extends Element>(id: string) => Array.from(document.querySelectorAll(`[data-testid="${id}"]`)) as unknown as T[];
const q = <T extends Element>(id: string) => all<T>(id)[0];
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const keys = [1, 2].map((n) => ({ sopInstanceUid: `1.2.${n}`, seriesInstanceUid: "1.2", frameNumber: null, label: `k${n}`, annotation: "", sortOrder: n }));
const open = async () => {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(AiDraftDialog, {
      mode: "desktop" as never, studyUid: "1", keyImages: keys, clinicalHistory: "secret history", editedBy: "me",
      save: async () => "r1", onInsert, onClose,
    })));
  });
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
  bridge.aiReportDraftCheck.mockResolvedValue({ ok: true, label: "lan", model: "vlm" });
  bridge.aiReportDraft.mockResolvedValue({ ok: true, text: "reply", provenance: { label: "lan", model: "vlm", endpointHost: "h" } });
  render.mockImplementation(async (_m, _s, key) => ({ key, src: `data:image/png;base64,${key.label}`, mask: "none", burnedIn: false }));
  receive.mockResolvedValue({
    draftId: 7,
    sentences: [
      { index: 0, text: "a", image: 1, box: [100, 100, 200, 200], problem: null },
      { index: 1, text: "b", image: 5, box: [1, 1, 2, 2], problem: "NO_SUCH_IMAGE" },
      { index: 2, text: "c", image: 1, box: [300, 300, 400, 400], problem: null },
    ],
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("AiDraftDialog", () => {
  it("選んだ画像だけを送り、選んだ文の番号だけを返す", async () => {
    await open();
    await click(all("ai-draft-image")[0]);
    await click(q("ai-draft-next"));
    const sent = bridge.aiReportDraft.mock.calls[0][0];
    expect(sent.images.map((i: { base64: string }) => i.base64)).toEqual(["k2"]);
    expect(sent.prompt).not.toContain("secret history");
    expect(receive.mock.calls[0][1].images).toEqual([{ sopInstanceUid: "1.2.2", frameNumber: null }]);
    const checks = all<HTMLInputElement>("ai-draft-check");
    expect(checks.map((c) => c.checked)).toEqual([false, false, false]);
    expect(q<HTMLButtonElement>("ai-draft-insert").disabled).toBe(true);
    expect(all("ai-draft-evidence-box")).toHaveLength(1);
    await click(all("ai-draft-sentence")[1]);
    expect(all("ai-draft-evidence-box")).toHaveLength(0);
    await click(checks[2]);
    await click(q("ai-draft-insert"));
    expect(onInsert).toHaveBeenCalledWith(7, [2]);
    expect(onClose).toHaveBeenCalled();
  });

  it("確認の窓で取り消すと、下書きを残さない", async () => {
    bridge.aiReportDraft.mockResolvedValue({ ok: false, error: "canceled" });
    await open();
    await click(q("ai-draft-next"));
    expect(bridge.aiReportDraft).toHaveBeenCalledTimes(1);
    expect(receive).not.toHaveBeenCalled();
    expect(q("ai-draft-error")).toBeUndefined();
    expect(all("ai-draft-image")).toHaveLength(2);
  });

  it("モデルが未確認なら、画像を用意しない", async () => {
    bridge.aiReportDraftCheck.mockResolvedValue({ ok: false, error: "model-not-confirmed", modelName: "x" });
    await open();
    expect(render).not.toHaveBeenCalled();
    expect(q("ai-draft-error")).toBeDefined();
    expect(q<HTMLButtonElement>("ai-draft-next").disabled).toBe(true);
  });
});
