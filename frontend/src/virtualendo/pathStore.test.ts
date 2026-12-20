/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { computePanelLayout } from "../viewer/orthoMpr";
import type { ResliceVolume, Vec3 } from "../viewer/reslice";
import { cellToWorld, fitView, worldToCell } from "./mprPaneGeometry";
import { hitPoint, insertIndex, moveInPlane, nearDepthMm } from "./pathPick";
import { EMPTY_PATH, PATH_COLORS, activePath, addPath, duplicatePath, editActive, initialPaths, removePath, renamePath, setActivePath, setPathColor, setPathVisible, addPoint, clearPoints, commitMove, deleteIntent, movePointLive, redoPath, removePoint, removePoints, reversePoints, selectAllPoints, selectPoint, selectRange, setPoints, togglePoint, undoPath } from "./pathStore";

const A: Vec3 = [0, 0, 0];
const B: Vec3 = [10, 0, 0];
const C: Vec3 = [10, 10, 5];

describe("pathStore", () => {
  it("足す・挟む・消す。足した点を選択する", () => {
    let s = addPoint(addPoint(EMPTY_PATH, A), C);
    expect(s.points).toEqual([A, C]);
    expect(s.selected).toEqual([1]);
    s = addPoint(s, B, 1);
    expect(s.points).toEqual([A, B, C]);
    expect(s.selected).toEqual([1]);
    s = removePoint(s, 0);
    expect(s.points).toEqual([B, C]);
    expect(s.selected).toEqual([]);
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
    expect(s.selected).toEqual([2]);
    s = reversePoints(togglePoint(s, 1));
    expect(s.selected).toEqual([0, 1]);
    s = clearPoints(s);
    expect(s.points).toEqual([]);
    expect(undoPath(s).points).toEqual([A, B, C]);
  });

  it("複数選択: Ctrl で足す・外す、Shift で起点からの範囲、すべて選択", () => {
    const D: Vec3 = [20, 10, 5];
    const base = setPoints(EMPTY_PATH, [A, B, C, D]);
    expect(base.selected).toEqual([]);
    let s = togglePoint(togglePoint(base, 2), 0);
    expect(s.selected).toEqual([0, 2]);
    s = togglePoint(s, 2);
    expect(s.selected).toEqual([0]);
    s = selectRange(selectPoint(base, 1), 3);
    expect(s.selected).toEqual([1, 2, 3]);
    s = selectRange(s, 0);
    expect(s.selected).toEqual([0, 1]);
    expect(selectRange(base, 2).selected).toEqual([2]);
    expect(selectAllPoints(base).selected).toEqual([0, 1, 2, 3]);
    expect(selectAllPoints(EMPTY_PATH)).toBe(EMPTY_PATH);
    expect(togglePoint(base, 9)).toBe(base);
    expect(selectPoint(s, null).selected).toEqual([]);
  });

  it("選んだ点だけをまとめて消す。Undo 1 回で全部戻る", () => {
    const D: Vec3 = [20, 10, 5];
    const base = setPoints(EMPTY_PATH, [A, B, C, D]);
    const s = removePoints(base, [3, 1, 1, 99]);
    expect(s.points).toEqual([A, C]);
    expect(s.selected).toEqual([]);
    expect(s.undo).toHaveLength(base.undo.length + 1);
    expect(undoPath(s).points).toEqual([A, B, C, D]);
    expect(removePoints(base, [])).toBe(base);
    expect(removePoints(base, [-1, 4])).toBe(base);
  });

  it("削除ボタンが消すもの: 点なし・選んだ点だけ・全部選んでいれば経路ごと・選択なしは全部の点", () => {
    const base = setPoints(EMPTY_PATH, [A, B, C]);
    expect(deleteIntent(EMPTY_PATH)).toBe("none");
    expect(deleteIntent(base)).toBe("all");
    expect(deleteIntent(selectPoint(base, 1))).toBe("some");
    expect(deleteIntent(togglePoint(selectPoint(base, 1), 0))).toBe("some");
    expect(deleteIntent(selectAllPoints(base))).toBe("path");
    expect(deleteIntent(addPoint(EMPTY_PATH, A))).toBe("path");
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
  const NEAR = nearDepthMm(1);

  it("点の当たり判定: 近い点を返し、離れていれば -1。重なりは断面に近い方", () => {
    const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 0, 30]];
    const [x, y] = toCell([20, 0, 0]);
    expect(hitPoint(pts, toCell, layout, center, x + 3, y - 2, NEAR)).toBe(1);
    expect(hitPoint(pts, toCell, layout, center, x + 30, y, NEAR)).toBe(-1);
    expect(hitPoint(pts, toCell, layout, [0, 0, 29.8], x, y, NEAR)).toBe(2); // 断面が上の点にある
    expect(hitPoint(pts, toCell, layout, [0, 0, 15], x, y, NEAR)).toBe(-1); // どちらの点も今の断面に無い
  });

  it("挟む位置: 断面に近い区間の上なら、その後ろの番号。離れた深さの区間・線の外は null", () => {
    const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 20, 0]];
    const mid = toCell([10, 0, 0]);
    expect(insertIndex(pts, toCell, layout, center, mid[0], mid[1] + 3, NEAR)).toBe(1);
    const mid2 = toCell([20, 10, 0]);
    expect(insertIndex(pts, toCell, layout, center, mid2[0] - 2, mid2[1], NEAR)).toBe(2);
    expect(insertIndex(pts, toCell, layout, center, mid[0], mid[1] + 40, NEAR)).toBeNull();
    expect(insertIndex(pts, toCell, layout, [0, 0, 10], mid[0], mid[1], NEAR)).toBeNull(); // 断面が 10 mm 離れている
    expect(insertIndex([[0, 0, 0]], toCell, layout, center, mid[0], mid[1], NEAR)).toBeNull();
    const beyond = toCell([-4, 0, 0]);
    expect(insertIndex(pts, toCell, layout, center, beyond[0], beyond[1], NEAR)).toBeNull(); // 端の外は挟まない
  });

  it("断面に垂直な経路（軸位で管を下る）: 隣の断面の点は重なっていてもつかまず、同じ位置に次の点を足せる", () => {
    const pts: Vec3[] = [[5, 5, 0], [5.5, 5.2, 1]];
    const [x, y] = toCell([5.6, 5.3, 2]);
    const at2: Vec3 = [0, 0, 2];
    expect(hitPoint(pts, toCell, layout, at2, x, y, NEAR)).toBe(-1);
    expect(insertIndex(pts, toCell, layout, at2, x, y, NEAR)).toBeNull(); // 末尾に足す
    expect(hitPoint(pts, toCell, layout, [0, 0, 1], x, y, NEAR)).toBe(1); // その断面へ戻れば、つかめる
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

describe("複数の経路", () => {
  const P = (x: number): Vec3 => [x, 0, 0];
  it("最初は空の経路 1 本。足すと選択中になり、通し番号と色が順に付く", () => {
    let s = initialPaths();
    expect(s.paths.map((p) => [p.id, p.seq, p.color, p.visible, p.points.length])).toEqual([["p1", 1, PATH_COLORS[0], true, 0]]);
    s = addPath(s);
    s = addPath(s);
    expect(s.paths.map((p) => p.seq)).toEqual([1, 2, 3]);
    expect(s.paths.map((p) => p.color)).toEqual(PATH_COLORS.slice(0, 3));
    expect(s.activeId).toBe("p3");
  });
  it("点の編集は選択中の経路だけに効き、履歴も経路ごと", () => {
    let s = editActive(initialPaths(), (p) => addPoint(p, P(1)));
    s = addPath(s);
    s = editActive(s, (p) => addPoint(addPoint(p, P(5)), P(6)));
    expect(s.paths.map((p) => p.points.length)).toEqual([1, 2]);
    s = editActive(s, undoPath);
    expect(s.paths.map((p) => p.points.length)).toEqual([1, 1]);
    s = setActivePath(s, "p1");
    s = editActive(s, undoPath);
    expect(s.paths.map((p) => p.points.length)).toEqual([0, 1]);
    expect(activePath(s).id).toBe("p1");
    expect(s.paths[0].color).toBe(PATH_COLORS[0]); // 編集で名前・色・表示は変わらない
  });
  it("非表示の経路に点が増えたら表示に戻す。減る・動く編集では戻さない", () => {
    let s = editActive(initialPaths(), (p) => addPoint(addPoint(p, P(1)), P(2)));
    s = setPathVisible(s, "p1", false);
    s = editActive(s, (p) => removePoint(p, 0));
    expect(s.paths[0].visible).toBe(false);
    s = editActive(s, (p) => addPoint(p, P(9)));
    expect(s.paths[0].visible).toBe(true);
  });
  it("削除: 選択中を消すと隣が選択中。最後の 1 本を消すと空の経路 1 が残る。無い id は何もしない", () => {
    let s = addPath(addPath(initialPaths()));
    expect(removePath(s, "nope")).toBe(s);
    s = removePath(s, "p3");
    expect([s.paths.map((p) => p.id), s.activeId]).toEqual([["p1", "p2"], "p2"]);
    s = removePath(s, "p1");
    expect(s.activeId).toBe("p2");
    s = removePath(s, "p2");
    expect(s.paths.map((p) => [p.id, p.points.length])).toEqual([["p1", 0]]);
  });
  it("削除した番号は使い回さない（残っている最大の番号の次）", () => {
    let s = addPath(addPath(initialPaths()));
    s = removePath(s, "p2");
    s = addPath(s);
    expect(s.paths.map((p) => p.id)).toEqual(["p1", "p3", "p4"]);
  });
  it("複製は点を写した別の経路（元を動かしても変わらない）。名前・色・表示の変更", () => {
    let s = editActive(initialPaths(), (p) => addPoint(addPoint(p, P(1)), P(2)));
    s = duplicatePath(s, "p1");
    expect(s.activeId).toBe("p2");
    expect(s.paths[1].points).toEqual([P(1), P(2)]);
    expect(s.paths[1].undo).toEqual([]);
    s = editActive(setActivePath(s, "p1"), (p) => removePoint(p, 0));
    expect(s.paths[1].points).toEqual([P(1), P(2)]);
    s = renamePath(s, "p2", "  左主気管支 ");
    s = setPathColor(s, "p2", "#123456");
    expect([s.paths[1].name, s.paths[1].color]).toEqual(["左主気管支", "#123456"]);
    expect(setPathColor(s, "p2", "#123456")).toBe(s);
    expect(setActivePath(s, "zz")).toBe(s);
  });
});
