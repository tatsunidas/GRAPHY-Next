// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

const replies = vi.fn();
vi.mock("../viewer/fusionShare", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../viewer/fusionShare")>()),
  requestSharedFusion: (...a: unknown[]) => replies(...a),
}));
vi.mock("../api", () => ({
  fetchSeriesLayout: () => Promise.resolve({
    imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacingCol: 2, pixelSpacingRow: 2, imageWidth: 2, imageHeight: 2,
    zSpatial: [0, 1].map((z) => ({ z, imagePositionPatient: [0, 0, z * 2] })),
  }),
}));
vi.mock("../viewer/seriesLayout", () => ({ buildLayoutFromDto: () => ({ nC: 1, nT: 1, zStack: () => ["pet0", "pet1"] }) }));
vi.mock("@cornerstonejs/core", () => ({
  Enums: { Events: {} },
  imageLoader: {
    loadAndCacheImage: (id: string) => Promise.resolve({
      getPixelData: () => new Int16Array(4).fill(id === "pet0" ? 100 : 300), slope: 10, intercept: 0, preScale: undefined,
    }),
  },
  metaData: {
    get: (type: string, id: string) => {
      const pet = id.startsWith("pet");
      if (type === "imagePlaneModule") return { frameOfReferenceUID: pet ? "F.pet" : "F.ct" };
      if (type === "generalSeriesModule") return { seriesInstanceUID: pet ? "PET" : "CT", modality: pet ? "PT" : "CT" };
      if (type === "modalityLutModule") return { rescaleSlope: 10, rescaleIntercept: 0 };
      if (type === "petSeriesModule") return { units: "BQML" };
      return undefined;
    },
  },
}));
vi.mock("../log", () => ({ log: { warn: vi.fn() } }));
vi.mock("../i18n/i18n", () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t }) };
});

import { registerVolumeSources } from "../viewer/volumeSources";
import { setSuv } from "../viewer/suvStore";
import { FusionBar } from "./FusionBar";
import { useMprFusion, type FusionSections } from "./useMprFusion";
import type { SharedFusion } from "../viewer/fusionShare";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shared: SharedFusion = {
  fgStudyUid: "st", fgSeriesUid: "PET", label: "PET WB", c: 0, t: 0, lut: null, opacity: 0.5, blend: "normal",
  window: { center: 1500, width: 3000 }, tone: null,
  adjust: { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 }, registration: null, suv: null, spacing: null,
};
const reply = (fusion: SharedFusion, signature: string) => [{ windowId: "w", signature, changedAt: 1, fusion }];

let state: FusionSections;
function Host() {
  state = useMprFusion("vol", "standalone");
  return <FusionBar fusion={state} prefix="mpr" value={state.content ? state.valueAt([1, 1, 1]) : null} />;
}

describe("FusionBar", () => {
  it("2D の重ね合わせを受け取り、単位つきの値と注意を出し、ボタンで隠す。SUV は 1 回だけ", async () => {
    vi.useFakeTimers();
    registerVolumeSources("vol", ["ct0"]);
    // この窓の SUV の控えに値があっても、読み込みでは掛けない
    setSuv("PET", { scale: 0.01, unit: "SUVbw", type: "bw" });
    replies.mockResolvedValue(reply(shared, "a"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
    const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await act(async () => { root.render(<Host />); });
    await tick(100);
    expect(q("mpr-fusion-name")?.textContent).toBe("PET WB");
    // z=1 は 2 枚（1000 と 3000）の中間
    expect(q("mpr-fusion-value")?.textContent).toBe("2000 BQML");
    expect(q("mpr-fusion-unconfirmed")).not.toBeNull();
    expect(state.content?.scale).toBe(1);

    await act(async () => { (q("mpr-fusion-toggle") as HTMLButtonElement).click(); });
    expect(state.content).toBeNull();
    // 隠しても、前景だけの表示が使う内容は残る
    expect(state.loaded).not.toBeNull();
    expect(q("mpr-fusion-value")).toBeNull();
    await act(async () => { (q("mpr-fusion-toggle") as HTMLButtonElement).click(); });
    expect(state.content).not.toBeNull();

    const key = state.geometryKey;
    replies.mockResolvedValue(reply({ ...shared, opacity: 0.9, window: { center: 10, width: 20 } }, "a2"));
    await tick(1300);
    expect(state.content?.window).toEqual({ center: 10, width: 20 });
    expect(state.geometryKey).toBe(key);

    // 2D で SUV に切り替え、手で合わせた（注意は消える）
    replies.mockResolvedValue(reply({ ...shared, suv: { scale: 0.01, unit: "SUVbw", type: "bw" }, adjust: { ...shared.adjust, tx: 0.5 } }, "b"));
    await tick(1300);
    expect(q("mpr-fusion-value")?.textContent).toBe("20 SUVbw");
    expect(q("mpr-fusion-unconfirmed")).toBeNull();
    expect(state.geometryKey).not.toBe(key);

    // 2D で外した
    replies.mockResolvedValue([{ windowId: "w", signature: "", changedAt: 0, fusion: null }]);
    await tick(1300);
    expect(q("mpr-fusion-bar")).toBeNull();
    act(() => root.unmount());
    vi.useRealTimers();
  });
});
