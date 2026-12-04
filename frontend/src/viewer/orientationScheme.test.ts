import { describe, expect, it } from "vitest";
import { computeOrientationMarkers } from "./orientation";
import { cubeFaceLabels, parseSchemeSetting, relabel, resolveScheme } from "./orientationScheme";

describe("relabel", () => {
  it("四足: 6 文字を 1 文字ずつ置き換える（左右は RT/LE）", () => {
    expect(relabel("R", "quadruped")).toBe("RT");
    expect(relabel("L", "quadruped")).toBe("LE");
    expect(relabel("A", "quadruped")).toBe("V");
    expect(relabel("P", "quadruped")).toBe("D");
    expect(relabel("H", "quadruped")).toBe("CR");
    expect(relabel("F", "quadruped")).toBe("CD");
  });
  it("四足: 複合も 1 文字ずつ（区切りなし）", () => {
    expect(relabel("PL", "quadruped")).toBe("DLE");
    expect(relabel("LPH", "quadruped")).toBe("LEDCR");
    expect(relabel("FR", "quadruped")).toBe("CDRT");
  });
  it("四足: 空・表に無い文字はそのまま通す", () => {
    expect(relabel("", "quadruped")).toBe("");
    expect(relabel("X", "quadruped")).toBe("X");
  });
  it("四足: 人の語の単独 R・L（四足では吻側・外側の意味）が左右として残らない", () => {
    for (const ch of ["R", "L"]) expect(relabel(ch, "quadruped")).not.toBe(ch);
  });
  it("人（負例）: 恒等", () => {
    for (const s of ["", "R", "L", "A", "P", "H", "F", "PL", "LPH"]) expect(relabel(s, "biped")).toBe(s);
  });
});

describe("resolveScheme", () => {
  it("auto はタグが QUADRUPED（前後の空白・大小は無視）のときだけ四足", () => {
    expect(resolveScheme("auto", "QUADRUPED")).toBe("quadruped");
    expect(resolveScheme("auto", " quadruped ")).toBe("quadruped");
    expect(resolveScheme("auto", "BIPED")).toBe("biped");
    expect(resolveScheme("auto", null)).toBe("biped");
    expect(resolveScheme("auto", "UNKNOWN")).toBe("biped");
  });
  it("強制はタグより優先", () => {
    expect(resolveScheme("biped", "QUADRUPED")).toBe("biped");
    expect(resolveScheme("quadruped", null)).toBe("quadruped");
  });
  it("設定値の解釈: 未知は auto", () => {
    expect(parseSchemeSetting("quadruped")).toBe("quadruped");
    expect(parseSchemeSetting("biped")).toBe("biped");
    expect(parseSchemeSetting("x")).toBe("auto");
    expect(parseSchemeSetting(undefined)).toBe("auto");
  });
});

describe("cubeFaceLabels", () => {
  it("人は従来の L/R/P/A/S/I、四足は LE/RT/D/V/CR/CD", () => {
    expect(cubeFaceLabels("biped")).toEqual({ xp: "L", xm: "R", yp: "P", ym: "A", zp: "S", zm: "I" });
    expect(cubeFaceLabels("quadruped")).toEqual({ xp: "LE", xm: "RT", yp: "D", ym: "V", zp: "CR", zm: "CD" });
  });
});

describe("computeOrientationMarkers", () => {
  // 軸位（行＝+x＝L、列＝+y＝P）。canvas の右が world の +x、下が +y。
  const vp = {
    canvasToWorld: ([x, y]: [number, number]) => [x, y, 0] as [number, number, number],
  } as never;
  const el = { clientWidth: 100, clientHeight: 100 } as HTMLElement;
  it("既定（人）は従来の文字", () => {
    expect(computeOrientationMarkers(vp, el)).toEqual({ top: "A", bottom: "P", left: "R", right: "L" });
  });
  it("四足は文字だけ置き換わる（右＝+x＝LE、下＝+y＝D）", () => {
    expect(computeOrientationMarkers(vp, el, "quadruped")).toEqual({ top: "V", bottom: "D", left: "RT", right: "LE" });
  });
});
