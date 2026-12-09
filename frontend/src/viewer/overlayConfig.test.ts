// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// wadouri のデータセットを偽物で返す（imageId → { タグ: 値 }）。
const datasets: Record<string, Record<string, string>> = {};
vi.mock("@cornerstonejs/dicom-image-loader", () => ({
  default: {
    wadouri: {
      parseImageId: (id: string) => ({ url: id }),
      dataSetCacheManager: {
        get: (url: string) => (datasets[url] ? { string: (k: string) => datasets[url][k] } : undefined),
      },
    },
  },
}));

import {
  DEFAULT_OVERLAY_CONFIG,
  defaultOverlayConfigSet,
  loadOverlayConfigSet,
  pickOverlayConfig,
  resetOverlayConfigSet,
  saveOverlayConfigSet,
  type OverlayConfig,
  type OverlayConfigSet,
  OVERLAY_FONT_SIZE,
  normalizeOverlayFontSize,
  overlayFontSizeOf,
} from "./overlayConfig";
import { resolveOverlay } from "./overlayText";

const cfg = (tl: OverlayConfig["topLeft"]): OverlayConfig => ({ topLeft: tl, topRight: [], bottomLeft: [], bottomRight: [] });
const setWith = (over: Partial<OverlayConfigSet>): OverlayConfigSet => ({ ...defaultOverlayConfigSet(), ...over });
const CT = cfg([{ tag: "00180060", keyword: "KVP", vr: "DS", label: "kV" }]);

beforeEach(() => {
  localStorage.clear();
  for (const k of Object.keys(datasets)) delete datasets[k];
});

describe("pickOverlayConfig", () => {
  const s = setWith({ byModality: { CT }, enabled: { CT: true } });
  it("専用が有効なモダリティは専用", () => expect(pickOverlayConfig(s, "CT")).toBe(CT));
  it("専用が無いモダリティ（MR）は共通（負例）", () => expect(pickOverlayConfig(s, "MR")).toBe(s.default));
  it("空白・小文字を吸収する", () => expect(pickOverlayConfig(s, " ct ")).toBe(CT));
  it("Modality が読めなければ共通", () => {
    expect(pickOverlayConfig(s, null)).toBe(s.default);
    expect(pickOverlayConfig(s, "")).toBe(s.default);
  });
  it("オフにすると共通。内容は残る", () => {
    const off = setWith({ byModality: { CT }, enabled: { CT: false } });
    expect(pickOverlayConfig(off, "CT")).toBe(off.default);
    expect(off.byModality.CT).toBe(CT);
  });
});

describe("保存と読み込み", () => {
  it("何も無ければ既定", () => expect(loadOverlayConfigSet().default).toEqual(DEFAULT_OVERLAY_CONFIG));
  it("旧の保存だけなら共通として取り込み、旧の鍵は書き換えない", () => {
    const legacy = JSON.stringify(cfg([{ tag: "00080020", keyword: "StudyDate", vr: "DA" }]));
    localStorage.setItem("graphy.overlayConfig", legacy);
    const s = loadOverlayConfigSet();
    expect(s.default.topLeft[0].tag).toBe("00080020");
    expect(s.byModality).toEqual({});
    expect(localStorage.getItem("graphy.overlayConfig")).toBe(legacy);
    expect(localStorage.getItem("graphy.overlayConfig.v2")).toBeNull();
  });
  it("v2 があれば旧より優先し、往復で見出し・専用・有効が保たれる", () => {
    localStorage.setItem("graphy.overlayConfig", JSON.stringify(cfg([{ tag: "00080020" }])));
    saveOverlayConfigSet(setWith({ byModality: { CT }, enabled: { CT: true } }));
    const s = loadOverlayConfigSet();
    expect(s.default.topLeft[0].tag).toBe("00100010");
    expect(s.byModality.CT.topLeft[0].label).toBe("kV");
    expect(s.enabled.CT).toBe(true);
  });
  it("壊れた JSON は既定", () => {
    localStorage.setItem("graphy.overlayConfig.v2", "{oops");
    expect(loadOverlayConfigSet().default).toEqual(DEFAULT_OVERLAY_CONFIG);
  });
  it("リセットで新旧の両方が消える", () => {
    localStorage.setItem("graphy.overlayConfig", "{}");
    saveOverlayConfigSet(setWith({ byModality: { CT }, enabled: { CT: true } }));
    resetOverlayConfigSet();
    expect(localStorage.getItem("graphy.overlayConfig")).toBeNull();
    expect(localStorage.getItem("graphy.overlayConfig.v2")).toBeNull();
  });
});

describe("resolveOverlay（見出しとモダリティ別）", () => {
  const set = setWith({
    default: cfg([{ tag: "00100010", vr: "PN" }]),
    byModality: {
      CT: cfg([
        { tag: "00180060", vr: "DS", label: "kV" },
        { tag: "00181151", vr: "IS", label: "mA" },
        { tag: "00180080", vr: "DS", label: "TR" }, // この画像に無い値は見出しごと出さない
        { tag: "00080020", vr: "DA" },
      ]),
    },
    enabled: { CT: true },
  });
  it("CT は専用。見出し付き『kV: 120』、値の無い項目は出ない", () => {
    datasets.ct = { x00080060: "CT", x00180060: "120", x00181151: "250", x00100010: "A^B" };
    expect(resolveOverlay(set, "ct").topLeft).toEqual(["kV: 120", "mA: 250"]);
  });
  it("MR は共通（患者名・見出しなし）＝負例", () => {
    datasets.mr = { x00080060: "MR", x00180060: "120", x00100010: "A^B" };
    expect(resolveOverlay(set, "mr").topLeft).toEqual(["A B"]);
  });
  it("見出しは 12 文字で切る", () => {
    datasets.ct2 = { x00080060: "CT", x00180060: "120" };
    const s = setWith({ byModality: { CT: cfg([{ tag: "00180060", label: "0123456789ABCDEF" }]) }, enabled: { CT: true } });
    expect(resolveOverlay(s, "ct2").topLeft).toEqual(["0123456789AB: 120"]);
  });
  it("dataset が無ければ空（今のまま）", () => {
    expect(resolveOverlay(set, "nothing").topLeft).toEqual([]);
  });
});

describe("4 隅の文字サイズ", () => {
  it("既定は従来の 12px（設定しなければ見た目は変わらない）", () => {
    expect(OVERLAY_FONT_SIZE.default).toBe(12);
    expect(overlayFontSizeOf(defaultOverlayConfigSet())).toBe(12);
  });

  it("範囲内の整数だけ受け付け、範囲外・非数・空は未設定（負例）", () => {
    expect(normalizeOverlayFontSize(20)).toBe(20);
    expect(normalizeOverlayFontSize("24")).toBe(24);
    for (const bad of [7, 33, 0, -1, NaN, "abc", "", "  ", null, undefined]) {
      expect(normalizeOverlayFontSize(bad), String(bad)).toBeUndefined();
    }
  });

  it("保存して読み戻す（書き出してから読む）。壊れた値は既定", () => {
    localStorage.clear();
    saveOverlayConfigSet({ ...defaultOverlayConfigSet(), fontSize: 18 });
    expect(overlayFontSizeOf(loadOverlayConfigSet())).toBe(18);
    localStorage.setItem("graphy.overlayConfig.v2", JSON.stringify({ version: 2, default: {}, fontSize: 999 }));
    expect(overlayFontSizeOf(loadOverlayConfigSet())).toBe(12);
  });
});
