/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  cachedTarget,
  createLimiter,
  pickRepresentative,
  resetThumbCacheForTest,
  thumbState,
  type ThumbInstance, findLayoutCell } from "./seriesThumbModel";

const ins = (uid: string, n: number | null): ThumbInstance => ({ sopInstanceUid: uid, instanceNumber: n });

/** 独立な参照: 番号つきを昇順、番号なしを取得順で後ろへ並べ、n/2 番目（整数除算）。 */
function reference(list: ThumbInstance[]): string {
  const withN = list.map((x, i) => ({ x, i })).filter((o) => o.x.instanceNumber != null);
  const without = list.map((x, i) => ({ x, i })).filter((o) => o.x.instanceNumber == null);
  withN.sort((a, b) => a.x.instanceNumber! - b.x.instanceNumber! || a.i - b.i);
  const all = [...withN, ...without].map((o) => o.x.sopInstanceUid);
  return all[(all.length - (all.length % 2)) / 2];
}

describe("pickRepresentative", () => {
  it("空は null", () => expect(pickRepresentative([])).toBeNull());
  it("1 枚はそれ（多フレームは中央フレーム）", () => {
    expect(pickRepresentative([ins("a", 1)])).toEqual({ sopUid: "a" });
    expect(pickRepresentative([ins("a", 1)], 9)).toEqual({ sopUid: "a", frame: 4 });
    expect(pickRepresentative([ins("a", 1)], 10)).toEqual({ sopUid: "a", frame: 5 });
  });
  it("奇数・偶数・逆順・番号欠落を参照実装と一致", () => {
    const cases: ThumbInstance[][] = [
      [ins("a", 1), ins("b", 2), ins("c", 3)],
      [ins("a", 1), ins("b", 2), ins("c", 3), ins("d", 4)],
      [ins("d", 4), ins("c", 3), ins("b", 2), ins("a", 1)],
      [ins("a", null), ins("b", null), ins("c", null)],
      [ins("a", 5), ins("b", null), ins("c", 2), ins("d", null), ins("e", 9)],
      Array.from({ length: 30 }, (_, i) => ins(`s${i}`, 30 - i)),
    ];
    for (const c of cases) expect(pickRepresentative(c)!.sopUid).toBe(reference(c));
  });
  it("30 枚（番号 1..30 逆順）の中央は番号 16", () => {
    const list = Array.from({ length: 30 }, (_, i) => ins(`n${30 - i}`, 30 - i));
    expect(pickRepresentative(list)!.sopUid).toBe("n16");
  });
});

describe("thumbState", () => {
  it("全組合せ", () => {
    for (const renderable of [true, false])
      for (const loaded of [true, false])
        for (const focused of [true, false]) {
          const want = !renderable ? "nonImage" : loaded && focused ? "active" : loaded ? "shown" : "idle";
          expect(thumbState({ renderable, loaded, focused })).toBe(want);
        }
  });
  it("未表示のタイルが操作中でも橙にならない", () => {
    expect(thumbState({ renderable: true, loaded: false, focused: true })).toBe("idle");
  });
});

describe("createLimiter", () => {
  it("同時数は上限まで、残りは待つ。取り消しは始まる前だけ効く", async () => {
    const lim = createLimiter(3);
    const gates: Array<() => void> = [];
    const started: number[] = [];
    const jobs = Array.from({ length: 6 }, (_, i) =>
      lim.enqueue(
        () =>
          new Promise<void>((res) => {
            started.push(i);
            gates.push(res);
          }),
      ),
    );
    expect(lim.running()).toBe(3);
    expect(lim.waiting()).toBe(3);
    jobs[4].cancel();
    jobs[3].cancel(); // 3 は待っている → 取り消せる
    gates[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 5]); // 3・4 は飛ばされる
    jobs[0].cancel(); // 走り終えたものの取り消しは無害
    gates[1](); gates[2](); gates[3]();
    await new Promise((r) => setTimeout(r, 0));
    expect(lim.running()).toBe(0);
    expect(lim.peak()).toBe(3);
  });
});

describe("cachedTarget", () => {
  beforeEach(resetThumbCacheForTest);
  it("同じシリーズは 1 回しか読まない。失敗は残さない", async () => {
    let n = 0;
    const load = async () => (++n, { sopUid: "x" });
    await cachedTarget("S", load);
    await cachedTarget("S", load);
    expect(n).toBe(1);
    let m = 0;
    const bad = async () => {
      m++;
      if (m === 1) throw new Error("x");
      return { sopUid: "y" };
    };
    await expect(cachedTarget("T", bad)).rejects.toThrow();
    await expect(cachedTarget("T", bad)).resolves.toEqual({ sopUid: "y" });
  });
});

describe("findLayoutCell", () => {
  const cells = [{ sopInstanceUid: "a", frame: 0 }, { sopInstanceUid: "a", frame: 1 }, { sopInstanceUid: "b", frame: -1 }];
  it("同じ SOP・同じフレームがあればそれ。無ければ同じ SOP の最初のセル。SOP が無ければ null", () => {
    expect(findLayoutCell(cells, "a", 1)).toBe(cells[1]);
    expect(findLayoutCell(cells, "b", 41)).toBe(cells[2]);
    expect(findLayoutCell(cells, "z", 0)).toBeNull();
    expect(findLayoutCell(null, "a", 0)).toBeNull();
  });
});
