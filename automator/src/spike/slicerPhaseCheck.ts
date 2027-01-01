/*
 * 実機検証: Slicer の時相の帯。時相と断面ごとに一様な値（1000*(t+1)+z）を持つ合成 4D で、
 * 切替で面の表示が時相の値どおりに変わること、再構成の結果が消えること、再生と停止を確かめる。
 *
 * 実行: cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/slicerPhaseCheck.ts
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "slicer-phase-check");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 軸位の面の中央の明るさ（面の canvas。重ねた線は SVG なので含まない）。 */
const centerGray = (s: Page) =>
  s.evaluate(`(() => { const c = document.querySelector("canvas"); return c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data[0]; })()`) as Promise<number>;
const index = (s: Page) => s.getByTestId("slicer-phase-pos").getAttribute("data-index");

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const data = path.join(OUT, "dicom");
  const python = process.env.GRAPHY_TEST_PYTHON ?? "python3";
  execFileSync(python, [path.join(AUTOMATOR_ROOT, "scripts", "make-4d-nav-phantom.py"), data, "--nt", "3", "--nz", "16"]);

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    check((await importPaths(driver.ports.http, [path.join(data, "full")])).imported === 48, "合成 4D（3 時相 × 16 枚）を取り込めた");
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await sleep(3000);
    await v.getByTestId("viewer2d-menu-view").click();
    const s = await driver.waitForNewPage(() => v.getByRole("button", { name: /^Slicer/ }).click(), (u) => u.includes("slicer"));
    await s.getByTestId("slicer-phase-bar").waitFor({ state: "visible", timeout: 60_000 }).catch(() => undefined);
    check(await s.getByTestId("slicer-phase-bar").isVisible(), "時相の帯が出る");
    await sleep(3000);

    await s.screenshot({ path: path.join(OUT, "t1.png") });
    const first = await centerGray(s);
    const saveButton = s.getByRole("button", { name: "保存", exact: true });
    await s.getByRole("button", { name: "再構成", exact: true }).click();
    await sleep(8000);
    check(await saveButton.isEnabled(), "再構成すると保存できる（対照）");

    await s.getByTestId("slicer-phase-next").click();
    await s.waitForFunction(`document.querySelector('[data-testid="slicer-phase-pos"]').dataset.index === "1"`, undefined, { timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    check((await index(s)) === "1", "次の時相へ");
    const second = await centerGray(s);
    check(second > first, "時相 2 は同じ面で明るくなる", [first, second]);
    check(!(await saveButton.isEnabled()), "前の時相の再構成の結果は保存できない");
    await s.screenshot({ path: path.join(OUT, "t2.png") });

    await s.getByTestId("slicer-phase-slider").fill("2");
    await sleep(2500);
    const third = await centerGray(s);
    check((await index(s)) === "2" && Math.abs(third - second - (second - first)) <= 2, "帯で 3 番目へ。同じ幅だけ明るくなる（窓は変わらない）", [first, second, third]);

    // 時相 3 で再構成して保存し、できた DICOM の画素値で、どの時相を切ったかを確かめる
    await s.getByRole("button", { name: "再構成", exact: true }).click();
    await sleep(8000);
    await s.screenshot({ path: path.join(OUT, "recon-t3.png") });
    await saveButton.click();
    await sleep(8000);
    const base = `http://127.0.0.1:${driver.ports.http}`;
    const studies = spawnSync(python, ["-I", "-c", "import sys,glob,os;from pydicom import dcmread;print(dcmread(sorted(glob.glob(os.path.join(sys.argv[1],'**','*.dcm'),recursive=True))[0]).StudyInstanceUID)", path.join(data, "full")], { encoding: "utf8" }).stdout.trim();
    const list = (await (await fetch(`${base}/api/studies/${studies}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string }[];
    const saved = list.find((x) => /Reslice/.test(x.seriesDescription ?? ""));
    check(!!saved, "派生シリーズができる", list.map((x) => x.seriesDescription));
    if (saved) {
      const inst = (await (await fetch(`${base}/api/studies/${studies}/series/${saved.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
      const file = path.join(OUT, "saved.dcm");
      const res = await fetch(`${base}/api/studies/${studies}/series/${saved.seriesInstanceUid}/instances/${inst[inst.length >> 1].sopInstanceUid}/file`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      const value = Number(spawnSync(python, ["-I", "-c", "import sys;from pydicom import dcmread;d=dcmread(sys.argv[1]);a=d.pixel_array;print(float(a[a.shape[0]//2,a.shape[1]//2])*float(d.get('RescaleSlope',1))+float(d.get('RescaleIntercept',0)))", file], { encoding: "utf8" }).stdout);
      check(value >= 3000 && value < 3016, "★ 保存した値は時相 3 のもの", value);
    }

    await s.getByTestId("slicer-phase-fps").fill("3");
    await s.getByTestId("slicer-phase-play").click();
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      seen.add((await index(s)) ?? "");
      await sleep(170);
    }
    await s.screenshot({ path: path.join(OUT, "play.png") });
    await s.getByTestId("slicer-phase-play").click();
    check(seen.size === 3, "再生で 3 時相を巡る", [...seen]);
    await sleep(1000);
    const stopped = Number(await index(s));
    await sleep(1000);
    check(Number(await index(s)) === stopped, "停止で止まる", stopped);
    const now = await centerGray(s);
    check(Math.abs(now - [first, second, third][stopped]) <= 1, "止まった時相と表示が一致", [now, stopped]);
    // 前の窓（データを消す前のもの）は閉じる
    await s.close();
    await v.close();

    // 時間連結（3 シリーズを時間でつないだタイル）から開く
    console.log("\n[時間連結]");
    const joined = path.join(OUT, "concat");
    execFileSync(python, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-time-concat-phantom.py"), joined]);
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, [path.join(joined, "noc")]);
    await main.reload();
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await openFirstSeriesInViewer(main, createStepRecorder());
    console.log("  2D を開く");
    const vc = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await vc.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await sleep(3000);
    const panel = vc.getByTestId("left-panel");
    const picks = panel.getByTestId("series-concat-pick");
    for (let i = 0; i < (await picks.count()); i++) {
      const tx = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
      if (/^#(11|12|13)\b/.test(tx)) { await picks.nth(i).check(); await sleep(150); }
    }
    await panel.getByTestId("series-concat-open").click();
    const dlg = vc.getByTestId("open-concat-dialog");
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    await sleep(1500);
    await dlg.getByTestId("open-concat-confirm").click();
    await vc.getByTestId("series-concat-banner").waitFor({ state: "visible", timeout: 60_000 });
    await sleep(3000);
    // つないだタイルを対象にする（2 枚とも対象だと、先頭のシリーズで開く）
    await vc.getByTitle("タイルを削除", { exact: true }).first().click().catch(() => undefined);
    await sleep(1500);
    check((await vc.getByTestId("series-viewer-root").count()) === 1, "つないだタイルだけにする", await vc.getByTestId("series-viewer-root").count());
    await sleep(500);
    await vc.getByTestId("viewer2d-menu-view").click();
    const sc = await driver.waitForNewPage(() => vc.getByRole("button", { name: /^Slicer/ }).click(), (u) => u.includes("slicer"));
    await sc.getByTestId("slicer-phase-bar").waitFor({ state: "visible", timeout: 60_000 }).catch(() => undefined);
    check(await sc.getByTestId("slicer-phase-bar").isVisible(), "時間連結でも帯が出る");
    await sc.screenshot({ path: path.join(OUT, "concat-open.png") });
    await sleep(3000);
    const g1 = await centerGray(sc);
    await sc.getByTestId("slicer-phase-slider").fill("2");
    await sleep(3000);
    const g3 = await centerGray(sc);
    check((await index(sc)) === "2" && g3 > g1, "時間連結: 3 番目のシリーズへ切り替わる", [g1, g3]);
    await sc.screenshot({ path: path.join(OUT, "concat-t3.png") });
    await sc.getByRole("button", { name: "再構成", exact: true }).click();
    await sleep(8000);
    await sc.getByRole("button", { name: "保存", exact: true }).click();
    await sleep(8000);
    const uid = spawnSync(python, ["-I", "-c", "import sys,glob,os;from pydicom import dcmread;print(dcmread(sorted(glob.glob(os.path.join(sys.argv[1],'**','*.dcm'),recursive=True))[0]).StudyInstanceUID)", path.join(joined, "noc")], { encoding: "utf8" }).stdout.trim();
    const after = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/studies/${uid}/series`)).json()) as { seriesDescription: string }[];
    await sc.screenshot({ path: path.join(OUT, "concat-saved.png") });
    const names = after.map((x) => x.seriesDescription ?? "").filter((d) => /Reslice/.test(d));
    check(names.length === 1 && /phase13/.test(names[0]), "★ 保存の参照元は、表示している 3 番目のシリーズ", names);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}

void main();
