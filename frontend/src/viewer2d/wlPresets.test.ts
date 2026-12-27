import { describe, expect, it } from "vitest";

import {
  DEFAULT_PRESETS,
  WL_FKEYS,
  dedupeFKeys,
  fkeyHolder,
  isSetPreset,
  normalizeModality,
  parseFKey,
  parseStoredPresets,
  presetLabel,
  presetListLabel,
  presetWindow,
  releaseFKey,
  resolveFKey,
  wlPresetsForModality,
  type WlPreset,
} from "./wlPresets";

const p = (key: string, modality: string, fkey: WlPreset["fkey"], center?: number, width?: number): WlPreset => ({
  key, modality, fkey, ...(center === undefined ? {} : { center, width }),
});
const t = (k: string, v?: Record<string, string | number>) => (v ? `${k}:${v.name}` : k);

describe("既定のプリセット", () => {
  it("6 個に F2〜F7、F8 は値の無い腫瘍の枠。すべて CT", () => {
    expect(DEFAULT_PRESETS.map((x) => x.fkey)).toEqual([...WL_FKEYS]);
    expect(new Set(DEFAULT_PRESETS.map((x) => x.modality))).toEqual(new Set(["CT"]));
    const tumor = DEFAULT_PRESETS[6];
    expect(tumor.key).toBe("tumor");
    expect(isSetPreset(tumor)).toBe(false);
    expect(DEFAULT_PRESETS.slice(0, 6).every(isSetPreset)).toBe(true);
  });
});

describe("モダリティの絞り込み", () => {
  const list = [p("a", "CT", ""), p("b", "MR", ""), p("c", "", "")];
  it("そのモダリティと「すべて」だけ。並びは変えない", () => {
    expect(wlPresetsForModality(list, "mr").map((x) => x.key)).toEqual(["b", "c"]);
    expect(wlPresetsForModality(list, "CT").map((x) => x.key)).toEqual(["a", "c"]);
  });
  it("分からないモダリティ（空）は「すべて」だけ、対象なし（undefined）は全部", () => {
    expect(wlPresetsForModality(list, "").map((x) => x.key)).toEqual(["c"]);
    expect(wlPresetsForModality(list, undefined)).toHaveLength(3);
  });
});

describe("キーの解決", () => {
  const list = [p("all", "", "F2", 1, 2), p("ct", "CT", "F2", 3, 4), p("mr", "MR", "F3", 5, 6), p("empty", "CT", "F8"), p("allUnset", "", "F4")];
  it("モダリティ指定が「すべて」より先（並びが後でも）", () => {
    expect(resolveFKey(list, "F2", "CT")).toMatchObject({ kind: "apply", preset: { key: "ct" } });
    expect(resolveFKey(list, "F2", "MR")).toMatchObject({ kind: "apply", preset: { key: "all" } });
    expect(resolveFKey(list, "F2", "")).toMatchObject({ kind: "apply", preset: { key: "all" } });
  });
  it("割り当てが無い／未設定", () => {
    expect(resolveFKey(list, "F3", "CT")).toEqual({ kind: "none" });
    expect(resolveFKey(list, "F8", "CT")).toMatchObject({ kind: "unset", preset: { key: "empty" } });
    expect(resolveFKey(list, "F4", "MR")).toMatchObject({ kind: "unset" });
    expect(resolveFKey(list, "F5", "CT")).toEqual({ kind: "none" });
  });
});

describe("重複", () => {
  const list = [p("a", "CT", "F2"), p("b", "MR", "F2"), p("c", "", "F2"), p("d", "CT", "F2"), p("e", "CT", "")];
  it("モダリティごとに判定する", () => {
    expect(fkeyHolder(list, "F2", "CT", "e")?.key).toBe("a");
    expect(fkeyHolder(list, "F2", "CT", "a")?.key).toBe("d");
    expect(fkeyHolder(list, "F2", "PT")).toBeUndefined();
    expect(fkeyHolder(list, "", "CT")).toBeUndefined();
  });
  it("移すときは同じモダリティの持ち主だけから外す", () => {
    expect(releaseFKey(list, "F2", "CT", "e").map((x) => x.fkey)).toEqual(["", "F2", "F2", "", ""]);
    expect(releaseFKey(list, "", "CT", "e")).toEqual(list);
  });
  it("先にあるものを残す", () => {
    expect(dedupeFKeys(list).map((x) => x.fkey)).toEqual(["F2", "F2", "F2", "", ""]);
  });
});

describe("保存データの読み込み", () => {
  it("未設定・空・壊れ・配列でない・空配列は組み込み既定", () => {
    for (const raw of [undefined, null, "", "  ", "{", "{}", "[]", "[1,null]"]) expect(parseStoredPresets(raw)).toBe(DEFAULT_PRESETS);
  });
  it("欄の無い以前の形式: 組み込みは CT、自作は「すべて」、先頭 6 個に F2〜F7、末尾に F8 の空き枠", () => {
    const old = [
      { key: "brain", name: "脳", center: 40, width: 80 },
      { key: "custom-1", name: "自作", center: 1, width: 2 },
      { key: "soft", name: "軟部", center: 40, width: 400 },
      { key: "lung", name: "肺", center: -600, width: 1500 },
      { key: "bone", name: "骨", center: 300, width: 1500 },
      { key: "abdomen", name: "腹", center: 40, width: 350 },
      { key: "liver", name: "肝", center: 60, width: 160 },
    ];
    const got = parseStoredPresets(JSON.stringify(old));
    expect(got.map((x) => [x.key, x.modality, x.fkey])).toEqual([
      ["brain", "CT", "F2"], ["custom-1", "", "F3"], ["soft", "CT", "F4"], ["lung", "CT", "F5"],
      ["bone", "CT", "F6"], ["abdomen", "CT", "F7"], ["liver", "CT", ""], ["tumor", "CT", "F8"],
    ]);
  });
  it("以前の版で保存し直して、腫瘍の枠が値つきで残っていたら足さない", () => {
    const got = parseStoredPresets(JSON.stringify(Array.from({ length: 7 }, (_, i) => ({ key: i === 6 ? "tumor" : `k${i}`, center: 1, width: 2 }))));
    expect(got).toHaveLength(7);
    expect(got[6].fkey).toBe("F8");
  });
  it("今の形式はそのまま（キーを外した状態も残る）。値の片方だけ・幅 0 は未設定、重複キーは後を外す", () => {
    const got = parseStoredPresets(JSON.stringify([
      { key: "a", name: "A", center: 1, width: 0.001, modality: "mr", fkey: "" },
      { key: "b", labelKey: "viewer2d.wl.tumor", modality: "CT", fkey: "F8" },
      { key: "c", center: 5, width: 0, modality: "", fkey: "F9" },
      { key: "d", center: null, width: 3, modality: "CT", fkey: "F8" },
      { center: 7, width: 8, modality: "", fkey: "" },
      { name: "keyless", modality: "", fkey: "" },
    ]));
    expect(got).toEqual([
      { key: "a", name: "A", center: 1, width: 0.001, modality: "MR", fkey: "" },
      { key: "b", labelKey: "viewer2d.wl.tumor", modality: "CT", fkey: "F8" },
      { key: "c", modality: "", fkey: "" },
      { key: "d", modality: "CT", fkey: "" },
      { key: "p-7-8", center: 7, width: 8, modality: "", fkey: "" },
    ]);
  });
  it("保存して読み直すと同じ", () => {
    expect(parseStoredPresets(JSON.stringify(DEFAULT_PRESETS))).toEqual(DEFAULT_PRESETS);
  });
});

describe("表示と単位", () => {
  it("名前 → i18n → key。未設定は添える", () => {
    expect(presetLabel({ key: "k", name: " ", labelKey: "x", modality: "", fkey: "" }, t)).toBe("x");
    expect(presetLabel(p("k", "", ""), t)).toBe("k");
    expect(presetListLabel(p("k", "", "", 1, 2), t)).toBe("k");
    expect(presetListLabel(p("k", "", ""), t)).toBe("viewer2d.wl.unsetName:k");
  });
  it("PT 指定の値だけ SUV の係数で割る", () => {
    expect(presetWindow({ center: 3, width: 6, modality: "PT" }, 0.002)).toEqual({ center: 1500, width: 3000 });
    expect(presetWindow({ center: 3, width: 6, modality: "" }, 0.002)).toEqual({ center: 3, width: 6 });
    expect(presetWindow({ center: 3, width: 6, modality: "PT" }, undefined)).toEqual({ center: 3, width: 6 });
    expect(presetWindow({ center: 3, width: 6, modality: "PT" }, 0)).toEqual({ center: 3, width: 6 });
  });
  it("欄の値の正規化", () => {
    expect(parseFKey("F8")).toBe("F8");
    expect(parseFKey("F9")).toBe("");
    expect(normalizeModality(" ct ")).toBe("CT");
    expect(normalizeModality(undefined)).toBe("");
  });
});
