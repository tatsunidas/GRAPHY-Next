import { describe, expect, it } from "vitest";

// 画面の文は素の文字列で出すので、Markdown の強調記号はそのまま見える。
const modules = import.meta.glob(["./ja/*.ts", "./en/*.ts"], { eager: true }) as Record<string, Record<string, unknown>>;

describe("i18n の文", () => {
  it("`**…**` を含まない", () => {
    const found: string[] = [];
    let checked = 0;
    for (const [file, mod] of Object.entries(modules)) {
      for (const dict of Object.values(mod)) {
        for (const [key, value] of Object.entries(dict as Record<string, unknown>)) {
          if (typeof value !== "string") continue;
          checked++;
          if (/\*\*[^*]+\*\*/.test(value)) found.push(`${file}: ${key}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(found).toEqual([]);
  });
});
