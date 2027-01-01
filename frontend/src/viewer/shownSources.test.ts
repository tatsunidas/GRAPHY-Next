/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** imageId → タグの値。無いキーは「読めない」。 */
const tags = new Map<string, string>();
const loadable = new Map<string, string>();
let dsaNative: string | null = null;

vi.mock("./overlayText", () => ({
  dataSetOf: (id: string) => (tags.has(id) ? { string: () => tags.get(id) } : null),
}));
vi.mock("./dsaLoader", () => ({ dsaNativeImageId: () => dsaNative }));
vi.mock("./thickSlab", () => ({
  thickSlabSliceImageIds: (id: string) => (id.startsWith("graphy-thickslab:") ? ["a", "b", "c"] : null),
}));
vi.mock("./reformat", () => ({
  reformatSourceImageIds: (id: string) => (id.startsWith("graphy-reformat:") ? (id.endsWith("gone") ? [] : ["a", "b", "c"]) : null),
}));
vi.mock("@cornerstonejs/core", () => ({
  imageLoader: {
    loadAndCacheImage: async (id: string) => {
      if (!loadable.has(id)) throw new Error("no image");
      tags.set(id, loadable.get(id)!);
    },
  },
}));

import { burnedInOf, shownSourcesOf } from "./shownSources";

beforeEach(() => {
  tags.clear();
  loadable.clear();
  dsaNative = null;
});

describe("burnedInOf", () => {
  it("1 枚の画像はタグのとおり。読めなければ不明", async () => {
    tags.set("x", "YES").set("y", "NO").set("z", "");
    expect(await burnedInOf("x")).toBe(true);
    expect(await burnedInOf("y")).toBe(false);
    expect(await burnedInOf("z")).toBe(false);
    expect(await burnedInOf("missing")).toBe("unknown");
  });
  it("厚みスライス・断面は、使う画像の 1 枚でも YES なら true。YES が無く読めない画像があれば不明（false にしない）", async () => {
    for (const id of ["graphy-thickslab:t#0", "graphy-reformat:t#0"]) {
      tags.clear();
      tags.set("a", "NO").set("b", "NO").set("c", "YES");
      expect(await burnedInOf(id)).toBe(true);
      tags.set("c", "NO");
      expect(await burnedInOf(id)).toBe(false);
      tags.delete("b");
      expect(await burnedInOf(id)).toBe("unknown");
      loadable.set("b", "YES"); // キャッシュに無い画像は読み込んで判定する
      expect(await burnedInOf(id)).toBe(true);
      loadable.clear();
    }
    expect(await burnedInOf("graphy-reformat:gone")).toBe("unknown");
  });
  it("差分は表示中のフレームの画像で判定する。引けなければ不明", async () => {
    expect(await burnedInOf("graphy-dsa:s/0#1")).toBe("unknown");
    expect(shownSourcesOf("graphy-dsa:s/0#1")).toEqual({ kind: "file", ids: [] });
    dsaNative = "x";
    tags.set("x", "YES");
    expect(await burnedInOf("graphy-dsa:s/0#1")).toBe(true);
  });
});
