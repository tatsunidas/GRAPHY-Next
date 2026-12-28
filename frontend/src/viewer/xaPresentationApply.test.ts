/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";

import type { XaPresentationState } from "../api";
import { appliedItems, planPresentation, viewportRotation } from "./xaPresentationApply";

function state(over: Partial<XaPresentationState> = {}): XaPresentationState {
  return {
    sopInstanceUid: "1.2.3.99",
    sopClassUid: "1.2.840.10008.5.1.4.1.1.11.5",
    label: "QCA",
    description: "",
    creator: "",
    referencedImages: [{ seriesInstanceUid: "1.2.3.9", sopInstanceUid: "1.2.3.10", frameNumbers: [1, 2, 3] }],
    voi: { windowCenter: 1200, windowWidth: 900, function: null, lut: null },
    invert: false,
    rotation: 0,
    flipHorizontal: false,
    mask: null,
    calibration: null,
    polylines: [],
    texts: [],
    warnings: [],
    ...over,
  };
}

describe("planPresentation — 参照先", () => {
  it("参照していない画像には当てない", () => {
    const plan = planPresentation(state(), "1.2.3.OTHER", 10);
    expect(plan.matchesImage).toBe(false);
    expect(plan.voi).toBeNull();
    expect(plan.dsa).toBeNull();
  });

  it("フレーム番号は 1 origin から 0 origin へ一度だけ直す", () => {
    const plan = planPresentation(state(), "1.2.3.10", 10);
    expect(plan.frameIndices).toEqual([0, 1, 2]);
  });

  it("フレーム数を超える参照は落とす（存在しないフレームを選ばない）", () => {
    const plan = planPresentation(state({ referencedImages: [
      { seriesInstanceUid: "1.2.3.9", sopInstanceUid: "1.2.3.10", frameNumbers: [1, 99] },
    ] }), "1.2.3.10", 10);
    expect(plan.frameIndices).toEqual([0]);
  });
});

describe("planPresentation — DSA", () => {
  const mask = {
    maskFrameNumbers: [1, 2],
    subPixelShiftRow: 1.5,
    subPixelShiftCol: -2.5,
    operation: "AVG_SUB",
    applicableFrom: 1,
    applicableTo: 3,
  };

  it("★行と列を入れ替えて dx（横）/ dy（縦）にする", () => {
    // 🚨 ここを取り違えると体動補正が 90° 回る。DICOM は [row, column]。
    const plan = planPresentation(state({ mask }), "1.2.3.10", 10);
    expect(plan.dsa).toEqual({ maskFrameIndices: [0, 1], dx: -2.5, dy: 1.5 });
  });

  it("★範囲外のマスク指定を 0 番フレームに丸めない", () => {
    const plan = planPresentation(
      state({ mask: { ...mask, maskFrameNumbers: [98, 99] } }),
      "1.2.3.10",
      10,
    );
    expect(plan.dsa).toBeNull();
    expect(plan.unapplied).toContain("maskNotApplicable");
  });
});

describe("planPresentation — 校正", () => {
  it("等方なら当てる", () => {
    const plan = planPresentation(state({ calibration: { mmPerPxRow: 0.225, mmPerPxCol: 0.225 } }), "1.2.3.10", 10);
    expect(plan.mmPerPx).toBeCloseTo(0.225, 9);
    expect(appliedItems(plan)).toContain("calibration");
  });

  it("★行と列で違う値なら当てない（1 値しか持てないので、片方を採ると嘘になる）", () => {
    const plan = planPresentation(state({ calibration: { mmPerPxRow: 0.2, mmPerPxCol: 0.3 } }), "1.2.3.10", 10);
    expect(plan.mmPerPx).toBeNull();
  });
});

describe("planPresentation — 当てられなかったものを言う", () => {
  it("backend の警告をそのまま持ち上げる（値付きは種別だけにする）", () => {
    const plan = planPresentation(
      state({ warnings: ["voiLutData", "graphicUnits:DISPLAY,UNKNOWN", "displayShutter"] }),
      "1.2.3.10",
      10,
    );
    expect(plan.unapplied).toEqual(expect.arrayContaining(["voiLutData", "graphicUnits", "displayShutter"]));
  });

  it("★図形は読めても当て先が無いので「当てられなかった」に入れる", () => {
    const plan = planPresentation(
      state({ polylines: [{ layer: "QCA", graphicType: "POLYLINE", points: [1, 2, 3, 4], filled: false }] }),
      "1.2.3.10",
      10,
    );
    expect(plan.unapplied).toContain("graphics");
  });

  it("何も問題が無ければ空（毎回警告を出して麻痺させない）", () => {
    const plan = planPresentation(state(), "1.2.3.10", 10);
    expect(plan.unapplied).toEqual([]);
    expect(appliedItems(plan)).toEqual(["voi"]);
  });
});

/** 16 bit の語（little endian）を base64 にする。 */
const words = (...v: number[]) => btoa(String.fromCharCode(...v.flatMap((n) => [n & 0xff, (n >> 8) & 0xff])));
const table = (over: { descriptor?: number[]; signed?: boolean | null; data?: string } = {}) => ({
  descriptor: [3, 0, 12],
  signed: false,
  data: words(0, 100, 4095),
  ...over,
});
const lutOnly = (lut = table()) => state({ voi: { windowCenter: null, windowWidth: null, function: null, lut } });
const sigmoid = state({ voi: { windowCenter: 128, windowWidth: 64, function: "SIGMOID", lut: null } });
const mask = { maskFrameNumbers: [1], subPixelShiftRow: 0, subPixelShiftCol: 0, operation: "AVG_SUB", applicableFrom: null, applicableTo: null };

describe("planPresentation — VOI", () => {
  const plan = (s: XaPresentationState, tile?: Parameters<typeof planPresentation>[3]) => planPresentation(s, "1.2.3.10", 10, tile);

  it("窓と関数を渡す。書かれていない関数は線形", () => {
    expect(plan(sigmoid).voi).toEqual({ window: { center: 128, width: 64 }, fn: "SIGMOID", lut: null });
    expect(plan(state()).voi?.fn).toBe("LINEAR");
    expect(plan(sigmoid).unapplied).toEqual([]);
  });

  it("表だけの指定は表を読んで渡し、警告しない", () => {
    const p = plan(lutOnly());
    expect(p.voi?.window).toBeNull();
    expect(p.voi?.lut?.firstValueMapped).toBe(0);
    expect(Array.from(p.voi?.lut?.values ?? [])).toEqual([0, 100, 4095]);
    expect(p.unapplied).toEqual([]);
    expect(appliedItems(p)).toEqual(["voi"]);
  });

  it("先頭値の符号は VR に従い、VR が無ければ画像の値域で決める", () => {
    const first = (signed: boolean | null, signedInput: boolean) =>
      plan(lutOnly(table({ descriptor: [3, -1024, 12], signed })), { signedInput, toneLock: null }).voi?.lut?.firstValueMapped;
    expect(first(true, false)).toBe(-1024);
    expect(first(false, true)).toBe(64512);
    expect(first(null, true)).toBe(-1024);
    expect(first(null, false)).toBe(64512);
  });

  it("読めない表は当てられなかったものに入れる", () => {
    const p = plan(lutOnly(table({ data: words(1) })));
    expect(p.voi).toBeNull();
    expect(p.unapplied).toEqual(["voiLutData"]);
    expect(appliedItems(p)).toEqual([]);
  });

  it("DSA の表示中は SIGMOID・表の階調を当てないと言う。線形の窓は当たる", () => {
    const dsa = { signedInput: false, toneLock: "dsa" } as const;
    expect(plan(sigmoid, dsa).unapplied).toEqual(["toneDsa"]);
    expect(appliedItems(plan(sigmoid, dsa))).toEqual(["voi"]);
    expect(plan(lutOnly(), dsa).unapplied).toEqual(["toneDsa"]);
    expect(appliedItems(plan(lutOnly(), dsa))).toEqual([]);
    expect(plan(state(), dsa).unapplied).toEqual([]);
  });

  it("この指定で DSA になる場合も、階調は当てないと言う", () => {
    const p = plan({ ...sigmoid, mask });
    expect(p.unapplied).toEqual(["toneDsa"]);
    expect(p.voi?.window).toEqual({ center: 128, width: 64 });
  });

  it("色の表示で固定されているタイルは理由を分ける", () => {
    expect(plan(sigmoid, { signedInput: false, toneLock: "color" }).unapplied).toEqual(["toneColor"]);
  });
});

describe("viewportRotation — 回してから反転（GSPS）と、反転してから回す（描画部品）", () => {
  type P = [number, number];
  const cw = ([x, y]: P, deg: number): P => (deg === 0 ? [x, y] : cw([-y, x], deg - 90));
  const mirror = ([x, y]: P): P => [-x, y];

  it("どの向きでも画素の行き先が同じになる", () => {
    for (const rotation of [0, 90, 180, 270]) {
      for (const flip of [false, true]) {
        const p: P = [3, 7];
        const gsps = flip ? mirror(cw(p, rotation)) : cw(p, rotation);
        const viewport = cw(flip ? mirror(p) : p, viewportRotation(rotation, flip));
        expect(viewport.map((v) => v + 0)).toEqual(gsps.map((v) => v + 0));
      }
    }
  });
  it("反転と 90 度では角度が逆になる（そのままでは合わない）", () => {
    expect(viewportRotation(90, true)).toBe(270);
    expect(viewportRotation(90, false)).toBe(90);
  });
});
