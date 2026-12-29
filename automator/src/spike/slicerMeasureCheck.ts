/*
 * 実機検証: Slicer の斜めの断面の上で測る道具・幾何の一覧・MPR からの入り口。
 * 合成の PET（傾斜なし・1 mm 画素）で斜めの断面を開き、大きさの分かる形を画面の上で打って値を確かめる。
 *
 * 実行: cd automator && npx tsx src/spike/slicerMeasureCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "slicer-measure-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = [31.5, 38, 28.5];

/** 正面の面の中心からの位置（mm＝パネル画素）→ 画面の座標。 */
async function screenOf(s: Page, dx: number, dy: number): Promise<[number, number]> {
  return (await s.evaluate(([x, y]) => {
    const cell = document.querySelector('[data-testid="slicer-panel-axial"]')!;
    const canvas = cell.querySelector("canvas")!;
    const circle = (window as any).__center as [number, number];
    const rect = cell.getBoundingClientRect();
    const scl = Math.min(rect.width / canvas.width, rect.height / canvas.height);
    return [rect.left + (rect.width - canvas.width * scl) / 2 + (circle[0] + x) * scl,
      rect.top + (rect.height - canvas.height * scl) / 2 + (circle[1] + y) * scl];
  }, [dx, dy])) as [number, number];
}

async function clickAt(s: Page, dx: number, dy: number, double = false): Promise<void> {
  const [x, y] = await screenOf(s, dx, dy);
  if (double) await s.mouse.dblclick(x, y);
  else await s.mouse.click(x, y);
  await sleep(250);
}

const rows = (s: Page) =>
  s.evaluate(() => Array.from(document.querySelectorAll('[data-testid="slicer-list-row"]')).map((r) => ({
    type: (r as HTMLElement).dataset.type!,
    name: r.children[1].textContent!,
    value: r.querySelector('[data-testid="slicer-list-value"]')?.textContent ?? "",
  })));
const num = (text: string | null | undefined) => Number.parseFloat((text ?? "").replace("−", "-"));
const fields = (s: Page) => s.evaluate(() => Array.from(document.querySelectorAll('input[type="number"]')).slice(0, 6).map((e) => (e as HTMLInputElement).value));

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const data = path.join(OUT_DIR, "dicom");
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    [path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), data, "--no-tilt"]);
  const plugin = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "host-save-check");
  fs.rmSync(plugin, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", "host-save-check"), plugin, { recursive: true });

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [data])).imported === 20, "合成データを取り込めた");
    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await sleep(2500);
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId("plugin-item-host-save-check").click();
    await v.waitForFunction("!!window.__hs", undefined, { timeout: 15_000 });
    const target = (await v.evaluate("window.__hs.getTargets()[0]")) as { seriesUid: string; patientKey: string };
    const open = () => v.evaluate(([se, o]) => (window as any).__hs.openReslice({
      source: { seriesUid: se }, plane: { origin: o, normal: [1, 2, 2], rowDir: [2, -1, 0] }, fovMm: [40, 40],
    }), [target.seriesUid, ORIGIN] as const);
    const stored = async () => {
      const r = await fetch(`http://127.0.0.1:${driver.ports.http}/api/rois?patientKey=${encodeURIComponent(target.patientKey)}`);
      const alt = r.ok ? r : await fetch(`http://127.0.0.1:${driver.ports.http}/api/rois/${encodeURIComponent(target.patientKey)}`);
      if (!alt.ok) throw new Error(`GET rois → ${alt.status}`);
      const file = JSON.parse(((await alt.json()) as { json: string | null }).json ?? "{}");
      return { geometry: (file.geometry ?? []) as any[], measures: (file.measures3d ?? []) as any[] };
    };

    const openSlicer = async () => {
      const s = await driver.waitForNewPage(async () => { await open(); }, (u) => u.includes("#slicer"));
      await s.getByTestId("slicer-directive").waitFor({ state: "visible", timeout: 60_000 });
      await s.evaluate("window.__name = (f) => f");
      await sleep(2500);
      // 視野の枠の中心（丸）が断面の中心。道具を選ぶと丸は消えるので先に控える。
      await s.evaluate(() => {
        const c = document.querySelectorAll('[data-testid="slicer-panel-axial"] circle')[4];
        (window as any).__center = [Number(c.getAttribute("cx")), Number(c.getAttribute("cy"))];
      });
      await s.getByTestId("slicer-list-toggle").click();
      await sleep(800);
      return s;
    };
    let s = await openSlicer();
    const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

    console.log("\n[1] 描く");
    check((await rows(s)).length === 0, "最初は一覧が空");
    await s.getByTestId("slicer-tool-contour").click();
    await sleep(500);
    await s.evaluate(() => {
      // 一覧を開いた後の面の大きさで中心は変わらない（パネル画素）。
    });
    check((await s.locator('[data-testid="slicer-panel-axial"] circle').count()) === 0, "描く道具では、移動・回転の丸が消える");
    await clickAt(s, -10, -5);
    await clickAt(s, 10, -5);
    await clickAt(s, 10, 5);
    await clickAt(s, -10, 5, true);
    await sleep(800);
    await s.getByTestId("slicer-tool-angle").click();
    await clickAt(s, 12, 14);
    await clickAt(s, 0, 14);
    await clickAt(s, 12, 2);
    await s.getByTestId("slicer-tool-distance").click();
    await clickAt(s, -14, -18);
    await clickAt(s, -2, -2);
    await s.getByTestId("slicer-add-plane").click();
    await s.getByTestId("slicer-tool-point").click();
    await clickAt(s, 5, -12);
    await sleep(1200);
    let list = await rows(s);
    const value = (type: string) => num(list.find((r) => r.type === type)?.value);
    check(list.length === 5, "5 件が並ぶ", list);
    check(near(value("contour"), 200, 8), "長方形 20×10 mm の面積", value("contour"));
    check(near(value("angle"), 45, 1.5), "45 度の角", value("angle"));
    check(near(value("distance"), 20, 0.5), "20 mm の距離（12-16-20）", value("distance"));
    check(near(value("point"), 0, 0.01), "基準の平面の上の点の高さは 0", value("point"));
    await s.locator('[data-testid="slicer-list-row"][data-type="contour"]').click();
    await sleep(500);
    const expected: Record<string, number> = { area: 200, perimeter: 60, maxDiameter: Math.sqrt(500), minWidth: 10, areaDiameter: 2 * Math.sqrt(200 / Math.PI), perimeterDiameter: 60 / Math.PI };
    const got: Record<string, number> = {};
    for (const key of Object.keys(expected)) got[key] = num(await s.getByTestId(`slicer-value-${key}`).textContent());
    check(Object.entries(expected).every(([k, e]) => near(got[k], e, e * 0.04)), "輪郭の 6 つの値", got);
    check((await s.getByTestId("slicer-shape").count()) === 4, "正面の面に 4 つの形（平面は描かない）");

    console.log("\n[2] 深さを変える");
    const before = await fields(s);
    await s.getByTestId("slicer-tool-point").click();
    const k = s.locator('input[type="number"]').nth(5);
    await k.fill(String(Number(before[5]) + 1));
    await k.blur();
    await sleep(800);
    check((await s.getByTestId("slicer-shape").count()) === 0, "別の深さでは形を描かない");
    await clickAt(s, 0, 0);
    await sleep(800);
    list = await rows(s);
    const points = list.filter((r) => r.type === "point").map((r) => num(r.value));
    // K を 1 変えると中心は z に 3 mm（＋切り捨て表示の端数）動き、法線 (1,2,2)/3 の向きの高さは 2/3 倍。
    const saved = await stored();
    const second = saved.geometry.filter((g) => g.kind === "point")[1] ? saved.geometry.filter((g) => g.kind === "point") : [];
    const height = (p: number[]) => [0, 1, 2].reduce((a, q) => a + (p[q] - ORIGIN[q]) * [1, 2, 2][q] / 3, 0);
    const heights = second.map((g) => height(g.point));
    check(points.length === 2 && heights.length === 2 && points.every((p) => heights.some((h) => near(h, p, 0.06))) && points.some((p) => Math.abs(p) > 0.5),
      "点の高さが、保存した座標と基準の平面から計算した値と一致", { points, heights });
    check(saved.geometry.length === 5 && saved.measures.length === 1, "保存ファイルに 5 件の形と 1 件の定規", [saved.geometry.map((g) => g.kind), saved.measures.length]);
    await s.screenshot({ path: path.join(OUT_DIR, "measure.png") });

    console.log("\n[3] 一覧から戻る・閉じて開き直す");
    await s.locator('[data-testid="slicer-list-row"][data-type="contour"]').click();
    await sleep(800);
    check(JSON.stringify(await fields(s)) === JSON.stringify(before), "行を押すと描いた断面に戻る", [await fields(s), before]);
    check((await s.getByTestId("slicer-shape").count()) === 4, "形がまた出る");
    await s.screenshot({ path: path.join(OUT_DIR, "back.png") });
    const kept = JSON.stringify((await rows(s)).map((r) => [r.type, r.value]).sort());
    await s.close();
    await sleep(1500);
    s = await openSlicer();
    check(JSON.stringify((await rows(s)).map((r) => [r.type, r.value]).sort()) === kept, "開き直しても同じ一覧と値", await rows(s));

    console.log("\n[4] 削除");
    await s.locator('[data-testid="slicer-list-row"][data-type="angle"] [data-testid="slicer-list-remove"]').click();
    await s.locator('[data-testid="slicer-list-row"][data-type="distance"] [data-testid="slicer-list-remove"]').click();
    await sleep(1500);
    const after = await stored();
    check((await rows(s)).length === 4 && after.geometry.length === 4 && after.measures.length === 0, "画面と保存ファイルから消える", [after.geometry.map((g) => g.kind), after.measures.length]);
    await s.close();

    console.log("\n[5] MPR からの入り口");
    const m = await driver.waitForNewPage(() => main.getByTestId("main-toolbar").locator('button[title="MPR"], button:has-text("MPR")').first().click(), (u) => u.includes("#mpr"));
    await m.getByTestId("mpr-open-slicer").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2500);
    const s2 = await driver.waitForNewPage(() => m.getByTestId("mpr-open-slicer").click(), (u) => u.includes("#slicer"));
    await s2.getByTestId("slicer-list-toggle").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const centerAt = await fields(s2);
    // 64×64×20 の体積の中央。
    check(near(Number(centerAt[3]), 31, 1) && near(Number(centerAt[4]), 31, 1) && near(Number(centerAt[5]), 9, 1), "MPR の中心で開く", centerAt);
    await s2.screenshot({ path: path.join(OUT_DIR, "from-mpr.png") });
  } finally {
    await driver.stop();
    fs.rmSync(plugin, { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();
