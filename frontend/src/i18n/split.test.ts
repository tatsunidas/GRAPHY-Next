/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 辞書は「キーの先頭の語」ごとのファイルに分けてある。置き場所の規則と、索引の漏れを検査する。 */
import { describe, expect, it } from "vitest";
import { ja } from "./ja";
import { en } from "./en";

type Files = Record<string, { default: Record<string, string> }>;
const files: Array<[string, Files, Record<string, string>]> = [
  ["ja", import.meta.glob("./ja/*.ts", { eager: true }) as Files, ja],
  ["en", import.meta.glob("./en/*.ts", { eager: true }) as Files, en],
];
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1, -3);

describe("i18n の分割", () => {
  it.each(files)("%s: 各ファイルのキーは、ファイル名で始まる", (_loc, mods) => {
    const wrong = Object.entries(mods).flatMap(([path, m]) =>
      Object.keys(m.default).filter((k) => k.split(".")[0] !== nameOf(path)).map((k) => `${path}: ${k}`));
    expect(wrong).toEqual([]);
  });

  it.each(files)("%s: すべてのファイルが索引に入っている", (_loc, mods, index) => {
    const all = Object.values(mods).flatMap((m) => Object.keys(m.default));
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((k) => !(k in index))).toEqual([]);
    expect(Object.keys(index).length).toBe(all.length);
  });

  it("ja と en のファイルは 1 対 1", () => {
    const names = (mods: Files) => Object.keys(mods).map(nameOf).sort();
    expect(names(files[0][1])).toEqual(names(files[1][1]));
  });
});
