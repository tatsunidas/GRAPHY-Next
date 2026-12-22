// @vitest-environment jsdom
/*
 * 画素置換ダイアログの DOM 煙テスト: 既定のまま開く → 値の候補 → 欠けがあると作成できない → 埋め方を選ぶと送る。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";

const load = vi.fn();
const save = vi.fn();
vi.mock("../viewer/maskReplaceSource", async () => {
  const { fillGaps } = await import("../viewer/maskReplace");
  return {
    loadMaskReplaceSource: (...a: unknown[]) => load(...a),
    saveMaskedSeries: (...a: unknown[]) => save(...a),
    filledMaskOf: (s: import("../viewer/maskReplaceSource").MaskReplaceSource, f: "shape" | "or" | "none" | null) =>
      fillGaps(s.structures, s.gaps, s.layout, f ?? "none"),
  };
});

import { MaskReplaceDialog } from "./MaskReplaceDialog";
import { findGaps } from "../viewer/maskReplace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function source(painted: number[]) {
  const fg = new Uint8Array(4 * 3);
  for (const s of painted) fg.fill(1, s * 4, s * 4 + 2);
  const structures = [{ name: "liver", fg }];
  const layout = { cols: 2, rows: 2, order: [0, 1, 2], positions: [0, 1, 2] };
  const slice = { imageId: "wadouri:/api/instances/1.2/file", values: Float32Array.from([-1024, 0, 10, 20]), sopInstanceUid: "1.2" };
  return {
    structures, layout, gaps: findGaps(structures, layout), slices: [slice, slice, slice],
    stats: { min: -1024, max: 20, integral: true }, suvScale: 1, unit: "HU", window: { center: 0, width: 400 },
  };
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  load.mockReset();
  save.mockReset().mockResolvedValue({ ok: true, seriesInstanceUid: "9", instanceCount: 3 });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const el = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const click = async (id: string) => { act(() => el(id)!.click()); await wait(); };

async function open() {
  act(() => {
    root.render(createElement(I18nProvider, null, createElement(MaskReplaceDialog, {
      context: { studyUid: "1", seriesUid: "2", seriesDescription: "Abdomen", modality: "CT", imageIds: [] },
      rois: [{ operand: { kind: "shape", uid: "a" }, name: "liver" }],
      onClose: vi.fn(),
    })));
  });
  await wait();
}

const runButton = () => el<HTMLButtonElement>("replace-run")!;

describe("MaskReplaceDialog", () => {
  it("値は空欄で作成できない。候補を押すと作成できる（欠けなし）", async () => {
    load.mockResolvedValue(source([0, 1, 2]));
    await open();
    expect(el<HTMLInputElement>("replace-value")!.value).toBe("");
    expect(runButton().disabled).toBe(true);
    expect(el("replace-gaps")).toBeNull();
    await click("replace-value-air");
    expect(el<HTMLInputElement>("replace-name")!.value).toContain("-1000 HU");
    await click("replace-run");
    expect(save.mock.calls[0][1]).toMatchObject({ side: "outside", value: -1000, gapFill: null });
    expect(el("replace-result")!.textContent).toContain("3");
  });

  it("欠けがあると、埋め方を選ぶまで作成できない", async () => {
    load.mockResolvedValue(source([0, 2]));
    await open();
    await click("replace-value-air");
    expect(el("replace-gap-count")!.textContent).toContain("1");
    expect(el("replace-preview-2")).not.toBeNull();
    expect(runButton().disabled).toBe(true);
    await click("replace-fill-or");
    expect(runButton().disabled).toBe(false);
    await click("replace-run");
    expect(save.mock.calls[0][1]).toMatchObject({ gapFill: "or" });
  });

  it("対象外は理由を出して作らせない", async () => {
    load.mockResolvedValue("modality");
    await open();
    expect(el("replace-refusal")).not.toBeNull();
    expect(runButton().disabled).toBe(true);
  });
});

describe("MaskReplaceDialog: 外部 AI クライアントの依頼", () => {
  async function openRequest() {
    const onResult = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root.render(createElement(I18nProvider, null, createElement(MaskReplaceDialog, {
        context: { studyUid: "1", seriesUid: "2", seriesDescription: "Abdomen", modality: "CT", imageIds: [] },
        rois: [{ operand: { kind: "shape", uid: "a" }, name: "liver" }],
        onClose,
        request: { client: "test-client", side: "inside", value: -500, onResult },
      })));
    });
    await wait();
    return { onResult, onClose };
  }

  it("指定値で開き、開いただけでは保存しない。［作成］で結果を 1 回返す", async () => {
    load.mockResolvedValue(source([0, 1, 2]));
    const { onResult } = await openRequest();
    expect(el("replace-requester")!.textContent).toContain("test-client");
    expect(el<HTMLInputElement>("replace-value")!.value).toBe("-500");
    expect(el<HTMLInputElement>("replace-side-inside")!.checked).toBe(true);
    expect(save).not.toHaveBeenCalled();
    await click("replace-run");
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0]).toMatchObject({ ok: true, data: { instanceCount: 3, side: "inside", value: -500, gapFill: null } });
  });

  it("欠けがあると、利用者が埋め方を選ぶまで作成できない", async () => {
    load.mockResolvedValue(source([0, 2]));
    await openRequest();
    expect(runButton().disabled).toBe(true);
    await click("replace-fill-or");
    expect(runButton().disabled).toBe(false);
  });

  it("［作成］を押さずに外れると declined で、保存しない", async () => {
    load.mockResolvedValue(source([0, 1, 2]));
    const { onResult } = await openRequest();
    act(() => root.render(null));
    expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
    expect(save).not.toHaveBeenCalled();
  });

  it("120 秒［作成］が押されなければ閉じて declined", async () => {
    load.mockResolvedValue(source([0, 1, 2]));
    vi.useFakeTimers();
    try {
      const onResult = vi.fn();
      const onClose = vi.fn();
      act(() => {
        root.render(createElement(I18nProvider, null, createElement(MaskReplaceDialog, {
          context: { studyUid: "1", seriesUid: "2", seriesDescription: "Abdomen", modality: "CT", imageIds: [] },
          rois: [{ operand: { kind: "shape", uid: "a" }, name: "liver" }],
          onClose,
          request: { client: "c", side: "outside", value: 0, onResult },
        })));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(119_000); });
      expect(onResult).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(onResult).toHaveBeenCalledWith({ ok: false, error: "declined" });
      expect(onClose).toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
