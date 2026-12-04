// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// テクスチャのマップのダイアログの DOM 煙テスト: PET で「PET の校正」の欄が出る・CT で出ない・
// 既定のまま実行すると auto を送る・校正しない（警告）を選ぶと none を送る・PET→CT に替えると auto に戻して送る。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";

const submitted: Record<string, unknown>[] = [];
// 見積もりの偽物。既定は短い（確認なしで始まる）。テストごとに差し替える。
const est = { ms: 30_000, fail409: false, calls: 0 };
// マスクの参照元の突き合わせの偽物。SEG は時間点 1 の画像に付いている（C-A-P と同じ形）。
const maskCalls: Record<string, unknown>[] = [];

vi.mock("../api", () => ({
  fetchSeries: vi.fn(async () => [
    { seriesInstanceUid: "1.PET", seriesNumber: 1, modality: "PT", seriesDescription: "PET" },
    { seriesInstanceUid: "1.CT", seriesNumber: 2, modality: "CT", seriesDescription: "CT" },
    { seriesInstanceUid: "1.SUVPM", seriesNumber: 3, modality: "PT", seriesDescription: "SUV map", sopClassUid: "1.2.840.10008.5.1.4.1.1.30" },
    { seriesInstanceUid: "1.SEG", seriesNumber: 5, modality: "SEG", seriesDescription: "Liver SEG" },
    { seriesInstanceUid: "1.PETIMG", seriesNumber: 4, modality: "PT", seriesDescription: "PET", sopClassUid: "1.2.840.10008.5.1.4.1.1.128" },
  ]),
  fetchSeriesLayout: vi.fn(async () => ({ nC: 1, nT: 1 })),
  estimateTextureMap: vi.fn(async () => {
    est.calls++;
    if (est.fail409) {
      const { HttpError } = await import("../http");
      throw new HttpError("busy", 409);
    }
    return { windows: 481874, slices: 43, sampleWindows: 80, estimatedMs: est.ms };
  }),
  checkTextureMask: vi.fn(async (req: Record<string, unknown>) => {
    maskCalls.push(req);
    return req.timePoint === 1
      ? { status: "MATCH", referenced: 36, matched: 36, suggestedTimePoint: -1 }
      : { status: "OTHER_TIMEPOINT", referenced: 36, matched: 0, suggestedTimePoint: 1 };
  }),
  submitTextureJob: vi.fn(async (req: Record<string, unknown>) => {
    submitted.push(req);
    return { jobId: "j1", state: "QUEUED", slicesDone: 0, slicesTotal: 0, elapsedMs: 0 };
  }),
  getTextureJob: vi.fn(async () => ({ jobId: "j1", state: "RUNNING", slicesDone: 0, slicesTotal: 0, elapsedMs: 0 })),
  cancelTextureJob: vi.fn(async () => ({ jobId: "j1", state: "CANCELLED", slicesDone: 0, slicesTotal: 0, elapsedMs: 0 })),
}));
vi.mock("../settings/settingsApi", () => ({ fetchSettings: vi.fn(async () => ({})) }));

import { TextureDialog } from "./TextureDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function choose(el: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function run() {
  const buttons = host.querySelectorAll("button");
  await act(async () => {
    buttons[buttons.length - 1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function open(modality: string, uid: string) {
  const series = { seriesInstanceUid: uid, seriesNumber: 1, modality, seriesDescription: "s" };
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(TextureDialog, {
      study: { studyInstanceUid: "1.2" } as never, series: series as never, onCreated: () => {}, onClose: () => {},
    })));
  });
  await act(async () => { await Promise.resolve(); }); // fetchSeries の解決を待つ
}

beforeEach(() => {
  submitted.length = 0;
  maskCalls.length = 0;
  est.ms = 30_000;
  est.fail409 = false;
  est.calls = 0;
  localStorage.setItem("graphy.locale", "ja");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("テクスチャのマップのダイアログ: PET の校正", () => {
  it("PET: 欄が出て、既定のまま実行すると auto を送る", async () => {
    await open("PT", "1.PET");
    const sel = q("texture-calibration") as HTMLSelectElement;
    expect(sel).not.toBeNull();
    expect(sel.value).toBe("auto");
    expect(Array.from(sel.options).map((o) => o.value)).toEqual(["auto", "bw", "sul-james", "sul-janma", "bsa", "none"]);
    expect(q("texture-calibration-none-warn")).toBeNull();
    // マップ専用の説明文（「その組は…」を使わない）
    const help = q("texture-calibration-help")?.textContent ?? "";
    expect(help).toContain("理由つきで失敗します");
    expect(help).not.toContain("その組");
    await run();
    expect(submitted).toHaveLength(1);
    expect(submitted[0].calibration).toBe("auto");
    expect(submitted[0].sourceSeriesUid).toBe("1.PET");
  });

  it("PET の Parametric Map: 欄が出ず、校正済みの説明が出て、auto を送る", async () => {
    await open("PT", "1.SUVPM");
    expect(q("texture-calibration")).toBeNull();
    expect(q("texture-calibration-calibrated")?.textContent).toContain("校正済み");
    await run();
    expect(submitted[0].calibration).toBe("auto");
  });

  it("PET の原画像（SOP クラスが PET Image Storage）: 欄が出て、説明は出ない", async () => {
    await open("PT", "1.PETIMG");
    expect(q("texture-calibration")).not.toBeNull();
    expect(q("texture-calibration-calibrated")).toBeNull();
  });

  it("PET: 校正しないを選ぶと警告が出て none を送る", async () => {
    await open("PT", "1.PET");
    await choose(q("texture-calibration") as HTMLSelectElement, "none");
    expect(q("texture-calibration-none-warn")?.textContent).toContain("校正しない");
    await run();
    expect(submitted[0].calibration).toBe("none");
  });

  it("CT: 欄が出ず、auto を送る。PET で none を選んだあとに CT へ替えても auto", async () => {
    await open("CT", "1.CT");
    expect(q("texture-calibration")).toBeNull();
    await run();
    expect(submitted[0].calibration).toBe("auto");

    submitted.length = 0;
    act(() => root.unmount());
    root = createRoot(host);
    await open("PT", "1.PET");
    await choose(q("texture-calibration") as HTMLSelectElement, "none");
    const target = host.querySelector("select") as HTMLSelectElement; // 先頭の select がターゲット
    await choose(target, "1.CT");
    expect(q("texture-calibration")).toBeNull();
    await run();
    expect(submitted[0].sourceSeriesUid).toBe("1.CT");
    expect(submitted[0].calibration).toBe("auto");
  });
});

describe("テクスチャのマップのダイアログ: 実行前の見積もり", () => {
  it("短い見積もり（既定）: 確認なしでそのまま投入する", async () => {
    await open("CT", "1.CT");
    await run();
    expect(est.calls).toBe(1);
    expect(q("texture-confirm-long")).toBeNull();
    expect(submitted).toHaveLength(1);
  });

  it("長い見積もり: 確認欄に窓数と分数が出て、投入していない。［やめる］で投入されない", async () => {
    est.ms = 90_000;
    await open("CT", "1.CT");
    await run();
    const box = q("texture-confirm-long");
    expect(box).not.toBeNull();
    expect(box!.textContent).toContain("481,874");
    expect(box!.textContent).toContain("約 2 分"); // 90 秒 → 四捨五入で 2 分
    expect(submitted).toHaveLength(0);
    await act(async () => { q("texture-confirm-cancel")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(q("texture-confirm-long")).toBeNull();
    expect(submitted).toHaveLength(0);
  });

  it("長い見積もり: ［この条件で開始］で同じ要求を投入する", async () => {
    est.ms = 90_000;
    await open("CT", "1.CT");
    await run();
    await act(async () => { q("texture-confirm-start")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].sourceSeriesUid).toBe("1.CT");
    expect(q("texture-confirm-long")).toBeNull();
  });

  it("ちょうど 60 秒は確認しない（超えたときだけ）", async () => {
    est.ms = 60_000;
    await open("CT", "1.CT");
    await run();
    expect(q("texture-confirm-long")).toBeNull();
    expect(submitted).toHaveLength(1);
  });

  it("確認欄が出たあとに条件を変えると、確認欄が消える（古い見積もりで始めない）", async () => {
    est.ms = 90_000;
    await open("CT", "1.CT");
    await run();
    expect(q("texture-confirm-long")).not.toBeNull();
    const target = host.querySelector("select") as HTMLSelectElement;
    await choose(target, "1.PET");
    expect(q("texture-confirm-long")).toBeNull();
  });

  it("409（別の計算が実行中）: 見積もりなしで投入する", async () => {
    est.fail409 = true;
    await open("CT", "1.CT");
    await run();
    expect(submitted).toHaveLength(1);
    expect(q("texture-confirm-long")).toBeNull();
  });
});

describe("テクスチャのマップのダイアログ: SEG の参照元の警告", () => {
  it("マスク未選択: 突き合わせず、警告なし", async () => {
    await open("CT", "1.CT");
    expect(maskCalls).toHaveLength(0);
    expect(q("texture-mask-check")).toBeNull();
  });

  it("別の時間点の SEG: 警告と切り替えボタンが出て、押すと T=1 になり警告が消え、T=1 で投入する", async () => {
    await open("CT", "1.CT");
    const sels = host.querySelectorAll("select");
    const maskSel = Array.from(sels).find((e) => e.options[0]?.value === "" && Array.from(e.options).some((o) => o.value === "1.SEG")) as HTMLSelectElement;
    await choose(maskSel, "1.SEG");
    await act(async () => { await Promise.resolve(); }); // 突き合わせの応答
    const box = q("texture-mask-check");
    expect(box).not.toBeNull();
    expect(box!.textContent).toContain("T=1");
    expect(maskCalls[maskCalls.length - 1]).toMatchObject({ maskSeriesUid: "1.SEG", timePoint: 0, sourceSeriesUid: "1.CT" });
    await act(async () => { q("texture-mask-check-switch")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { await Promise.resolve(); });
    expect(q("texture-mask-check")).toBeNull(); // T=1 は MATCH
    expect(maskCalls[maskCalls.length - 1]).toMatchObject({ timePoint: 1 });
    await run();
    expect(submitted[0].timePoint).toBe(1);
  });

  it("警告が出ていても実行は止まらない（T=0 のまま投入できる）", async () => {
    await open("CT", "1.CT");
    const maskSel = Array.from(host.querySelectorAll("select")).find((e) => e.options[0]?.value === "" && Array.from(e.options).some((o) => o.value === "1.SEG")) as HTMLSelectElement;
    await choose(maskSel, "1.SEG");
    await act(async () => { await Promise.resolve(); }); // 突き合わせの応答
    expect(q("texture-mask-check")).not.toBeNull();
    await run();
    expect(submitted).toHaveLength(1);
    expect(submitted[0].timePoint).toBe(0);
  });
});
