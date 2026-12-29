import { afterEach, describe, expect, it } from "vitest";
import { utilities } from "@cornerstonejs/core";
import { MAX_EDITS, clearEdits, dropEdits, getEditState, pushEdit, redoEdit, undoEdit, groupEdits } from "./editHistory";
import { installUpstreamHistory } from "./upstreamHistory";

afterEach(clearEdits);

/** 値を 1 つ書き換える編集を積む。 */
function edit(box: { v: number }, to: number, targetId = "a") {
  const from = box.v;
  box.v = to;
  pushEdit({ kind: "paint", targetId, undo: () => (box.v = from), redo: () => (box.v = to) });
}

describe("groupEdits", () => {
  it("まとめた編集は 1 回で、戻すときは逆順、やり直すときは同じ順", () => {
    clearEdits();
    const log: string[] = [];
    const entry = (n: string) => ({ kind: "shape" as const, targetId: n, undo: () => void log.push(`u${n}`), redo: () => void log.push(`r${n}`) });
    groupEdits(() => {
      pushEdit(entry("1"));
      pushEdit(entry("2"));
    });
    expect(undoEdit()).toBe(true);
    expect(undoEdit()).toBe(false);
    redoEdit();
    expect(log).toEqual(["u2", "u1", "r1", "r2"]);
  });
});

describe("editHistory", () => {
  it("3 回戻すと開始時に、3 回やり直すと元の結果になる", () => {
    const box = { v: 0 };
    edit(box, 1);
    edit(box, 2);
    edit(box, 3);
    for (let i = 0; i < 3; i++) expect(undoEdit()).toBe(true);
    expect(box.v).toBe(0);
    expect(undoEdit()).toBe(false);
    for (let i = 0; i < 3; i++) expect(redoEdit()).toBe(true);
    expect(box.v).toBe(3);
  });

  it("戻した後に新しく編集すると、やり直せない", () => {
    const box = { v: 0 };
    edit(box, 1);
    undoEdit();
    edit(box, 5);
    expect(getEditState().redo).toBeNull();
    expect(redoEdit()).toBe(false);
    expect(box.v).toBe(5);
  });

  it("上限を超えた古い編集は捨てる", () => {
    const box = { v: 0 };
    for (let i = 1; i <= MAX_EDITS + 5; i++) edit(box, i);
    let n = 0;
    while (undoEdit()) n++;
    expect([n, box.v]).toEqual([MAX_EDITS, 5]);
  });

  it("戻せなくなった項目は捨てて、その前へ戻れる", () => {
    const box = { v: 0 };
    edit(box, 1);
    pushEdit({ kind: "shape", targetId: "gone", undo: () => { throw new Error("no target"); }, redo: () => {} });
    expect(undoEdit()).toBe(false);
    expect(redoEdit()).toBe(false);
    expect(undoEdit()).toBe(true);
    expect(box.v).toBe(0);
  });

  it("閉じた対象の履歴だけを捨てる", () => {
    const box = { v: 0 };
    edit(box, 1, "keep");
    edit(box, 2, "closed");
    dropEdits((e) => e.targetId === "closed");
    expect(getEditState().undo?.targetId).toBe("keep");
  });
});

describe("実行の中で履歴が作り直されても", () => {
  afterEach(() => clearEdits());
  it("戻した項目はやり直せる（作成を戻すと、その塗りの古い履歴を捨てる）", () => {
    let made = true;
    pushEdit({ kind: "paint", targetId: "m", undo: () => { made = false; dropEdits((e) => e.targetId === "other"); }, redo: () => { made = true; } });
    expect(undoEdit()).toBe(true);
    expect(redoEdit()).toBe(true);
    expect(made).toBe(true);
  });
});

describe("installUpstreamHistory（実物の HistoryMemo）", () => {
  const { HistoryMemo } = utilities.HistoryMemo;

  it("形の ROI と塗りの記録だけを載せ、拡大・移動は載せない", () => {
    const store = new HistoryMemo();
    installUpstreamHistory(store as never);
    installUpstreamHistory(store as never); // 2 回入れても 1 件ずつ
    const calls: boolean[] = [];
    store.push({ restoreMemo: () => {} } as never);
    store.push({ operationType: "labelmap", segmentationId: "seg1", restoreMemo: (u: boolean) => calls.push(u) } as never);
    expect(getEditState().undo).toEqual({ kind: "paint", targetId: "seg1" });
    undoEdit();
    redoEdit();
    expect(calls).toEqual([true, false]);
    undoEdit();
    expect(undoEdit()).toBe(false);
  });
});
