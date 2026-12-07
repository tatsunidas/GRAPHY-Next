import { describe, expect, it } from "vitest";
import { nearestPainted, stepPainted } from "./maskSliceNav";

describe("nearestPainted", () => {
  it("塗りが無ければ null", () => expect(nearestPainted([], 3)).toBeNull());
  it("表示中のスライスに塗りがあれば動かない（null）", () => expect(nearestPainted([2, 5, 9], 5)).toBeNull());
  it("最寄りの塗ったスライスを返す", () => {
    expect(nearestPainted([2, 9], 4)).toBe(2);
    expect(nearestPainted([2, 9], 7)).toBe(9);
    expect(nearestPainted([2, 9], 0)).toBe(2);
    expect(nearestPainted([2, 9], 20)).toBe(9);
  });
  it("同距離は小さい方", () => expect(nearestPainted([2, 8], 5)).toBe(2));
});

describe("stepPainted", () => {
  it("次・前", () => {
    expect(stepPainted([2, 5, 9], 5, 1)).toBe(9);
    expect(stepPainted([2, 5, 9], 5, -1)).toBe(2);
    expect(stepPainted([2, 5, 9], 3, 1)).toBe(5);
    expect(stepPainted([2, 5, 9], 3, -1)).toBe(2);
  });
  it("端では null（負例）", () => {
    expect(stepPainted([2, 5, 9], 9, 1)).toBeNull();
    expect(stepPainted([2, 5, 9], 2, -1)).toBeNull();
    expect(stepPainted([], 0, 1)).toBeNull();
  });
});
