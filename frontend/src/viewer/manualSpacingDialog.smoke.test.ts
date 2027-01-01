// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { promptPixelSpacing } from "./manualSpacingDialog";

const q = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const flush = () => new Promise((r) => setTimeout(r, 0));
const type = (id: string, v: string) => {
  const e = q<HTMLInputElement>(id)!;
  e.value = v;
  e.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("画素の間隔の入力ダイアログ", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("欄は空で始まり、両方が正の数になるまで「開く」は押せない。入れた値がそのまま返る", async () => {
    const p = promptPixelSpacing({ sliceSpacing: 3 });
    await flush();
    const open = q<HTMLButtonElement>("spacing-open")!;
    expect(q<HTMLInputElement>("spacing-col")!.value).toBe("");
    expect(q<HTMLInputElement>("spacing-row")!.value).toBe("");
    expect(q("spacing-slice")!.textContent).toBe("3.00");
    expect(open.disabled).toBe(true);
    type("spacing-col", "0.5");
    expect(open.disabled).toBe(true);
    for (const bad of ["0", "-2", "NaN", "Infinity"]) {
      type("spacing-row", bad);
      expect(open.disabled, bad).toBe(true);
    }
    type("spacing-row", "2.0");
    expect(open.disabled).toBe(false);
    open.click();
    await expect(p).resolves.toEqual({ col: 0.5, row: 2 });
    expect(q("spacing-dialog")).toBeNull();
  });

  it("直すときは今の値が入り、やめると null", async () => {
    const p = promptPixelSpacing({ sliceSpacing: null, initial: { row: 2, col: 0.5 } });
    await flush();
    expect(q<HTMLInputElement>("spacing-col")!.value).toBe("0.50");
    expect(q<HTMLInputElement>("spacing-row")!.value).toBe("2.00");
    q<HTMLButtonElement>("spacing-cancel")!.click();
    await expect(p).resolves.toBeNull();
  });

  it("同時に呼ばれたら 1 つずつ出す", async () => {
    const a = promptPixelSpacing({ sliceSpacing: 1 });
    const b = promptPixelSpacing({ sliceSpacing: 2 });
    await flush();
    expect(document.querySelectorAll('[data-testid="spacing-dialog"]')).toHaveLength(1);
    q<HTMLButtonElement>("spacing-cancel")!.click();
    await a;
    await flush();
    expect(q("spacing-slice")!.textContent).toBe("2.00");
    q<HTMLButtonElement>("spacing-cancel")!.click();
    await b;
  });
});
