/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { PluginExportGrid } from "../plugins/pluginTypes";
import { checkReport, reportCsv, shapesToAnnotations, toPixel } from "./inferenceResults";
import { pillText } from "./statusText";

const grid: PluginExportGrid = {
  dims: [4, 3, 3],
  spacing: [0.5, 0.8, 2.5],
  ipp: [-10, -20, 5],
  iop: [1, 0, 0, 0, 1, 0],
  sliceStep: [0, 0, 2.5],
};
const sops = ["a", "b", "c"];

describe("点・箱を元の画像の図形にする", () => {
  it("患者座標を、そのスライスの画素座標（左上が 0,0）にする", () => {
    const q = toPixel(grid, [-9, -19.2, 10])!;
    expect(q.k).toBe(2);
    expect(q.at[0]).toBeCloseTo(2.5, 9);
    expect(q.at[1]).toBeCloseTo(1.5, 9);
    const r = shapesToAnnotations(grid, sops, {
      points: [{ lps: [-10, -20, 7.5], label: "p" }],
      boxes: [{ fromLps: [-10, -20, 5], toLps: [-9, -19.2, 5] }],
    });
    const round = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "number" ? Math.round(x * 1e6) / 1e6 : x)));
    expect(round(r)).toEqual({
      ok: true,
      value: [
        { sopInstanceUid: "b", type: "point", at: [0.5, 0.5] },
        { sopInstanceUid: "b", type: "text", at: [0.5, 0.5], text: "p" },
        { sopInstanceUid: "a", type: "box", from: [0.5, 0.5], to: [2.5, 1.5] },
      ],
    });
  });

  it("画像の外・逆向きの箱・別スライスの箱・元画像が不明なものは、まるごと断る", () => {
    const err = (shapes: Parameters<typeof shapesToAnnotations>[2], s = sops) => {
      const r = shapesToAnnotations(grid, s as string[], shapes);
      return r.ok ? "ok" : r.error;
    };
    expect(err({ points: [{ lps: [-10, -20, 7.5] }, { lps: [50, -20, 5] }] })).toBe("point-outside");
    expect(err({ points: [{ lps: [-10, -20, 50] }] })).toBe("point-outside");
    expect(err({ boxes: [{ fromLps: [-9, -19.2, 5], toLps: [-10, -20, 5] }] })).toBe("bad-box");
    expect(err({ boxes: [{ fromLps: [-10, -20, 5], toLps: [-9, -19.2, 10] }] })).toBe("box-not-planar");
    expect(err({ points: [{ lps: [-10, -20, 5] }] }, [null, "b", "c"] as unknown as string[])).toBe("no-source-image");
    expect(err({ points: [{ lps: [NaN, 0, 0] }] })).toBe("bad-result");
    expect(err({})).toBe("empty-result");
  });
});

describe("数値・分類・文章", () => {
  it("宣言どおりなら通し、CSV は式として読まれない形にする", () => {
    const r = checkReport({
      values: [{ name: "volume", value: -1.5, unit: "mL", min: -10, max: 10 }],
      allowedClasses: ["normal"],
      classes: [{ name: "normal" }],
      texts: ['=HYPERLINK("x")'],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.classes[0].probability).toBeNull();
    const csv = reportCsv(r.value, "m 1");
    expect(csv).toContain("value,volume,-1.5,mL,m 1");
    expect(csv).toContain("class,normal,,,m 1");
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it("範囲外・有限でない値・未宣言の分類・長すぎる文章は断る", () => {
    const err = (r: Parameters<typeof checkReport>[0]) => {
      const c = checkReport(r);
      return c.ok ? "ok" : c.error;
    };
    expect(err({ values: [{ name: "v", value: 11, unit: "mm", max: 10 }] })).toBe("value-out-of-range");
    expect(err({ values: [{ name: "v", value: NaN, unit: "mm" }] })).toBe("value-out-of-range");
    expect(err({ allowedClasses: ["a"], classes: [{ name: "b" }] })).toBe("label-out-of-range");
    expect(err({ allowedClasses: ["a"], classes: [{ name: "a", probability: 1.2 }] })).toBe("value-out-of-range");
    expect(err({ texts: ["x".repeat(8001)] })).toBe("bad-result");
    expect(err({})).toBe("empty-result");
  });
});

describe("状態バーの札", () => {
  const t = (k: string) => k;
  const base = { id: "a", label: "院内", kind: "monailabel", checkedAt: "" };
  it("GPU が取れなければ情報なし。取れれば値を出す", () => {
    expect(pillText(t, { ...base, state: "idle", gpu: null })).toBe("院内: inference.status.gpuNoInfo・inference.status.idle");
    expect(
      pillText(t, {
        ...base,
        state: "running",
        gpu: { name: "NVIDIA RTX A4000", memoryUsedMiB: 3174, memoryTotalMiB: 16376, utilizationPercent: 2, count: 1 },
      }),
    ).toBe("院内: RTX A4000・3.1 / 16 GB・inference.status.running");
    expect(pillText(t, { ...base, state: "unreachable", gpu: null })).toBe("院内: inference.status.unreachable");
  });
});
