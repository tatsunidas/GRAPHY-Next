/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { computePanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { cellToWorld, fitView, worldToCell } from "./mprPaneGeometry";
import { hitPoint, insertIndex, moveInPlane } from "./pathPick";
import { EMPTY_PATH, addPoint, clearPoints, commitMove, movePointLive, redoPath, removePoint, reversePoints, selectPoint, setPoints, undoPath } from "./pathStore";

const A: Vec3 = [0, 0, 0];
const B: Vec3 = [10, 0, 0];
const C: Vec3 = [10, 10, 5];

describe("pathStore", () => {
  it("足す・挟む・消す。足した点を選択する", () => {
    let s = addPoint(addPoint(EMPTY_PATH, A), C);
    expect(s.points).toEqual([A, C]);
    expect(s.selected).toBe(1);
    s = addPoint(s, B, 1);
    expect(s.points).toEqual([A, B, C]);
    expect(s.selected).toBe(1);
    s = removePoint(s, 0);
    expect(s.points).toEqual([B, C]);
    expect(s.selected).toBeNull();
    expect(removePoint(s, 9)).toBe(s);
  });

  it("Undo / Redo は 1 操作ずつ戻り、新しい操作で Redo は消える", () => {
    let s = addPoint(addPoint(addPoint(EMPTY_PATH, A), B), C);
    s = undoPath(s);
    expect(s.points).toEqual([A, B]);
    s = undoPath(s);
    expect(s.points).toEqual([A]);
    s = redoPath(s);
    expect(s.points).toEqual([A, B]);
    s = addPoint(s, C);
    expect(s.redo).toHaveLength(0);
    expect(redoPath(s)).toBe(s);
    expect(undoPath(EMPTY_PATH)).toBe(EMPTY_PATH);
  });

  it("ドラッグは、途中は履歴に積まず、確定で 1 回だけ積む。動かなければ積まない", () => {
    const base = addPoint(addPoint(EMPTY_PATH, A), B);
    const before = base.points;
    let s = movePointLive(base, 1, [11, 0, 0]);
    s = movePointLive(s, 1, [12, 1, 0]);
    expect(s.undo).toHaveLength(base.undo.length);
    s = commitMove(s, before);
    expect(s.undo).toHaveLength(base.undo.length + 1);
    expect(undoPath(s).points).toEqual([A, B]);
    const still = commitMove(movePointLive(base, 1, B), before);
    expect(still.undo).toHaveLength(base.undo.length);
  });

  it("反転は順序を逆にし、選択は同じ点を指す。クリア・置き換えも Undo で戻る", () => {
    let s = selectPoint(setPoints(EMPTY_PATH, [A, B, C]), 0);
    s = reversePoints(s);
    expect(s.points).toEqual([C, B, A]);
    expect(s.selected).toBe(2);
    s = clearPoints(s);
    expect(s.points).toEqual([]);
    expect(undoPath(s).points).toEqual([C, B, A]);
  });

  it("点列は複製して持つ（渡した配列を後から変えても変わらない）", () => {
    const p: Vec3 = [1, 2, 3];
    const s = addPoint(EMPTY_PATH, p);
    p[0] = 99;
    expect(s.points[0]).toEqual([1, 2, 3]);
  });
});

describe("pathPick", () => {
  const vol: ResliceVolume = { data: new Float32Array(1), dimensions: [101, 101, 101], spacing: [1, 1, 1], origin: [-50, -50, -50], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const layout = computePanelLayout(vol, "axial");
  const view = fitView(layout, 505, 505); // 1 mm = 5 px
  const toCell = (w: Vec3) => worldToCell(layout, view, w);
  const center: Vec3 = [0, 0, 0];

  it("点の当たり判定: 近い点を返し、離れていれば -1。重なりは断面に近い方", () => {
    const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 0, 30]];
    const [x, y] = toCell([20, 0, 0]);
    expect(hitPoint(pts, toCell, layout, center, x + 3, y - 2)).toBe(1);
    expect(hitPoint(pts, toCell, layout, center, x + 30, y)).toBe(-1);
    expect(hitPoint(pts, toCell, layout, [0, 0, 29], x, y)).toBe(2); // 断面が上の点に近い
  });

  it("挟む位置: 断面に近い区間の上なら、その後ろの番号。離れた深さの区間・線の外は null", () => {
    const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 20, 0]];
    const mid = toCell([10, 0, 0]);
    expect(insertIndex(pts, toCell, layout, center, mid[0], mid[1] + 3)).toBe(1);
    const mid2 = toCell([20, 10, 0]);
    expect(insertIndex(pts, toCell, layout, center, mid2[0] - 2, mid2[1])).toBe(2);
    expect(insertIndex(pts, toCell, layout, center, mid[0], mid[1] + 40)).toBeNull();
    expect(insertIndex(pts, toCell, layout, [0, 0, 10], mid[0], mid[1])).toBeNull(); // 断面が 10 mm 離れている
    expect(insertIndex([[0, 0, 0]], toCell, layout, center, mid[0], mid[1])).toBeNull();
  });

  it("面内の移動は、点の深さを保つ（断面と違う高さの点も、その高さのまま動く）", () => {
    const p: Vec3 = [5, 5, 12];
    const [x, y] = toCell([-7, 9, 0]);
    const moved = moveInPlane(layout, (cx, cy) => cellToWorld(layout, view, center, cx, cy), center, p, x, y);
    expect(moved[0]).toBeCloseTo(-7, 6);
    expect(moved[1]).toBeCloseTo(9, 6);
    expect(moved[2]).toBeCloseTo(12, 6);
  });
});
