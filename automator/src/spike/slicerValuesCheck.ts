/*
 * Slicer で作った断面が、元の画像の値（16bit を超える値・小数）のまま保存されるかを確かめるスパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/slicerValuesCheck.ts
 *
 * 合成 PET（`scripts/make-highvalue-pet-phantom.py`）の中央は 50002.5 Bq/mL、周囲は 2.5 Bq/mL。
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

const OUT = process.env.SLICER_VALUES_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "slicer-values-check");
fs.rmSync(OUT, { recursive: true, force: true });
const CASE = path.join(OUT, "phantom");
const SAVED = path.join(OUT, "saved");
fs.mkdirSync(SAVED, { recursive: true });
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-highvalue-pet-phantom.py"), CASE], { stdio: "ignore" });
const { check, summary } = createChecker();

const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const driver = new WebDriver(
  { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18490), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18491), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18493) },
  { viewport: { width: 1600, height: 900 }, locale: "ja-JP" },
);
try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  check((await importPaths(driver.ports.http, [CASE])).imported === 20, "合成 PET を取り込めた");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });

  const s = await driver.waitForNewPage(() => main.locator('button[title="Slicer"]').click(), (u) => u.includes("slicer"));
  const generate = s.getByRole("button", { name: "再構成", exact: true });
  await generate.waitFor({ timeout: 60_000 });
  await s.waitForTimeout(5_000);
  await generate.click();
  await s.getByText(/^生成:/).waitFor({ timeout: 90_000 });
  await s.waitForTimeout(2_000);
  await s.screenshot({ path: path.join(OUT, "01-slicer.png") });
  await s.getByRole("button", { name: "保存", exact: true }).click();
  await s.getByText(/保存しました|保存に失敗|エラー/).waitFor({ timeout: 60_000 }).catch(() => undefined);
  await s.screenshot({ path: path.join(OUT, "02-saved.png") });
  check((await s.getByText(/保存しました/).count()) === 1, "保存できた", await s.locator("body").innerText().then((x) => x.slice(-400)));

  const api = `http://localhost:${driver.ports.http}/api`;
  const json = async (url: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json() as Promise<any>;
  };
  const studies = await json(`${api}/studies`);
  const study = studies[0].studyInstanceUid;
  const series = (await json(`${api}/studies/${study}/series`)) as Array<{ seriesInstanceUid: string; seriesDescription: string }>;
  const derived = series.find((x) => x.seriesDescription.endsWith("Reslice"));
  check(!!derived, "派生シリーズが増えた", series.map((x) => x.seriesDescription));
  const instances = (await json(`${api}/studies/${study}/series/${derived!.seriesInstanceUid}/instances`)) as Array<{ sopInstanceUid: string }>;
  for (const [i, x] of instances.entries()) {
    const res = await fetch(`${api}/instances/${x.sopInstanceUid}/file`);
    fs.writeFileSync(path.join(SAVED, `${String(i).padStart(3, "0")}.dcm`), Buffer.from(await res.arrayBuffer()));
  }
  const v = JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "check-saved-values.py"), SAVED]).toString());
  console.log(JSON.stringify(v));
  const tol = v.slope;
  check(Math.abs(v.max - 50002.5) <= tol, "保存した最大値が 50002.5 Bq/mL", v.max);
  check(Math.abs(v.min - 2.5) <= tol, "保存した最小値が 2.5 Bq/mL（負の値に化けていない）", v.min);
  check(Math.abs(v.center - 50002.5) <= tol, "断面の中央が 50002.5 Bq/mL", v.center);
  check(v.units.length === 1 && v.units[0] === "BQML", "単位は BQML のまま", v.units);
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
