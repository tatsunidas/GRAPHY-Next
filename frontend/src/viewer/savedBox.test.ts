/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { PatientBox, Vec } from "./patientBox";
import { boxAroundPoints, boxFromText, boxToText, extentWithoutBorder, mergeBoxes, sanitizeSavedBox, type SavedBox } from "./savedBox";

const s = Math.sin(Math.PI / 6), c = Math.cos(Math.PI / 6);
const axes: PatientBox["axes"] = [[c, s, 0], [-s, c, 0], [0, 0, 1]];
const box: PatientBox = { center: [1.5, -2, 30], size: [24, 6, 8], axes, frameOfReferenceUid: "for-1" };
const saved = (id: string, updatedAt: string, label = id): SavedBox => ({ ...box, id, label, studyUid: "st", seriesUid: "se", updatedAt });

/** 一定値 -1024 の帯を持つ 10×8×6。中身は場所ごとに違う値。 */
function padded(band: [number, number, number, number, number, number]) {
  const dims: [number, number, number] = [10, 8, 6];
  const data = new Float32Array(480);
  for (let k = 0; k < 6; k++)
    for (let j = 0; j < 8; j++)
      for (let i = 0; i < 10; i++) {
        const out = i < band[0] || i > 9 - band[1] || j < band[2] || j > 7 - band[3] || k < band[4] || k > 5 - band[5];
        data[(k * 8 + j) * 10 + i] = out ? -1024 : i + j * 10 + k * 100;
      }
  return { data, dims };
}

describe("extentWithoutBorder", () => {
  it("帯の幅だけを落とす（面ごとに幅が違っても）", () => {
    const { data, dims } = padded([2, 1, 0, 3, 1, 0]);
    expect(extentWithoutBorder(data, dims)).toEqual([2, 8, 0, 4, 1, 5]);
  });
  it("帯が無ければ全体", () => {
    const { data, dims } = padded([0, 0, 0, 0, 0, 0]);
    expect(extentWithoutBorder(data, dims)).toEqual([0, 9, 0, 7, 0, 5]);
  });
  it("全部が同じ値でも全体（空の範囲を作らない）", () => {
    expect(extentWithoutBorder(new Float32Array(480), [10, 8, 6])).toEqual([0, 9, 0, 7, 0, 5]);
  });
});

describe("boxAroundPoints", () => {
  const along = (u: number, v: number, w: number): Vec => [0, 1, 2].map((r) => u * axes[0][r] + v * axes[1][r] + w * axes[2][r]) as Vec;
  it("箱の軸で測った最小・最大＋両側の余白", () => {
    const r = boxAroundPoints([along(1, 2, 3), along(5, -4, 9), along(3, 0, 4)], axes, 1, [1, 1, 1], "for-1")!;
    expect(r.widened).toBe(false);
    r.box.size.forEach((v, a) => expect(v).toBeCloseTo([6, 8, 8][a], 9));
    along(3, -1, 6).forEach((v, a) => expect(r.box.center[a]).toBeCloseTo(v, 9));
  });
  it("幅が 0 の軸は最小の大きさ", () => {
    const r = boxAroundPoints([along(1, 2, 3), along(5, 2, 3)], axes, 0, [0.5, 0.8, 2], null)!;
    expect(r.widened).toBe(true);
    r.box.size.forEach((v, a) => expect(v).toBeCloseTo([4, 0.8, 2][a], 9));
  });
  it("点が無ければ null", () => {
    expect(boxAroundPoints([], axes, 0, [1, 1, 1], null)).toBeNull();
  });
});

describe("箱の文字と保存", () => {
  it("コピーした文字から同じ箱に戻る", () => {
    expect(boxFromText(boxToText(box), "for-1")).toEqual({ ok: true, box });
  });
  it("座標系が違う・分からないときは断る", () => {
    expect(boxFromText(boxToText(box), "for-2")).toEqual({ ok: false, reason: "frame" });
    expect(boxFromText(boxToText(box), null)).toEqual({ ok: false, reason: "frame" });
  });
  it("形の違う文字は断る", () => {
    for (const text of ["", "abc", "{}", JSON.stringify(box), boxToText({ ...box, size: [0, 1, 1] })]) {
      expect(boxFromText(text, "for-1")).toEqual({ ok: false, reason: "format" });
    }
  });
  it("壊れた保存は読まない。混ぜるときは新しい方を採り、消した id は戻さない", () => {
    expect(sanitizeSavedBox({ ...saved("a", "1"), size: [1, 1] })).toBeNull();
    expect(sanitizeSavedBox({ ...saved("a", "1"), id: "" })).toBeNull();
    const out = mergeBoxes([saved("a", "2", "新"), saved("b", "1")], [saved("a", "1", "古"), saved("c", "1")], new Set(["b"]));
    expect(out.map((x) => [x.id, x.label])).toEqual([["a", "新"], ["c", "c"]]);
  });
});
