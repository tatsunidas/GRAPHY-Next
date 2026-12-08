/*
 * 校正（%ID/cc）した PET から、プラグインが派生シリーズを保存するときの単位を実アプリで確かめる。
 *
 * 実行:  cd automator && timeout 600 npx tsx src/spike/derivedUnitsCheck.ts
 *
 * 保存したファイルは API で取り出し、元の Bq/mL と pydicom で突き合わせる。
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "derived-units-check");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PH = path.join(OUT, "pt");
const python = (code: string, args: string[]) => execFileSync("python3", ["-c", code, ...args]).toString();
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-pet-suv-phantom.py"), PH]);
// 体重を足す（backend は体重の無い PT の派生を保存しない）
python(`
import glob,sys,pydicom
for p in glob.glob(sys.argv[1]+"/*.dcm"):
    d=pydicom.dcmread(p); d.PatientWeight=70; d.save_as(p)
`, [PH]);

const PLUGIN = "derived-units-check";
const PLUGIN_DIR = path.join(AUTOMATOR_ROOT, ".results", "run-data", "web", "plugins", PLUGIN);
fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN), PLUGIN_DIR, { recursive: true });

const { check, summary } = createChecker();
const driver = new WebDriver({ http: 18590, scp: 18591, vite: 18593 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
const base = () => `http://127.0.0.1:${driver.ports.http}`;
const api = async <T>(p: string): Promise<T> => {
  const res = await fetch(base() + p);
  if (!res.ok) throw new Error(`${res.status} ${p}`);
  return (await res.json()) as T;
};

interface Result { ok: boolean; error?: string; seriesInstanceUid?: string; readUnit: string; max?: number }

async function run(v: Page, mode: string): Promise<Result> {
  await v.evaluate((m) => { Object.assign(window, { __unitsMode: m, __unitsResult: undefined }); }, mode);
  await v.getByTestId("viewer2d-menu-plugins").click();
  await v.getByTestId(`plugin-item-${PLUGIN}`).click();
  const confirm = v.getByTestId("plugin-save-confirm-button");
  await v.waitForFunction(() => (window as any).__unitsResult || document.querySelector('[data-testid="plugin-save-confirm-button"]'), null, { timeout: 30_000 });
  if (await confirm.count()) await confirm.click();
  await v.waitForFunction(() => (window as any).__unitsResult, null, { timeout: 60_000 });
  return v.evaluate(() => (window as any).__unitsResult as Result);
}

/** 保存したシリーズ（1 枚）と、元の 11 枚目（球の中心）の値を比べる。 */
async function stored(study: string, series: string) {
  const [inst] = await api<Array<{ sopInstanceUid: string }>>(`/api/studies/${study}/series/${series}/instances`);
  const res = await fetch(`${base()}/api/studies/${study}/series/${series}/instances/${inst.sopInstanceUid}/file`);
  if (!res.ok) throw new Error(`file ${res.status}`);
  const file = path.join(OUT, `${series}.dcm`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return JSON.parse(python(`
import json,sys,pydicom,numpy as np
d=pydicom.dcmread(sys.argv[1]); s=pydicom.dcmread(sys.argv[2])
v=d.pixel_array*float(d.RescaleSlope)+float(d.RescaleIntercept)
o=s.pixel_array*float(s.RescaleSlope)+float(s.RescaleIntercept)
ratio=v[o>0]/o[o>0]
print(json.dumps({"units":str(d.Units),"type":str(d.get("RescaleType","")),"ratioMin":float(ratio.min()),"ratioMax":float(ratio.max()),"max":float(v.max())}))
`, [file, path.join(PH, "pt_10.dcm")])) as { units: string; type: string; ratioMin: number; ratioMax: number; max: number };
}

try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  check((await importPaths(driver.ports.http, [PH])).imported === 21, "取り込み");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  const study = (await api<Array<{ studyInstanceUid: string }>>("/api/studies"))[0].studyInstanceUid;
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.locator('input[type="range"][max="20"]').fill("10");
  await v.waitForTimeout(3_000);

  // 校正なし: 単位なしで保存でき、Bq/mL のまま
  const plain = await run(v, "none");
  check(plain.ok, "校正なし・unit なしは保存できる", plain);
  const a = await stored(study, plain.seriesInstanceUid!);
  check(a.units === "BQML" && Math.abs(a.ratioMin - 1) < 1e-6 && Math.abs(a.ratioMax - 1) < 1e-6, "校正なし: 値は元と同じ", a);

  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-suv").click();
  await v.getByTestId("suv-type").selectOption("pid");
  await v.getByTestId("suv-apply").click();
  await v.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
  await v.waitForTimeout(1_500);

  const refused = await run(v, "none");
  check(!refused.ok && /unit/.test(refused.error ?? "") && refused.readUnit === "%ID/cc", "校正中・unit なしは理由つきで拒否", refused);

  const same = await run(v, "same");
  check(same.ok, "校正中・同じ単位は保存できる", same);
  const b = await stored(study, same.seriesInstanceUid!);
  check(b.units === "BQML" && Math.abs(b.ratioMin - 1) < 0.01 && Math.abs(b.ratioMax - 1) < 0.01 && Math.abs(b.max - 2000) < 1, "同じ単位: Bq/mL に戻って保存", b);

  const other = await run(v, "other");
  check(other.ok, "別の単位は保存できる", other);
  const c = await stored(study, other.seriesInstanceUid!);
  check(c.units === "NONE" && c.type === "Gy" && c.max < 1, "別の単位: 値はそのまま、Units=NONE", c);
  await v.close();

  // Gy で保存したシリーズ（Units=NONE）には SUV 校正を掛けられない
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]', { hasText: "units other" }).first().click({ timeout: 20_000 });
  const g = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await g.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await g.waitForTimeout(3_000);
  await g.getByTestId("viewer2d-menu-image").click();
  await g.getByTestId("menu-suv").click();
  const dialog = g.getByTestId("suv-dialog");
  await dialog.waitFor({ state: "visible", timeout: 10_000 });
  for (const type of ["bw", "pid"]) {
    await g.getByTestId("suv-type").selectOption(type);
    await g.getByTestId("suv-apply").click();
    await g.waitForTimeout(800);
    check((await dialog.isVisible()) && /Bq\/mL.*計算できません/.test(await dialog.innerText()), `Gy のシリーズに ${type} は理由を出して適用しない`, await dialog.innerText().catch(() => "closed"));
  }
  await g.screenshot({ path: path.join(OUT, "gy-suv.png") });
  await g.close();

  // Units が CNTS（装置の係数あり）と GML（SUV 化済み）。元の値の最大は 2000
  for (const [units, expected] of [["CNTS", 2000 * 0.0005], ["GML", 2000], ["CPS", 2000]] as const) {
    const dir = path.join(OUT, units);
    python(`
import glob,os,sys,pydicom
from pydicom.uid import generate_uid
st,se=generate_uid(),generate_uid(); os.makedirs(sys.argv[2])
for p in glob.glob(sys.argv[1]+"/*.dcm"):
    d=pydicom.dcmread(p); d.Units=sys.argv[3]; d.StudyInstanceUID,d.SeriesInstanceUID=st,se
    d.SOPInstanceUID=d.file_meta.MediaStorageSOPInstanceUID=generate_uid()
    if sys.argv[3]=="CNTS":
        d.add_new(0x70530010,"LO","Philips PET Private Group"); d.add_new(0x70531000,"DS","0.0005")
    d.save_as(os.path.join(sys.argv[2],os.path.basename(p)))
`, [PH, dir, units]);
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [dir])).imported === 21, `取り込み ${units}`);
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
    const p = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    await p.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    await p.locator('input[type="range"][max="20"]').fill("10");
    await p.waitForTimeout(2_000);
    await p.getByTestId("viewer2d-menu-image").click();
    await p.getByTestId("menu-suv").click();
    if (units === "GML") {
      // SUV 化済み: 再計算させない（値はそのまま）
      check(await p.getByTestId("suv-apply").isDisabled(), "GML: 適用が押せない（SUV 化済み）");
      await p.screenshot({ path: path.join(OUT, "gml-locked.png") });
      await p.getByTestId("suv-dialog").getByRole("button", { name: /キャンセル/ }).click();
    } else if (units === "CPS") {
      // 放射能濃度でない単位: 理由を出して適用しない（値はそのまま）
      await p.getByTestId("suv-type").selectOption("bw");
      await p.getByTestId("suv-apply").click();
      await p.waitForTimeout(1_500);
      const text = await p.getByTestId("suv-dialog").innerText();
      check(/CNTS/.test(text) && /計算できません/.test(text), "CPS: 理由を出して適用しない", text.slice(0, 300));
      await p.screenshot({ path: path.join(OUT, "cps-refused.png") });
      await p.getByTestId("suv-dialog").getByRole("button", { name: /キャンセル/ }).click();
    } else {
      await p.getByTestId("suv-type").selectOption("bw");
      await p.getByTestId("suv-apply").click();
      await p.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
    }
    await p.waitForTimeout(1_500);
    const read = await run(p, "read");
    check((units !== "CNTS" || read.readUnit === "SUVbw") && Math.abs(read.max! - expected) < expected * 1e-3, `${units}: 画面の値の最大は ${expected}`, read);
    await p.close();
  }
} finally {
  const failed = summary();
  await driver.stop();
  fs.rmSync(PLUGIN_DIR, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}
