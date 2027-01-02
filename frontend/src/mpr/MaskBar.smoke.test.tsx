// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const replies = vi.fn();
vi.mock("../viewer/maskBridge", () => ({ requestVisibleMasks: (...a: unknown[]) => replies(...a) }));
vi.mock("../viewer/visibleMasks", () => ({ imageKey: (id: string) => `${id}#1` }));
vi.mock("@cornerstonejs/core", () => ({
  imageLoader: { loadAndCacheImage: () => Promise.resolve() },
  metaData: {
    get: (type: string, id: string) => (type === "imagePlaneModule"
      ? { imagePositionPatient: [0, 0, Number(id.slice(1))], rowCosines: [1, 0, 0], columnCosines: [0, 1, 0], columnPixelSpacing: 1, rowPixelSpacing: 1, rows: 2, columns: 2 }
      : { seriesInstanceUID: "S" }),
  },
}));
vi.mock("../log", () => ({ log: { warn: vi.fn() } }));
vi.mock("../i18n/i18n", () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t }) };
});

import { registerVolumeSources } from "../viewer/volumeSources";
import { MaskBar } from "./MaskBar";
import { mergeReplies, useMprMasks, type Held, type MaskSections } from "./useMprMasks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shared = {
  id: "m",
  segments: [{ value: 1, color: [255, 0, 0] as [number, number, number], label: "liver" }],
  planes: [{ keys: ["i1#1"], rows: 2, cols: 2, x0: 0, y0: 0, w: 1, h: 1, data: new Uint8Array([1]) }],
};

let state: MaskSections;
function Host() {
  state = useMprMasks("vol");
  return <MaskBar masks={state} prefix="mpr" />;
}

describe("MaskBar", () => {
  it("2D の塗りを受け取り、ボタンでまとめて隠す・出す", async () => {
    vi.useFakeTimers();
    registerVolumeSources("vol", ["i0", "i1", "i2"]);
    replies.mockResolvedValue([{ windowId: "w", signature: "a", masks: [shared], tooLarge: false }]);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<Host />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    expect(q("mpr-mask-item")?.textContent).toBe("liver");
    expect(state.stacks).toHaveLength(1);
    await act(async () => q("mpr-mask-toggle")!.click());
    expect(state.stacks).toHaveLength(0);
    expect(q("mpr-mask-toggle")!.getAttribute("aria-pressed")).toBe("false");
    expect(q("mpr-mask-item")).not.toBeNull(); // 隠していても一覧は残る
    await act(async () => q("mpr-mask-toggle")!.click());
    expect(state.stacks).toHaveLength(1);

    // 2D の窓が閉じると、数回の無応答で消える
    replies.mockResolvedValue([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(q("mpr-mask-bar")).toBeNull();
    await act(async () => root.unmount());
    vi.useRealTimers();
  });
});

describe("mergeReplies", () => {
  const reply = (signature: string, masks: typeof shared[] | null) => ({ windowId: "w", signature, masks, tooLarge: false });

  it("同じ印は取り直さず、塗りが消えた返事は反映する", () => {
    const held = new Map<string, Held>();
    expect(mergeReplies(held, [reply("a", [shared])])).toBe(true);
    expect(mergeReplies(held, [reply("a", null)])).toBe(false);
    expect(held.get("w")!.masks).toHaveLength(1);
    expect(mergeReplies(held, [reply("", [])])).toBe(true);
    expect(held.get("w")!.masks).toHaveLength(0);
  });
});
