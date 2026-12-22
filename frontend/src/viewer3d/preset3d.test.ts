/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { parseViewportPreset } from "../viewer/vrPreset";
import { profileAt, presetToUserLut } from "../viewer/lutProfile";
import { CINE_PARAM_FALLBACK } from "../viewer/cinematicPreset";
import { presetsForModality } from "../viewer/transferFunction";
import {
  PRESET3D_NAME_MAX,
  arrangePresets3d,
  buildPresetFile,
  parsePreset3d,
  parsePresetFile,
  planImport,
  serializePreset3d,
  uniqueName3d,
  type Preset3d,
} from "./preset3d";

const lutOf = (n: string) => {
  const p = parseViewportPreset(n)!;
  return presetToUserLut(p.color, p.opacity, n);
};
const make = (over: Partial<Preset3d> = {}): Preset3d => ({
  id: "abcd1234",
  name: "chest",
  group: "g",
  modality: "CT",
  lut: lutOf("CT-Bone"),
  cine: { ...CINE_PARAM_FALLBACK, enabled: true, specular: 0, gradientOpacity: true, anisotropy: -0.5 },
  ...over,
});

describe("組み込みプリセット", () => {
  it("specular=0 の定義は 0 のまま", () => {
    expect(parseViewportPreset("CT-Bones")!.specular).toBe(0);
    expect(parseViewportPreset("CT-Bone")!.specular).toBe(0.2);
  });

  it("全部が保存して読み戻せ、不透明度の曲線が変わらない", () => {
    for (const n of [...presetsForModality("CT"), ...presetsForModality("MR")]) {
      const p = make({ lut: lutOf(n) });
      const back = parsePreset3d(serializePreset3d(p))!;
      expect(back, n).not.toBeNull();
      expect(back.lut.palette.colors, n).toEqual(p.lut.palette.colors);
      for (let x = -1100; x <= 3100; x += 7) {
        expect(Math.abs(profileAt(back.lut.shapes, x) - profileAt(p.lut.shapes, x)), `${n} ${x}`).toBeLessThan(0.01);
      }
    }
  });
});

describe("保存の形", () => {
  it("往復で名前・グループ・陰影の全項目が一致する", () => {
    const p = make();
    const back = parsePreset3d(serializePreset3d(p))!;
    expect(back.cine).toEqual(p.cine);
    expect([back.name, back.group, back.modality]).toEqual(["chest", "g", "CT"]);
    expect(back.lut.name).toBe("chest");
  });

  it("壊れた値は読まない", () => {
    const o = JSON.parse(serializePreset3d(make()));
    expect(parsePreset3d("{")).toBeNull();
    expect(parsePreset3d(JSON.stringify({ ...o, v: 2 }))).toBeNull();
    expect(parsePreset3d(JSON.stringify({ ...o, name: "" }))).toBeNull();
    expect(parsePreset3d(JSON.stringify({ ...o, cine: { ...o.cine, specular: 9 } }))).toBeNull();
    expect(parsePreset3d(JSON.stringify({ ...o, lut: { v: 1 } }))).toBeNull();
  });

  it("大きすぎるものは保存しない", () => {
    const base = make();
    const shape = { kind: "points" as const, pts: Array.from({ length: 64 }, (_, i) => ({ x: i + 0.12345, y: 0.12345 })) };
    expect(() => serializePreset3d({ ...base, lut: { ...base.lut, shapes: Array(8).fill(shape) } })).toThrow();
  });
});

describe("ファイル", () => {
  it("書き出して読み戻せる。ID は持ち出さない", () => {
    const text = buildPresetFile([make(), make({ id: "efgh5678", name: "b" })]);
    expect(text).not.toContain("abcd1234abcd");
    expect(JSON.parse(text).presets[0].id).toBeUndefined();
    const r = parsePresetFile(text);
    expect(r.ok && r.presets.map((p) => p.name)).toEqual(["chest", "b"]);
  });

  it("別の形式・版・1 件でも壊れたものは全体を拒否する", () => {
    const o = JSON.parse(buildPresetFile([make()]));
    const reason = (x: unknown) => {
      const r = parsePresetFile(typeof x === "string" ? x : JSON.stringify(x));
      return r.ok ? "ok" : r.reason;
    };
    expect(reason("nope")).toBe("not-json");
    expect(reason({ ...o, format: "x" })).toBe("format");
    expect(reason({ ...o, version: 9 })).toBe("version");
    expect(reason({ ...o, presets: [] })).toBe("empty");
    expect(reason({ ...o, presets: [o.presets[0], { name: "x" }] })).toBe("invalid");
    expect(reason("x".repeat(1_000_001))).toBe("too-large");
  });

  it("同じ名前は上書きせず (2) で足す。上限を超えるなら足さない", () => {
    const { id: _id, ...body } = make();
    const added = planImport([make()], [body, body])!;
    expect(added.map((p) => p.name)).toEqual(["chest (2)", "chest (3)"]);
    expect(new Set(added.map((p) => p.id)).size).toBe(2);
    expect(planImport(Array(100).fill(make()), [body])).toBeNull();
    const long = "a".repeat(PRESET3D_NAME_MAX);
    expect(uniqueName3d(long, new Set([long])).length).toBe(PRESET3D_NAME_MAX);
  });
});

describe("選択欄の並び", () => {
  it("グループごと、違うモダリティは別にする", () => {
    const items = [make({ id: "a001", name: "z", group: "" }), make({ id: "a002", name: "y", group: "B" }), make({ id: "a003", name: "x", modality: "MR" })];
    const r = arrangePresets3d(items, "CT");
    expect(r.groups.map((g) => [g.group, g.items.map((p) => p.name)])).toEqual([["", ["z"]], ["B", ["y"]]]);
    expect(r.other.map((p) => p.name)).toEqual(["x"]);
  });
});
