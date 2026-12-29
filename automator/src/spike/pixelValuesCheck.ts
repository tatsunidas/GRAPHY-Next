/*
 * 作り直して保存した画像が、元の画像の値（16bit を超える値・小数）と単位を保つかを確かめるスパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/pixelValuesCheck.ts
 *
 * 合成データ（`scripts/make-highvalue-phantom.py`）の中央は 50002.5、周囲は 2.5。
 * PET（BQML）・MR（ms）・CT（mg/ml＝HU ではない計算画像）を、Slicer と Curved MPR で保存して読み戻す。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = process.env.PIXEL_VALUES_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "pixel-values-check");
fs.rmSync(OUT, { recursive: true, force: true });
const { check, summary } = createChecker();

const CASES = [
  { kind: "pet", unit: "BQML" },
  { kind: "mr", unit: "ms" },
  { kind: "ct", unit: "mg/ml" },
] as const;

const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const driver = new WebDriver(
  { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18490), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18491), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18493) },
  { viewport: { width: 1600, height: 900 }, locale: "ja-JP" },
);
const api = (p: string) => `http://localhost:${driver.ports.http}/api${p}`;
const json = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json() as Promise<any>;
};

/** メイン画面でシリーズを選んで 2D ビューアを開き、表示の中央の値の読み（状態欄）を返す。suv なら SUV を適用してから読む。 */
async function readInViewer(main: any, description: string, suv: boolean, shot: string): Promise<string> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]', { hasText: description }).first().click({ timeout: 20_000 });
  await main.waitForTimeout(2_000);
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), () => true);
  await v.setViewportSize({ width: 1400, height: 900 });
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3_000);
  if (suv) {
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-suv").click();
    await v.getByTestId("suv-apply").click({ timeout: 10_000 });
    await v.waitForTimeout(1_500);
  }
  const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await v.mouse.move(x + 7, y + 7);
  await v.mouse.move(x, y);
  await v.waitForTimeout(800);
  const text = (await v.getByTestId("status-value").first().innerText()).trim();
  await v.screenshot({ path: shot });
  await v.close();
  return text;
}

/** 説明が suffix で終わる派生シリーズのファイルを取り出して、値と単位を読む。 */
async function readSaved(study: string, suffix: string, dir: string) {
  const series = (await json(api(`/studies/${study}/series`))) as Array<{ seriesInstanceUid: string; seriesDescription: string }>;
  const derived = series.find((x) => x.seriesDescription.endsWith(suffix));
  if (!derived) return null;
  fs.mkdirSync(dir, { recursive: true });
  const instances = (await json(api(`/studies/${study}/series/${derived.seriesInstanceUid}/instances`))) as Array<{ sopInstanceUid: string }>;
  for (const [i, x] of instances.entries()) {
    const res = await fetch(api(`/instances/${x.sopInstanceUid}/file`));
    fs.writeFileSync(path.join(dir, `${String(i).padStart(3, "0")}.dcm`), Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "check-saved-values.py"), dir]).toString());
}

function checkValues(label: string, v: any, unit: string): void {
  if (!v) {
    check(false, `${label}: 派生シリーズがある`);
    return;
  }
  console.log(label, JSON.stringify(v));
  const tol = v.slope;
  check(Math.abs(v.max - 50002.5) <= tol, `${label}: 最大値が 50002.5`, v.max);
  check(Math.abs(v.min - 2.5) <= tol, `${label}: 最小値が 2.5`, v.min);
  check(Math.abs(v.center - 50002.5) <= tol, `${label}: 中央が 50002.5`, v.center);
  const got = unit === "BQML" ? v.units : v.rescaleType;
  check(got.length === 1 && got[0] === unit, `${label}: 単位は ${unit} のまま`, { units: v.units, rescaleType: v.rescaleType });
}

try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  for (const c of CASES) {
    const label = c.kind.toUpperCase();
    const dir = path.join(OUT, c.kind, "phantom");
    execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-highvalue-phantom.py"), dir, c.kind], { stdio: "ignore" });
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [dir])).imported === 20, `${label}: 合成データを取り込めた`);
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
    const studies = await json(api("/studies"));
    const study = studies[0].studyInstanceUid as string;
    const source = (await json(api(`/studies/${study}/series`)))[0];

    // ── Slicer ──
    const s = await driver.waitForNewPage(() => main.locator('button[title="Slicer"]').click(), (u) => u.includes("slicer"));
    const generate = s.getByRole("button", { name: "再構成", exact: true });
    await generate.waitFor({ timeout: 60_000 });
    await s.waitForTimeout(5_000);
    await generate.click();
    await s.getByText(/^生成:/).waitFor({ timeout: 90_000 });
    await s.waitForTimeout(2_000);
    await s.screenshot({ path: path.join(OUT, c.kind, "01-slicer.png") });
    await s.getByRole("button", { name: "保存", exact: true }).click();
    await s.getByText(/保存しました|保存に失敗|エラー/).waitFor({ timeout: 60_000 }).catch(() => undefined);
    check((await s.getByText(/保存しました/).count()) === 1, `${label} Slicer: 保存できた`);
    checkValues(`${label} Slicer`, await readSaved(study, "Reslice", path.join(OUT, c.kind, "slicer")), c.unit);
    await s.close();

    // ── Curved MPR（画像の中央を体軸方向に通る中心線を渡して開く） ──
    await main.evaluate(
      (ctx) => localStorage.setItem("graphy-curvedmpr-ctx", JSON.stringify(ctx)),
      { study: { studyInstanceUid: study }, series: source, ts: Date.now(), centerline: [[32, 32, 6], [32, 32, 30], [32, 32, 51]] },
    );
    const m = await driver.waitForNewPage(() => main.evaluate(() => void window.open(`${location.pathname}#curvedmpr`, "cmpr")), (u) => u.includes("curvedmpr"));
    const save = m.getByRole("button", { name: "DB に保存", exact: true });
    await save.waitFor({ timeout: 60_000 });
    await m.waitForTimeout(5_000);
    await m.screenshot({ path: path.join(OUT, c.kind, "02-curvedmpr.png") });
    await save.click();
    await m.getByText(/保存しました|保存に失敗/).waitFor({ timeout: 60_000 }).catch(() => undefined);
    check((await m.getByText(/保存しました/).count()) === 1, `${label} Curved MPR: 保存できた`);
    checkValues(`${label} Curved MPR`, await readSaved(study, "Curved MPR", path.join(OUT, c.kind, "curvedmpr")), c.unit);
    await m.close();

    // ── 保存したものを開き直して読む ──
    const reopened = await readInViewer(main, "Reslice", false, path.join(OUT, c.kind, "03-reopened.png"));
    check(Math.abs(parseFloat(reopened) - 50002.5) <= 1 && reopened.toLowerCase().includes(c.unit.toLowerCase()), `${label}: 開き直した値と単位が同じ`, reopened);
    if (c.kind === "pet") {
      const before = await readInViewer(main, "PHANTOM", true, path.join(OUT, c.kind, "04-suv-source.png"));
      const after = await readInViewer(main, "Reslice", true, path.join(OUT, c.kind, "05-suv-derived.png"));
      check(/SUV/i.test(before) && parseFloat(before) > 0, "PET: 元の画像で SUV が出る", before);
      check(before === after, "PET: 保存した画像でも同じ SUV", { before, after });
    }
  }
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
