// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// Cinematic 設定ダイアログの DOM 煙テスト: 設定 API は偽物（メモリ）、ビューは fakeView。
// プリセットを選ばない既定のまま「保存」する経路を含め、保存→変更→選ぶと戻る→名前変更→上書き→削除、を通す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/i18n";
import type { VtkCinematicParams, VtkVolumeView } from "../viewer/vtkVolumeView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store: Record<string, string> = {};
let failSave = false;
vi.mock("../settings/settingsApi", () => ({
  fetchSettings: async () => ({ ...store }),
  saveSettings: async (u: Record<string, string>) => {
    if (failSave) throw new Error("boom");
    Object.assign(store, u);
    return { ...store };
  },
}));

import { CinematicSettingsDialog } from "./CinematicSettingsDialog";
import { emitShadingApplied } from "../viewer/cinematicPresetStore";
import { defaultCinematicLook, getCinematicLook, setCinematicLook } from "../viewer/cinematicLook";

const INIT: VtkCinematicParams = {
  enabled: false, ambient: 0.2, diffuse: 0.7, specular: 0.3, specularPower: 8,
  gradientOpacity: false, gradientOpacityMin: 0, gradientOpacityMax: 500,
  computeNormalFromOpacity: true, scattering: 0.6, giReach: 0.4, anisotropy: 0.3, ambientOcclusion: true,
};

function fakeView(range: [number, number] = [-1024, 3071]) {
  let cur = { ...INIT };
  const setCinematic = vi.fn((p: VtkCinematicParams) => {
    cur = { ...p };
  });
  const view = {
    getCinematic: () => ({ ...cur }),
    setCinematic,
    getScalarRange: () => range,
  } as unknown as VtkVolumeView;
  return { view, setCinematic, get cur() { return cur; } };
}

let host: HTMLDivElement;
let root: Root;
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
};
const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const click = async (id: string) => { await act(async () => { q(id)!.click(); }); await flush(); };
const typeName = async (v: string) => {
  const el = q("cine-preset-name") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const choose = async (id: string) => {
  const el = q("cine-preset-select") as HTMLSelectElement;
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, id); el.dispatchEvent(new Event("change", { bubbles: true })); });
  await flush();
};
/** 「陰影を有効化」のチェック（プリセット行の外の最初のチェック）。 */
const shade = () =>
  Array.from(host.querySelectorAll('input[type="checkbox"]')).filter((i) => !i.closest('[data-testid="cine-preset-row"]'))[0] as HTMLInputElement;
const options = () => Array.from((q("cine-preset-select") as HTMLSelectElement).options).map((o) => o.textContent);

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  failSave = false;
  setCinematicLook(defaultCinematicLook());
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function open(fv: ReturnType<typeof fakeView>) {
  await act(async () => {
    root.render(createElement(I18nProvider, null, createElement(CinematicSettingsDialog, { view: fv.view, onClose: () => {} })));
  });
  await flush();
}

const slide = async (id: string, v: number) => {
  const el = q(id) as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(el, String(v)); el.dispatchEvent(new Event("input", { bubbles: true })); });
};

describe("CinematicSettingsDialog の光と質感（シネマティックモード）", () => {
  it("既定のまま開くと 9 本が既定値。動かすと現在値が変わり、陰影（通常の VR）は変わらない。標準に戻す", async () => {
    const fv = fakeView();
    await open(fv);
    expect(host.querySelectorAll('[data-testid="cine-look"] input[type="range"]').length).toBe(9);
    expect((q("cine-look-reset") as HTMLButtonElement).disabled).toBe(true);
    expect(q("cine-look-exposure-value")!.textContent).toBe("1.50");
    expect(q("cine-look-lightAzimuthDeg-value")!.textContent).toBe("31°");

    await slide("cine-look-exposure", 0.8);
    expect(getCinematicLook().exposure).toBe(0.8);
    expect(q("cine-look-exposure-value")!.textContent).toBe("0.80");
    await slide("cine-look-lightAzimuthDeg", -45);
    expect(getCinematicLook().lightAzimuthDeg).toBe(-45);
    expect(fv.setCinematic).not.toHaveBeenCalled();
    // 他の項目は既定のまま
    expect({ ...getCinematicLook(), exposure: 0, lightAzimuthDeg: 0 }).toEqual({ ...defaultCinematicLook(), exposure: 0, lightAzimuthDeg: 0 });

    await click("cine-look-reset");
    expect(getCinematicLook()).toEqual(defaultCinematicLook());
    expect((q("cine-look-reset") as HTMLButtonElement).disabled).toBe(true);
  });

  it("プリセット: 保存 → 変えると「変更あり」→ 選び直すと戻る → 上書き。古い形のプリセットを選ぶと既定に戻る。外部からの適用に追従", async () => {
    store["cine.preset.old00001"] = JSON.stringify({ v: 1, id: "old00001", name: "old", params: INIT });
    const fv = fakeView();
    await open(fv);
    await slide("cine-look-exposure", 0.8);
    await click("cine-preset-save");
    await typeName("艶");
    await click("cine-preset-name-ok");
    const id = (q("cine-preset-select") as HTMLSelectElement).value;
    expect(JSON.parse(store["cine.preset." + id]).pathTrace.exposure).toBe(0.8);
    expect(q("cine-preset-dirty")).toBeNull();

    await slide("cine-look-clearcoat", 0.6);
    expect(q("cine-preset-dirty")).not.toBeNull();
    await choose("old00001");
    expect(getCinematicLook()).toEqual(defaultCinematicLook());
    await choose(id);
    expect(getCinematicLook()).toEqual({ ...defaultCinematicLook(), exposure: 0.8 });
    expect(q("cine-preset-dirty")).toBeNull();

    await slide("cine-look-clearcoat", 0.6);
    await click("cine-preset-overwrite");
    expect(JSON.parse(store["cine.preset." + id]).pathTrace.clearcoat).toBe(0.6);
    expect(q("cine-preset-dirty")).toBeNull();
    // 古い形の保存値は書き換えていない
    expect(JSON.parse(store["cine.preset.old00001"]).pathTrace).toBeUndefined();

    const look = { ...defaultCinematicLook(), specular: 1.7 };
    await act(async () => { emitShadingApplied({ id: "old00001", params: INIT, look, clamped: false }); });
    expect(q("cine-look-specular-value")!.textContent).toBe("1.70");
  });

  it("開いたとき、陰影が同じでも光と質感が違うプリセットは選択状態にしない", async () => {
    store["cine.preset.aaaa0001"] = JSON.stringify({ v: 1, id: "aaaa0001", name: "a", params: INIT, pathTrace: { exposure: 0.5 } });
    await open(fakeView());
    expect((q("cine-preset-select") as HTMLSelectElement).value).toBe("");
    act(() => root.unmount());
    root = createRoot(host);
    setCinematicLook({ ...defaultCinematicLook(), exposure: 0.5 });
    await open(fakeView());
    expect((q("cine-preset-select") as HTMLSelectElement).value).toBe("aaaa0001");
  });
});

describe("CinematicSettingsDialog のプリセット", () => {
  it("既定のまま保存→値を変更→選ぶと戻る→名前変更→上書き→削除", async () => {
    const fv = fakeView();
    await open(fv);
    expect(options().length).toBe(1); // （なし）のみ
    expect((q("cine-preset-overwrite") as HTMLButtonElement).disabled).toBe(true);

    // 既定のまま保存（プリセット未選択の経路）
    await click("cine-preset-save");
    await typeName("施設A");
    await click("cine-preset-name-ok");
    expect(options().length).toBe(2);
    const id = (q("cine-preset-select") as HTMLSelectElement).value;
    expect(id).not.toBe("");
    expect(Object.keys(store).filter((k) => k.startsWith("cine.preset.")).length).toBe(1);

    // 値を変えると「変更あり」。fakeView 側の値を変えて再描画させるため、チェックボックスを押す
    const chk = shade(); // 陰影を有効化
    await act(async () => { chk.click(); });
    expect(fv.cur.enabled).toBe(true);
    expect(q("cine-preset-dirty")).not.toBeNull();

    // 選び直すと保存時の値へ戻る
    await choose("");
    await choose(id);
    expect(fv.cur.enabled).toBe(false);
    expect(q("cine-preset-dirty")).toBeNull();

    // 名前変更
    await click("cine-preset-rename");
    await typeName("施設B");
    await click("cine-preset-name-ok");
    expect(options()).toContain("施設B");
    expect(options()).not.toContain("施設A");

    // 上書き（陰影 ON で保存 → 選び直しても ON）
    await act(async () => { (shade()).click(); });
    await click("cine-preset-overwrite");
    await choose("");
    await act(async () => { (shade()).click(); }); // 今は OFF にしておく
    await choose(id);
    expect(fv.cur.enabled).toBe(true);

    // 削除は 2 度押し
    await click("cine-preset-delete");
    expect(Object.values(store).some((v) => v !== "")).toBe(true);
    await click("cine-preset-delete");
    expect(options().length).toBe(1);
    expect(store["cine.preset." + id]).toBe("");
  });

  it("外部（MCP）の適用に、開いているダイアログの選択と値が追従する", async () => {
    const fv = fakeView();
    await open(fv);
    await click("cine-preset-save");
    await typeName("施設A");
    await click("cine-preset-name-ok");
    const id = (q("cine-preset-select") as HTMLSelectElement).value;
    await choose("");
    expect((shade()).checked).toBe(false);
    await act(async () => { emitShadingApplied({ id, params: { ...INIT, enabled: true, ambient: 0.9 }, look: defaultCinematicLook(), clamped: false }); });
    await flush();
    expect((q("cine-preset-select") as HTMLSelectElement).value).toBe(id);
    expect((shade()).checked).toBe(true);
    expect(host.textContent).toContain("0.90");
  });

  it("既定のプリセット: 決める→（既定）が付く→外す→削除すると既定も外れる。見つからない既定は知らせる。開いたとき今の値と一致するものが選ばれる", async () => {
    const fv = fakeView();
    await open(fv);
    await click("cine-preset-save");
    await typeName("施設A");
    await click("cine-preset-name-ok");
    const id = (q("cine-preset-select") as HTMLSelectElement).value;
    expect((q("cine-preset-default") as HTMLInputElement).checked).toBe(false);
    await click("cine-preset-default");
    expect(store["cine.defaultPreset"]).toBe(id);
    expect(options().some((o) => (o ?? "").includes("施設A") && (o ?? "").includes("(default)"))).toBe(true);
    expect((q("cine-preset-default") as HTMLInputElement).checked).toBe(true);
    await click("cine-preset-default");
    expect(store["cine.defaultPreset"]).toBe("");

    // 削除すると既定も外れる
    await click("cine-preset-default");
    expect(store["cine.defaultPreset"]).toBe(id);
    await click("cine-preset-delete");
    await click("cine-preset-delete");
    expect(store["cine.defaultPreset"]).toBe("");

    // 見つからない既定は知らせる（黙って捨てない）
    store["cine.defaultPreset"] = "gone9999";
    act(() => root.unmount());
    root = createRoot(host);
    await open(fakeView());
    expect(q("cine-preset-default-missing")).not.toBeNull();
  });

  it("開いたとき、今の 3D の値と一致するプリセットが選択状態になる（一致しなければ（なし））", async () => {
    const fv = fakeView();
    await open(fv);
    await click("cine-preset-save");
    await typeName("施設A");
    await click("cine-preset-name-ok");
    const id = (q("cine-preset-select") as HTMLSelectElement).value;
    // 3D の値がプリセットと同じまま、ダイアログを開き直す
    act(() => root.unmount());
    root = createRoot(host);
    await open(fv);
    expect((q("cine-preset-select") as HTMLSelectElement).value).toBe(id);
    expect(q("cine-preset-dirty")).toBeNull();
    // 3D の値が違えば選ばない
    act(() => root.unmount());
    root = createRoot(host);
    const other = fakeView();
    other.view.setCinematic({ ...INIT, ambient: 0.99 });
    await open(other);
    expect((q("cine-preset-select") as HTMLSelectElement).value).toBe("");
  });

  it("値域外の勾配不透明度は丸めて適用し、通知を出す", async () => {
    const big = fakeView([-1024, 3071]);
    await open(big);
    await click("cine-preset-save");
    await typeName("広い");
    await click("cine-preset-name-ok");
    const key = Object.keys(store).find((k) => k.startsWith("cine.preset."))!;
    const saved = JSON.parse(store[key]);
    saved.params.gradientOpacityMin = -900; saved.params.gradientOpacityMax = 3000;
    store[key] = JSON.stringify(saved);
    act(() => root.unmount());
    host.remove();
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    const small = fakeView([0, 100]);
    await open(small);
    await choose(saved.id);
    expect([small.cur.gradientOpacityMin, small.cur.gradientOpacityMax]).toEqual([0, 100]);
    expect(q("cine-preset-note")!.textContent).toContain("clamped");
  });

  it("壊れた保存値は理由を表示し、一覧には出さない。名前が不正なら保存しない", async () => {
    store["cine.preset.bad00001"] = "{";
    const fv = fakeView();
    await open(fv);
    expect(options().length).toBe(1);
    expect(q("cine-preset-broken")!.textContent).toContain("cine.preset.bad00001");
    await click("cine-preset-save");
    await typeName("   ");
    await click("cine-preset-name-ok");
    expect(q("cine-preset-note")!.textContent).toContain("1–60");
    expect(Object.keys(store).filter((k) => k !== "cine.preset.bad00001").length).toBe(0);
  });

  it("保存に失敗したら知らせる（成功を装わない）", async () => {
    const fv = fakeView();
    await open(fv);
    failSave = true;
    await click("cine-preset-save");
    await typeName("x");
    await click("cine-preset-name-ok");
    expect(q("cine-preset-note")!.textContent).toContain("Failed");
    expect(options().length).toBe(1);
  });
});
