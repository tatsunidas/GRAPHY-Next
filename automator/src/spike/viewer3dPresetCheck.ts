/*
 * 3D プリセット（色・不透明度・陰影の保存）の実アプリ検査（Electron・実 3D ビューア）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/viewer3dPresetCheck.ts
 *
 * 画面の操作で保存 → 3D を閉じて開き直す → 選ぶ → 色・不透明度の関数（256 段）・陰影の全項目・描画画素が保存時と一致するかを見る。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithSummary, exitWithGeomError } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-preset-check");
const PID = `PH-P3D-${Date.now() % 100000}`;

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(measured)}`}`);
}
function notReached(id: string, label: string, why: string): void {
  items.push({ id, status: "未達", label, measured: why });
  console.log(`  [未達] ${label} — ${why}`);
}

function makePhantom(): string {
  const dir = path.join(OUT, "phantom");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const spheres = [
    { c: [0, 0, 0], r: 22, v: 1200 }, { c: [-26, 10, 8], r: 10, v: 600 }, { c: [24, -14, -10], r: 12, v: 900 },
  ];
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", "96", "--patient-id", PID], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`ファントム生成に失敗: ${r.stderr}`);
  return dir;
}

let drv: DesktopDriver;
async function open3d(main: Page): Promise<Page> {
  const v3d = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
  await v3d.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
  await v3d.waitForTimeout(5000);
  return v3d;
}
async function openDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "表示", exact: true }).click();
  await v3d.getByText("Cinematic レンダリング設定…").click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
}
async function closeDialog(v3d: Page): Promise<void> {
  await v3d.getByRole("button", { name: "閉じる", exact: true }).click();
  await v3d.getByTestId("cine-preset-select").waitFor({ state: "detached", timeout: 10_000 });
}
async function shot(v3d: Page, name: string): Promise<Buffer> {
  let prev: Buffer | null = null, cur: Buffer = Buffer.alloc(0);
  for (let i = 0; i < 10; i++) {
    await v3d.waitForTimeout(700);
    cur = await v3d.screenshot();
    if (prev && cur.equals(prev)) break;
    prev = cur;
  }
  fs.writeFileSync(path.join(OUT, `${name}.png`), cur);
  return cur;
}
/** 2 枚の PNG の輝度の差の絶対値の平均と、10 以上違う画素の数（ページ内で復号）。 */
async function pngDiff(page: Page, a: Buffer, b: Buffer): Promise<{ mean: number; changed: number }> {
  await page.evaluate("globalThis.__name = (f) => f");
  return (await page.evaluate(async ({ a, b }) => {
    const dec = async (s: string) => {
      const bin = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
      const cv = document.createElement("canvas"); cv.width = bmp.width; cv.height = bmp.height;
      const ctx = cv.getContext("2d", { willReadFrequently: true })!; ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, cv.width, cv.height);
    };
    const A = await dec(a), B = await dec(b);
    if (A.width !== B.width || A.height !== B.height) return { mean: -1, changed: -1 };
    let s = 0, ch = 0;
    for (let i = 0; i < A.data.length; i += 4) {
      const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
      s += d / 3; if (d / 3 > 10) ch++;
    }
    return { mean: s / (A.width * A.height), changed: ch };
  }, { a: a.toString("base64"), b: b.toString("base64") })) as { mean: number; changed: number };
}
const settings = async (): Promise<Record<string, string>> => (await (await fetch(`http://localhost:${drv.ports.http}/api/settings`)).json()) as Record<string, string>;
async function putSettings(u: Record<string, string>): Promise<number> {
  return (await fetch(`http://localhost:${drv.ports.http}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(u) })).status;
}

type Lut = { rgba: number[]; cine: Record<string, number | boolean> };
const lut3d = async (p: Page) => (await p.evaluate("window.__graphyDebug.getLut3d()")) as Lut;
const sameRgba = (a: Lut, b: Lut) => a.rgba.length === 1024 && a.rgba.every((v, i) => Math.abs(v - b.rgba[i]) <= 1);
const sameCine = (a: Lut, b: Lut) => Object.keys(a.cine).length === 13 && Object.entries(a.cine).every(([k, v]) => b.cine[k] === v);
const maxAlpha = (l: Lut) => Math.max(...l.rgba.filter((_, i) => i % 4 === 3));
const live = async () =>
  Object.entries(await settings())
    .filter(([k, v]) => k.startsWith("viewer3d.preset.") && v !== "")
    .map(([, v]) => JSON.parse(v) as { id: string; name: string; group: string; cine: Record<string, number | boolean> });
const sel = (p: Page) => p.getByTestId("viewer3d-vr-preset");
const choose = async (p: Page, value: string) => {
  await sel(p).selectOption(value);
  await p.waitForTimeout(800);
};
const canvasShot = async (p: Page, name: string) => {
  await p.waitForTimeout(2500);
  const png = await p.locator("canvas").first().screenshot();
  fs.writeFileSync(path.join(OUT, `${name}.png`), png);
  return png;
};
async function openVr(main: Page): Promise<Page> {
  const v = await open3d(main);
  await v.getByTestId("viewer3d-mode-vr").click();
  await v.waitForTimeout(1500);
  return v;
}
async function importText(p: Page, text: string): Promise<string> {
  await p.getByTestId("preset3d-import-input").setInputFiles({ name: "3d-presets.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await p.waitForTimeout(1500);
  return (await p.getByTestId("preset3d-note").textContent()) ?? "";
}
async function deleteAll(p: Page): Promise<void> {
  const b = p.getByTestId("preset3d-delete");
  for (let n = await b.count(); n > 0; n--) {
    await b.first().click();
    await b.first().click();
    await p.waitForTimeout(800);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = makePhantom();
  drv = new DesktopDriver();
  await drv.start();
  try {
    await resetDb(drv.ports.http);
    const stale = Object.entries(await settings()).filter(([k, v]) => k.startsWith("viewer3d.preset.") && v !== "").map(([k]) => k);
    if (stale.length) await putSettings(Object.fromEntries(stale.map((k) => [k, ""])));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".dcm")).sort().map((f) => path.join(dir, f));
    const imp = await importPaths(drv.ports.http, files);
    ok(imp.imported === files.length && imp.failed === 0, "import", `ファントム ${files.length} 枚を取り込めた`, imp);
    const main = drv.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    for (let n = 1; n <= 3; n++) {
      await main.reload().catch(() => {});
      try { await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 40_000 }); break; } catch (e) { if (n === 3) throw e; }
    }
    await openFirstSeriesInViewer(main, createStepRecorder());

    console.log("\n[1] 組み込みを直して保存");
    let v = await openVr(main);
    await choose(v, "CT-Bones");
    ok((await lut3d(v)).cine.specular === 0, "specular0", "組み込みの CT-Bones の鏡面は 0", (await lut3d(v)).cine.specular);
    await choose(v, "CT-AAA");
    const builtin = await lut3d(v);
    await v.getByRole("button", { name: "表示", exact: true }).click();
    await v.getByText("Cinematic レンダリング設定…").click();
    await v.getByTestId("cine-preset-select").waitFor({ state: "visible", timeout: 20_000 });
    const ranges = v.locator('input[type=range]');
    const dialogRange = (i: number) => v.locator('[data-testid="cine-preset-row"]').locator("xpath=..").locator("input[type=range]").nth(i);
    void ranges;
    await dialogRange(0).fill("60");
    await dialogRange(2).fill("90");
    await v.getByLabel(/勾配不透明度/).check();
    await v.getByRole("button", { name: "閉じる", exact: true }).click();
    const edited = await lut3d(v);
    ok(edited.cine.ambient === 0.6 && edited.cine.specular === 0.9 && edited.cine.gradientOpacity === true, "edit", "陰影を画面で変えられた", edited.cine);

    await v.getByTestId("viewer3d-preset-save").click();
    await v.getByTestId("preset3d-name").fill("mine");
    await v.getByTestId("preset3d-group").fill("chest");
    await v.screenshot({ path: path.join(OUT, "dialog-save.png") });
    await v.getByTestId("preset3d-save").click();
    await v.getByTestId("preset3d-dialog").waitFor({ state: "detached", timeout: 10_000 });
    await v.waitForTimeout(1000);
    let saved = await live();
    ok(saved.length === 1 && saved[0].name === "mine" && saved[0].group === "chest", "saved", "設定ストアに 1 件", saved.map((p) => [p.name, p.group]));
    const id = `user:${saved[0]?.id}`;
    const groupLabel = await sel(v).locator("optgroup").first().getAttribute("label");
    ok(groupLabel === "自作: chest" && (await sel(v).inputValue()) === id, "listed", "選択欄の自分のグループに出て、選ばれている", { groupLabel, value: await sel(v).inputValue() });
    const L1 = await lut3d(v);
    const S1 = await canvasShot(v, "saved");
    await choose(v, "CT-Bones");
    const other = await lut3d(v);
    ok(!sameRgba(other, L1), "differs", "（前提）別のプリセットは関数が違う");
    const Sother = await canvasShot(v, "other");

    console.log("\n[2] 開き直して選ぶ");
    await v.close();
    await main.waitForTimeout(1500);
    v = await openVr(main);
    const before = await lut3d(v);
    ok(!sameRgba(before, L1), "fresh", "（前提）開き直した直後は保存時と違う");
    await choose(v, id);
    const L2 = await lut3d(v);
    ok(sameRgba(L2, L1), "rgba", "色・不透明度の 256 段が保存時と一致");
    ok(sameCine(L2, L1), "cine", "陰影の 13 項目が保存時と一致", L2.cine);
    const S2 = await canvasShot(v, "reapplied");
    const near = await pngDiff(v, S1, S2);
    const far = await pngDiff(v, S1, Sother);
    ok(near.mean >= 0 && far.mean > near.mean * 3 && far.mean > 1, "pixels", "描画が保存時と一致（別のプリセットとの差より十分小さい）", { near, far });
    await choose(v, "none");
    await choose(v, id);
    ok(sameRgba(await lut3d(v), L1) && sameCine(await lut3d(v), L1), "again", "「なし」を挟んで選び直しても同じ");
    await choose(v, "CT-Lung");
    ok((await lut3d(v)).cine.gradientOpacity === false, "noleak", "自作を当てた後に組み込みへ移ると、自作の勾配不透明度は残らない", (await lut3d(v)).cine);
    await choose(v, id);
    ok(sameRgba(await lut3d(v), L1), "again2", "組み込みを挟んで選び直しても同じ");
    await v.screenshot({ path: path.join(OUT, "selector.png") });

    console.log("\n[3] 管理");
    await choose(v, "CT-Lung");
    const lung = await lut3d(v);
    await v.getByTestId("viewer3d-preset-manage").click();
    await v.getByTestId("preset3d-rename").click();
    await v.getByTestId("preset3d-edit-name").fill("renamed");
    await v.getByTestId("preset3d-edit-group").fill("lung");
    await v.getByTestId("preset3d-edit-ok").click();
    await v.waitForTimeout(1000);
    saved = await live();
    ok(saved[0]?.name === "renamed" && saved[0]?.group === "lung", "rename", "名前とグループを変えられる", saved.map((p) => [p.name, p.group]));
    await v.getByTestId("preset3d-overwrite").click();
    await v.waitForTimeout(1000);
    saved = await live();
    ok(saved[0]?.cine.ambient === lung.cine.ambient && saved[0]?.cine.ambient !== 0.6, "overwrite", "今の設定で上書きされる", saved[0]?.cine);
    await v.screenshot({ path: path.join(OUT, "dialog-manage.png") });

    console.log("\n[4] 書き出し・読み込み");
    await v.evaluate("URL.__orig = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blob = b; return URL.__orig(b); }");
    await v.getByTestId("preset3d-export-all").click();
    await v.waitForTimeout(500);
    const text = (await v.evaluate("window.__blob.text()")) as string;
    ok(JSON.parse(text).presets.length === 1, "export", "1 件を書き出せる");
    await deleteAll(v);
    ok((await live()).length === 0, "delete", "削除できる（2 度押し）", await live());
    await importText(v, text);
    saved = await live();
    ok(saved.length === 1 && saved[0].name === "renamed", "import1", "読み込むと戻る", saved.map((p) => p.name));
    await v.getByTestId("preset3d-close").click();
    await choose(v, "none");
    await choose(v, `user:${saved[0].id}`);
    ok(sameRgba(await lut3d(v), lung), "import-lut", "読み込んだものの関数が書き出し元と一致");
    await v.getByTestId("viewer3d-preset-manage").click();
    await importText(v, text);
    ok((await live()).map((p) => p.name).sort().join() === "renamed,renamed (2)", "dup", "同じ名前は (2) で足される", (await live()).map((p) => p.name));
    const note = await importText(v, '{"format":"graphy-3d-preset","version":1,"presets":[{"name":"x"}]}');
    ok((await live()).length === 2 && note.includes("何も読み込みませんでした"), "broken", "壊れたファイルは何も変えない", note);
    // 不透明度を半分にしたファイル → 関数の不透明度も半分になる
    const half = JSON.parse(text);
    half.presets[0].name = "half";
    for (const s of half.presets[0].lut.s) s.p = s.p.map(([x, y]: number[]) => [x, y / 2]);
    await importText(v, JSON.stringify(half));
    const h = (await live()).find((p) => p.name === "half");
    await v.getByTestId("preset3d-close").click();
    await choose(v, `user:${h?.id}`);
    const ha = maxAlpha(await lut3d(v));
    ok(maxAlpha(lung) > 20 && Math.abs(ha - maxAlpha(lung) / 2) <= 2, "opacity", "不透明度を変えたものは、その不透明度で当たる", { full: maxAlpha(lung), half: ha, builtin: maxAlpha(builtin) });

    console.log("\n[5] 患者の情報");
    const stored = JSON.stringify(await live()) + text;
    ok(stored.length > 200 && !stored.includes(PID) && !/\b[12]\.\d+\.\d+\.\d+/.test(stored), "phi", "保存値とファイルに患者 ID・UID が無い");
    const used = await sel(v).inputValue();
    const beforeDel = await lut3d(v);
    await v.getByTestId("viewer3d-preset-manage").click();
    await deleteAll(v);
    await v.getByTestId("preset3d-close").click();
    await v.waitForTimeout(800);
    const shown = (await sel(v).locator("option:checked").innerText()).trim();
    ok(used.startsWith("user:") && shown === "（削除済み）", "gone-label", "使用中のプリセットを削除すると、選択欄は「（削除済み）」になる", { used, shown });
    ok(maxAlpha(beforeDel) > 0 && sameRgba(beforeDel, await lut3d(v)), "gone-lut", "削除しても色と不透明度は変わらない");
    await v.screenshot({ path: path.join(OUT, "deleted.png") });
    await choose(v, "none");
    ok((await sel(v).locator("option").allInnerTexts()).every((x) => x.trim() !== "（削除済み）"), "gone-clear", "別のものを選ぶと「（削除済み）」は消える");
  } finally {
    await drv.stop();
  }
  const n = (st: string) => items.filter((i) => i.status === st).length;
  exitWithSummary({ name: "Preset3d", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("Preset3d", e));
