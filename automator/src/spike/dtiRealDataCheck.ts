/*
 * DTI プラグイン（vis-tractography）: 実機の装置が出した DTI の DICOM（1 シリーズに全ボリューム）を、実アプリに既定のまま通す。
 * 真値は無いので、見るのは (1) 入力の仕分け（b0・方向つき・方向なしの本数）が期待どおりか、(2) 計算が通るか、
 * (3) 保存した FA・MD・AD・RD を取り出せるか（値は、取り出したファイルを別の実装の計算と突き合わせる）。
 * 方向色は数枚のスライスを撮り、解剖と合うかを目で見る。患者情報を含み得るデータなので、撮った画像と保存物はリポジトリに入れない。
 *
 * 実行:  cd automator && DTI_REAL=<DICOM のフォルダ> DTI_REAL_EXPECT=<b0,方向つき,方向なし> npx tsx src/spike/dtiRealDataCheck.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { createChecker } from "./computeSpikeShared.js";


const { check, summary } = createChecker();
const TAG = process.env.DTI_TAG ?? "real";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-plugin-check", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const SRC = process.env.DTI_REAL;
const EXPECT = (process.env.DTI_REAL_EXPECT ?? "").split(",").map(Number);
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || EXPECT.length !== 3 || EXPECT.some((x) => !Number.isFinite(x)) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（DTI_REAL / DTI_REAL_EXPECT / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  const [eB0, eDir, eNone] = EXPECT;
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const userData = path.join(DESKTOP_RUN_DATA_DIR, "electron-user-data");
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [SRC]);
    check(imp.failed === 0 && imp.imported > 0, "（前提）取り込めた", imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studyUid = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances?: number; seriesNumber?: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const srcUid = (await listSeries())[0].seriesInstanceUid;
    const layout = (await (await fetch(`${base}/api/studies/${studyUid}/series/${srcUid}/layout`)).json()) as { nZ: number; nC: number; nT: number };
    const nz = layout.nZ, nVol = layout.nC * layout.nT;
    console.log(`  並び: Z ${nz}・C ${layout.nC}・T ${layout.nT}`);
    check(nVol === eB0 + eDir + eNone, `（前提）本体がボリュームを ${eB0 + eDir + eNone} 本に分ける`, layout);

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    await viewer.waitForTimeout(1000);
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });

    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    await t("run").waitFor({ state: "visible", timeout: 15_000 });
    await t("add-current").click();
    await viewer.waitForFunction((n) => document.querySelectorAll('.graphy-plugin-window [data-testid="input-row"]').length === n, nVol, { timeout: 180_000 });
    const sum = (await t("input-summary").textContent()) ?? "";
    console.log(`  入力の要約: ${sum}`);
    const m1 = /b0 (\d+) 本・方向つき (\d+) 本/.exec(sum);
    const m2 = /方向なしの b > 0（合成像など）(\d+) 本/.exec(sum);
    check(!!m1 && Number(m1[1]) === eB0 && Number(m1[2]) === eDir, `🔴 既定で b0 ${eB0} 本・方向つき ${eDir} 本を使う`, sum);
    check((m2 ? Number(m2[1]) : 0) === eNone, `🔴 方向なしの b > 0 は ${eNone} 本で、既定では使わない`, sum);
    check(!/読めない/.test(sum), "読めないボリュームは無い", sum);
    await viewer.waitForFunction(() => !(document.querySelector('.graphy-plugin-window [data-testid="run"]') as HTMLButtonElement).disabled, undefined, { timeout: 20_000 });

    const t0 = Date.now();
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 600_000 });
    const status = ((await t("status-box").innerText()) ?? "").replace(/\n+/g, " / ");
    console.log(`  status（${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${status}`);
    check((await t("msg-err").count()) === 0, "🔴 計算が通る", status);
    await viewer.waitForTimeout(3000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-computed.png") });
    for (const f of (process.env.DTI_REAL_SLICES ?? "0.35,0.5,0.65").split(",").map(Number)) {
      const k = Math.round(f * (nz - 1));
      await viewer.evaluate((v) => {
        const s = document.querySelector('.graphy-plugin-window [data-testid="dir-slice"]') as HTMLInputElement;
        s.value = String(v);
        s.dispatchEvent(new Event("input"));
      }, k);
      await t("dir-view").scrollIntoViewIfNeeded();
      await viewer.waitForTimeout(600);
      await t("dir-view").screenshot({ path: path.join(OUT_DIR, `2-direction-z${String(k).padStart(2, "0")}.png`) });
    }

    // ---- 全脳の追跡（条件は既定のまま）と 3D 表示
    const heap = () => viewer.evaluate(() => Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN) / 1048576));
    const heap0 = await heap();
    await t("track").scrollIntoViewIfNeeded();
    const tT = Date.now();
    await t("track").click();
    await viewer.waitForFunction(() => /追跡しました|追跡できません/.test(document.querySelector('.graphy-plugin-window [data-testid="track-status"]')?.textContent ?? ""), undefined, { timeout: 900_000 });
    const ts = (await t("track-status").textContent()) ?? "";
    console.log(`  track-status（押してから ${((Date.now() - tT) / 1000).toFixed(1)} 秒）: ${ts}`);
    console.log(`  JS ヒープ: 追跡の前 ${heap0} MB → 後 ${await heap()} MB`);
    const mt = /種 (\d+) 個 → 線 (\d+) 本/.exec(ts);
    check(!!mt && Number(mt[2]) > 0, "🔴 全脳の追跡が通り、線が出る", ts);
    await t("view3d-box").scrollIntoViewIfNeeded();
    await viewer.waitForTimeout(800);
    check(await t("view3d-box").isVisible(), "3D 表示が出る");
    const sel = (await t("sel-summary").textContent()) ?? "";
    console.log(`  ${sel}`);
    const ms3 = /全 (\d+) 本のうち、条件に合う線 (\d+) 本。3D に描いた線 (\d+) 本/.exec(sel);
    check(!!ms3 && !!mt && Number(ms3[1]) === Number(mt[2]) && Number(ms3[2]) === Number(mt[2]) && Number(ms3[3]) > 0, "全部の線が条件に合い、3D に描かれる（間引きの有無は表示どおり）", sel);
    for (const name of ["front", "left", "top"]) {
      await t(`view-${name}`).click();
      await viewer.waitForTimeout(600);
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, `3-3d-${name}.png`) });
    }
    // 長い線だけ（80 mm 以上）と、断面なし
    await t("slice-axis").selectOption("none");
    await t("sel-min").fill("80");
    await t("sel-min").press("Tab");
    await viewer.waitForTimeout(800);
    console.log(`  80 mm 以上: ${(await t("sel-summary").textContent()) ?? ""}`);
    for (const name of ["front", "left", "top"]) {
      await t(`view-${name}`).click();
      await viewer.waitForTimeout(600);
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, `4-3d-long-${name}.png`) });
    }
    await t("sel-min").fill("");
    await t("sel-min").press("Tab");
    await t("slice-axis").selectOption("2");
    await viewer.screenshot({ path: path.join(OUT_DIR, "5-window.png") });

    console.log("\n線維束をファイルに保存して、読み直す（大きさと所要時間を測る）");
    if (mt) {
      const lines = Number(mt[2]);
      const dir = path.join(OUT_DIR, "tracts");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const fileStatus = async () => (await t("tract-file-status").textContent()) ?? "";
      const waitFile = (before: string) => viewer.waitForFunction((b) => {
        const e = document.querySelector('.graphy-plugin-window [data-testid="tract-file-status"]');
        return !!e && e.textContent !== b && e.textContent !== "" && (document.querySelector('.graphy-plugin-window [data-testid="progress"]') as HTMLElement).hidden;
      }, before, { timeout: 300_000 });
      const frontImage = async () => {
        await t("slice-axis").selectOption("none");
        await t("view-front").click();
        await viewer.waitForTimeout(800);
        return viewer.evaluate(() => (document.querySelector('.graphy-plugin-window [data-testid="view3d"]') as HTMLCanvasElement).toDataURL());
      };
      const front = await frontImage();
      const sizes: Record<string, number> = {};
      for (const format of ["tck", "vtk"] as const) {
        const dest = path.join(dir, `all.${format}`);
        await driver.app.evaluate(({ dialog }, p) => {
          dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as unknown as typeof dialog.showSaveDialog;
        }, dest);
        await t("tract-save-format").selectOption(format);
        await t("tract-save").scrollIntoViewIfNeeded();
        const before = await fileStatus();
        const t0 = Date.now();
        await t("tract-save").click();
        await waitFile(before);
        const text = await fileStatus();
        sizes[format] = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
        console.log(`  保存（${format}、${((Date.now() - t0) / 1000).toFixed(1)} 秒、${(sizes[format] / 1048576).toFixed(1)} MB）: ${text}`);
        check(text === `保存しました（${lines} 本、all.${format}）。` && sizes[format] > 0, `🔴 全部の線 ${lines} 本を ${format} で保存できた`, text);
      }
      const tck = path.join(dir, "all.tck");
      const head = fs.readFileSync(tck).subarray(0, 2000).toString("latin1");
      const off = Number(/file: \. (\d+)/.exec(head)?.[1] ?? NaN);
      const points = (sizes.tck - off) / 12 - lines - 1;
      console.log(`  点の数（tck の大きさから）: ${points}（1 本あたり平均 ${(points / lines).toFixed(1)} 点）`);
      check(Number.isInteger(points) && points > 0 && !/PatientName|PatientID|\d\.\d+\.\d+\.\d+\.\d+/.test(head), "tck の大きさが本数・点数と整合し、ヘッダーに患者情報・UID らしい文字列が無い", head.slice(0, head.indexOf("END")));
      const before = await fileStatus();
      const t0 = Date.now();
      await t("tract-load").setInputFiles(tck);
      await t("tract-replace").waitFor({ state: "visible", timeout: 10_000 });
      await t("tract-replace-ok").click();
      await waitFile(before);
      const loaded = await fileStatus();
      console.log(`  読み込み（${((Date.now() - t0) / 1000).toFixed(1)} 秒）: ${loaded}`);
      const ml = /線 (\d+) 本、長さは中央 ([\d.]+) mm・最大 ([\d.]+) mm。 線はすべて、計算した画像の範囲の中にあります。/.exec(loaded);
      const mm = /長さは中央 ([\d.]+) mm、最大 ([\d.]+) mm/.exec(ts);
      check(!!ml && !!mm && Number(ml[1]) === lines && ml[2] === mm[1] && ml[3] === mm[2], `🔴 読み直すと、線 ${lines} 本・長さの中央と最大が追跡の結果と同じで、すべて画像の範囲の中`, loaded);
      await t("view3d-box").scrollIntoViewIfNeeded();
      const again = await frontImage();
      await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "6-3d-reloaded-front.png") });
      check(again === front, "🔴 読み直した線の 3D 表示（前から・断面なし）が、保存前の画像と画素まで同じ", { same: again === front });
      await t("slice-axis").selectOption("2");

      // 大きなファイル（プラグインの上限に近い点数）で、読み込みと保存の経路が通るか。DTI_BIG_TCK に tck を渡したときだけ。
      const big = process.env.DTI_BIG_TCK;
      if (big && fs.existsSync(big)) {
        const heapMb = () => viewer.evaluate(() => Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1048576));
        console.log(`\n大きなファイル（${(fs.statSync(big).size / 1048576).toFixed(0)} MB）: 読み込み → 保存。JS ヒープ ${await heapMb()} MB`);
        let b0 = await fileStatus();
        let t1 = Date.now();
        await t("tract-load").setInputFiles(big);
        await t("tract-replace").waitFor({ state: "visible", timeout: 60_000 });
        await t("tract-replace-ok").click();
        await waitFile(b0);
        const bigLoaded = await fileStatus();
        console.log(`  読み込み（${((Date.now() - t1) / 1000).toFixed(1)} 秒、JS ヒープ ${await heapMb()} MB）: ${bigLoaded.slice(0, 200)}`);
        console.log(`  ${(await t("sel-summary").textContent()) ?? ""}`);
        const mb = /線 (\d+) 本/.exec(bigLoaded);
        check(/^読み込みました/.test(bigLoaded) && !!mb, "大きなファイルを読み込める", bigLoaded.slice(0, 200));
        await t("view3d-box").scrollIntoViewIfNeeded();
        await viewer.waitForTimeout(1500);
        await t("view3d-box").screenshot({ path: path.join(OUT_DIR, "7-3d-big.png") });
        const dest = path.join(dir, "big-out.tck");
        await driver.app.evaluate(({ dialog }, p) => {
          dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as unknown as typeof dialog.showSaveDialog;
        }, dest);
        await t("tract-save-format").selectOption("tck");
        await t("tract-save").scrollIntoViewIfNeeded();
        b0 = await fileStatus();
        t1 = Date.now();
        await t("tract-save").click();
        await waitFile(b0);
        const bigSaved = await fileStatus();
        const outSize = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
        console.log(`  保存（${((Date.now() - t1) / 1000).toFixed(1)} 秒、${(outSize / 1048576).toFixed(0)} MB、JS ヒープ ${await heapMb()} MB）: ${bigSaved}`);
        const dataBytes = (f: string) => { const fd = fs.openSync(f, "r"); const h = Buffer.alloc(2000); fs.readSync(fd, h, 0, 2000, 0); fs.closeSync(fd); return fs.statSync(f).size - Number(/file: \. (\d+)/.exec(h.toString("latin1"))![1]); };
        check(!!mb && bigSaved === `保存しました（${mb[1]} 本、big-out.tck）。` && outSize > 0 && dataBytes(dest) === dataBytes(big), "🔴 大きなファイルを保存でき、データ部の大きさが読み込んだファイルと同じ", { bigSaved, out: outSize && dataBytes(dest), in: dataBytes(big) });
        if (fs.existsSync(dest)) fs.rmSync(dest);
      }
    }

    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    await t("save").scrollIntoViewIfNeeded();
    await t("save").click();
    for (let i = 0; i < 600; i++) {
      const text = (await t("status-box").innerText().catch(() => "")) ?? "";
      if ((await t("progress").isHidden()) && /保存しました|保存できません|キャンセル|保存しません/.test(text)) break;
      const btn = viewer.getByTestId("plugin-save-confirm-button");
      if (await btn.isVisible().catch(() => false)) await btn.click();
      await viewer.waitForTimeout(300);
    }
    const saveText = ((await t("status-box").innerText()) ?? "").replace(/\n+/g, " / ");
    console.log(`  保存: ${saveText}`);
    const ms = /保存しました（FA (\d+) 枚、MD (\d+) 枚、AD (\d+) 枚、RD (\d+) 枚）/.exec(saveText);
    check(!!ms && ms.slice(1).every((x) => Number(x) === nz), `🔴 4 本を保存できた（各 ${nz} 枚）`, saveText);
    let added: SeriesDto[] = [];
    for (let i = 0; i < 60; i++) {
      added = (await listSeries()).filter((x) => !before.has(x.seriesInstanceUid));
      if (added.length === 4 && added.every((x) => x.numberOfInstances === nz)) break;
      await viewer.waitForTimeout(500);
    }
    check(added.length === 4, "派生シリーズが 4 本増える", added.map((a) => `${a.seriesNumber} ${a.seriesDescription} ${a.numberOfInstances}`));
    for (const a of added) {
      const dir = path.join(OUT_DIR, "saved", (a.seriesDescription ?? a.seriesInstanceUid).replace(/[^\w.-]+/g, "_"));
      fs.mkdirSync(dir, { recursive: true });
      const sops = (await (await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances`)).json()) as { sopInstanceUid: string }[];
      for (const [i, o] of sops.entries()) {
        const r = await fetch(`${base}/api/studies/${studyUid}/series/${a.seriesInstanceUid}/instances/${o.sopInstanceUid}/file`);
        fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(3, "0")}.dcm`), Buffer.from(await r.arrayBuffer()));
      }
    }
    console.log(`  出力先: ${OUT_DIR}`);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  return summary();
}

main().then((n) => process.exit(n)).catch((e) => { console.error(e); process.exit(1); });
