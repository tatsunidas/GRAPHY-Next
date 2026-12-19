import { defaultCinematicLook } from "./cinematicLook";
import { describe, expect, it } from "vitest";
import {
  CINE_PARAM_FALLBACK,
  CINE_PRESET_MAX_CHARS,
  clampPresetToRange,
  newPresetId,
  normalizePresetName,
  parseCinematicPreset,
  sameCinematicParams,
  serializeCinematicPreset,
  type CinematicPreset,
} from "./cinematicPreset";
import { CINE_DEFAULT_KEY, CINE_PRESET_PREFIX, extractCinematicPresets, extractDefaultPresetId, toDeleteUpdate, toStoreUpdate } from "./cinematicPresetStore";

const P: CinematicPreset = {
  id: "abcd1234",
  name: "骨・強め",
  params: {
    enabled: true, ambient: 0.35, diffuse: 0.55, specular: 0.45, specularPower: 21,
    gradientOpacity: true, gradientOpacityMin: 12, gradientOpacityMax: 640,
    computeNormalFromOpacity: false, scattering: 0.25, giReach: 0.7, anisotropy: -0.4, ambientOcclusion: false,
  },
};

describe("cinematicPreset の直列化", () => {
  it("12 個すべてが往復で一致する", () => {
    const back = parseCinematicPreset(serializeCinematicPreset(P));
    expect(back).toEqual({ ...P, pathTrace: defaultCinematicLook() }); // 光と質感の無い保存値は既定で補う
    expect(Object.keys(back!.params).length).toBe(13); // enabled を含む（VtkCinematicParams の全項目）
  });
  it("新規 ID は形式を満たし、続けて作っても重ならない", () => {
    const ids = new Set(Array.from({ length: 200 }, newPresetId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(/^[a-z0-9]{4,24}$/.test(id)).toBe(true);
  });
  it("4000 文字を超える保存は例外", () => {
    expect(() => serializeCinematicPreset({ ...P, name: "x".repeat(4100) })).toThrow();
    expect(serializeCinematicPreset(P).length).toBeLessThan(CINE_PRESET_MAX_CHARS);
  });
});

describe("parseCinematicPreset の検証", () => {
  const ok = (o: object) => parseCinematicPreset(JSON.stringify(o));
  const base = { v: 1, id: "abcd1234", name: "n", params: P.params };
  it("正例: 正しい値は通る", () => expect(ok(base)).not.toBeNull());
  it("壊れた JSON・配列・null は null", () => {
    for (const t of ["{", "[]", "null", "1", ""]) expect(parseCinematicPreset(t)).toBeNull();
  });
  it("将来の版・id・名前が不正なら null", () => {
    expect(ok({ ...base, v: 2 })).toBeNull();
    expect(ok({ ...base, id: "AB" })).toBeNull();
    expect(ok({ ...base, id: "ABCD1234" })).toBeNull();
    expect(ok({ ...base, name: "" })).toBeNull();
    expect(ok({ ...base, name: "x".repeat(61) })).toBeNull();
  });
  it("範囲外・型違いは null", () => {
    expect(ok({ ...base, params: { ...P.params, ambient: 1.5 } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, anisotropy: -2 } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, specularPower: 0 } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, enabled: "yes" } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, gradientOpacityMin: "0" } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, gradientOpacityMin: 10, gradientOpacityMax: 5 } })).toBeNull();
    expect(ok({ ...base, params: { ...P.params, scattering: NaN } })).toBeNull();
  });
  it("欠けた項目は既定で補い、知らない項目は無視する", () => {
    const r = ok({ v: 1, id: "abcd1234", name: "n", params: { ambient: 0.5, futureThing: 9 } });
    expect(r!.params.ambient).toBe(0.5);
    expect(r!.params.diffuse).toBe(CINE_PARAM_FALLBACK.diffuse);
    expect((r!.params as unknown as Record<string, unknown>).futureThing).toBeUndefined();
  });
  it("名前の前後の空白は除く", () => expect(ok({ ...base, name: "  骨  " })!.name).toBe("骨"));
});

describe("clampPresetToRange（値域への丸め）", () => {
  it("範囲内は変えない（同じ参照・changed=false）", () => {
    const r = clampPresetToRange(P.params, [-1024, 3071]);
    expect(r.changed).toBe(false);
    expect(r.params).toBe(P.params);
  });
  it("値域の外は丸め、changed=true", () => {
    const r = clampPresetToRange({ ...P.params, gradientOpacityMin: -5000, gradientOpacityMax: 9000 }, [-1024, 3071]);
    expect(r.changed).toBe(true);
    expect([r.params.gradientOpacityMin, r.params.gradientOpacityMax]).toEqual([-1024, 3071]);
  });
  it("最小が最大より大きくならない（値域が狭いとき）", () => {
    const r = clampPresetToRange({ ...P.params, gradientOpacityMin: 900, gradientOpacityMax: 1000 }, [0, 100]);
    expect(r.params.gradientOpacityMin).toBeLessThanOrEqual(r.params.gradientOpacityMax);
  });
  it("丸めても他の値は変えない", () => {
    const r = clampPresetToRange({ ...P.params, gradientOpacityMax: 9000 }, [0, 100]);
    expect(r.params.ambient).toBe(P.params.ambient);
  });
});

describe("名前と比較", () => {
  it("名前の検証", () => {
    expect(normalizePresetName("  a ")).toBe("a");
    expect(normalizePresetName("   ")).toBeNull();
    expect(normalizePresetName("x".repeat(61))).toBeNull();
    expect(normalizePresetName("x".repeat(60))).toBe("x".repeat(60));
  });
  it("sameCinematicParams", () => {
    expect(sameCinematicParams(P.params, { ...P.params })).toBe(true);
    expect(sameCinematicParams(P.params, { ...P.params, giReach: 0.71 })).toBe(false);
  });
});

describe("設定ストアの取り出し", () => {
  it("保存済み・削除済み（空文字）・壊れた値・ID 不一致・無関係なキーを分ける", () => {
    const good = toStoreUpdate(P);
    const other = { ...P, id: "zzzz9999", name: "あ" };
    const out = extractCinematicPresets({
      ...good,
      ...toStoreUpdate(other),
      [CINE_PRESET_PREFIX + "gone0000"]: "",
      [CINE_PRESET_PREFIX + "bad00001"]: "{",
      [CINE_PRESET_PREFIX + "wrong001"]: serializeCinematicPreset(P), // キーと ID が違う
      "viewer.wlPresets": "[]",
    });
    expect(out.items.map((x) => x.id).sort()).toEqual(["abcd1234", "zzzz9999"]);
    expect(out.broken.map((b) => `${b.key}:${b.reason}`).sort()).toEqual([
      `${CINE_PRESET_PREFIX}bad00001:unreadable`,
      `${CINE_PRESET_PREFIX}wrong001:id-mismatch`,
    ]);
  });
  it("削除は空文字の上書き", () => {
    expect(toDeleteUpdate("abcd1234")).toEqual({ [CINE_PRESET_PREFIX + "abcd1234"]: "" });
  });
});

describe("既定のプリセット", () => {
  it("既定の id の取り出し: 形式が違う・空は「なし」。プリセットの一覧には数えない", () => {
    expect(extractDefaultPresetId({ [CINE_DEFAULT_KEY]: "abcd1234" })).toBe("abcd1234");
    for (const bad of ["", "ABC", "a/b/c/d/e", "x", " "]) expect(extractDefaultPresetId({ [CINE_DEFAULT_KEY]: bad })).toBe("");
    expect(extractDefaultPresetId({})).toBe("");
    const out = extractCinematicPresets({ ...toStoreUpdate(P), [CINE_DEFAULT_KEY]: "abcd1234" });
    expect(out.items.length).toBe(1);
    expect(out.broken).toEqual([]); // 既定のキーを「壊れたプリセット」と数えない
  });
});
