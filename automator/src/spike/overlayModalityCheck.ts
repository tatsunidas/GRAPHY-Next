/*
 * 画像オーバーレイの「モダリティ別の設定」と「見出し」の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19620 GRAPHY_AUTOMATOR_SCP_PORT=19621 GRAPHY_AUTOMATOR_VITE_PORT=19623 \
 *          timeout 600 npx tsx src/spike/overlayModalityCheck.ts
 *        （合成データの生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 合成の同一患者の CT 検査（KVP=120・XRayTubeCurrent=250）と MR 検査（TR=500・TE=15）を使う。
 *   [0] 旧の保存（共通 1 設定）だけの状態では、CT・MR とも旧の設定で出る（移行・表示は変わらない）
 *   [1] 設定画面を実際に操作して、CT 専用（見出し kV・mA）を作る
 *   [2] CT のタイルは「kV: 120」「mA: 250」、同じウィンドウの MR のタイルは共通のまま（負例: MR に kV が出ない）
 *   [3] 専用をオフにすると CT が共通に戻り、オンに戻すと専用が復帰する（内容は保持）。開いている窓にも即時に効く
 *   [4] リセットで専用ごと初期状態に戻る
 * 画面はスクリーンショットを .results/overlay-modality-check に残す（目視用）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "overlay-modality-check");
const { check, summary } = createChecker();

interface One { studyUid: string; seriesUid: string; desc: string }
interface Truth { ct: One; mr: One }

function synth(): { dir: string; truth: Truth } {
  const dir = path.join(OUT_DIR, "synth");
  fs.rmSync(dir, { recursive: true, force: true });
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "overlayModalitySynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  return { dir, truth: JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth };
}

async function openSettingsOverlay(page: Page): Promise<void> {
  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-cat-overlay").click();
  await page.getByTestId("overlay-target").waitFor({ state: "visible", timeout: 10_000 });
}
async function closeSettings(page: Page): Promise<void> {
  await page.getByTestId("dialog-close-button").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "hidden", timeout: 5_000 });
}
/** 2D ビューアは 1 つのウィンドウにシリーズをタイルで並べる（開いた順に 0, 1, …）。タイルごとの左上の文字。 */
async function tlText(v: Page, tile: number): Promise<string> {
  return (await v.getByTestId("corner-text-tl").nth(tile).innerText()).trim();
}
async function waitTl(v: Page, tile: number, pred: (t: string) => boolean): Promise<string> {
  const end = Date.now() + 10_000;
  let t = await tlText(v, tile);
  while (!pred(t) && Date.now() < end) {
    await v.waitForTimeout(200);
    t = await tlText(v, tile);
  }
  return t;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { dir, truth } = synth();
  const driver = new DesktopDriver();
  const sizes = new Set<string>();
  const shot = async (p: Page, name: string) => {
    const buf = await p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    sizes.add(`${p === driver.page ? "main" : "viewer"}:${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`);
  };

  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate(() => {
      localStorage.removeItem("graphy.overlayConfig.v2");
      // 旧の保存（共通 1 設定）だけ: 左上に StudyDescription を出す
      localStorage.setItem("graphy.overlayConfig", JSON.stringify({
        topLeft: [{ tag: "00081030", keyword: "StudyDescription", vr: "LO" }], topRight: [], bottomLeft: [], bottomRight: [],
      }));
    });
    for (const k of ["ct", "mr"] as const) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, k)]);
      check(imp.imported === 4, `合成 ${k.toUpperCase()} を 4 枚取り込めた`, imp);
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${truth.ct.studyUid}"]`).waitFor({ state: "visible", timeout: 20_000 });

    // CT=タイル 0、MR=タイル 1（同じウィンドウに並ぶ＝同じ画面で別々の設定が効くことも見る）
    const CTT = 0, MRT = 1;
    const open = async (one: One): Promise<Page> => {
      await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
      await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v.getByTestId("corner-text-tl").first().waitFor({ state: "visible", timeout: 30_000 });
      return v;
    };

    console.log("\n[0] 旧の保存だけ（移行・表示は変わらない）");
    const vct = await open(truth.ct);
    const t0 = await tlText(vct, CTT);
    check(t0 === truth.ct.desc, `CT の左上は旧の設定どおり「${truth.ct.desc}」だけ`, t0);
    await shot(vct, "00-legacy-ct");
    const vmr = await open(truth.mr);
    check(vmr === vct, "CT と MR は同じ 2D ビューアのウィンドウにタイルで並ぶ");
    check((await vct.getByTestId("corner-text-tl").count()) === 2, "左上の文字のタイルが 2 つ（CT・MR）");
    const t0m = await tlText(vct, MRT);
    check(t0m === truth.mr.desc, `MR の左上も旧の設定どおり「${truth.mr.desc}」だけ`, t0m);
    check((await page.evaluate(() => localStorage.getItem("graphy.overlayConfig.v2"))) === null, "旧の保存だけでは新しい鍵を書かない");

    console.log("\n[1] 設定画面で CT 専用を作る（実際に操作）");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-target").selectOption("CT");
    check(await page.getByTestId("overlay-tag-topLeft-0").evaluate((e) => (e as HTMLInputElement).readOnly), "専用をオンにする前は共通を読み取り専用で見せる");
    await page.getByTestId("overlay-modality-enable").check();
    await page.getByTestId("overlay-tag-topLeft-0").fill("0018,0060");
    await page.getByTestId("overlay-label-topLeft-0").fill("kV");
    await page.getByTestId("overlay-tag-topLeft-1").fill("00181151");
    await page.getByTestId("overlay-label-topLeft-1").fill("mA");
    await page.waitForTimeout(500);
    await shot(page, "01-settings-ct");
    // 見出し欄を足しても 4 隅の欄がダイアログからはみ出さない（右の隅が切れる・横スクロールが出る不具合の再発防止）
    const fit = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="overlay-tag-bottomRight-0"]')?.closest("div[style]")?.parentElement?.getBoundingClientRect();
      const dlg = document.querySelector('[data-testid="settings-dialog"]')?.getBoundingClientRect();
      const scroller = document.querySelector('[data-testid="overlay-target"]')?.closest("div[style*='overflow']") as HTMLElement | null;
      return { right: box?.right ?? -1, dlgRight: dlg?.right ?? -1, hScroll: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : null };
    });
    check(fit.right > 0 && fit.right <= fit.dlgRight && fit.hScroll !== true, "右下の隅の枠がダイアログの内側に収まり、横スクロールが出ない", fit);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("graphy.overlayConfig.v2") ?? "null"));
    check(saved?.enabled?.CT === true && saved?.byModality?.CT?.topLeft?.[0]?.label === "kV", "保存に CT 専用と見出し kV が入った", saved);
    check(saved?.default?.topLeft?.[0]?.tag === "00081030", "共通（旧の設定）は変わらない", saved?.default?.topLeft?.[0]);
    await closeSettings(page);

    console.log("\n[2] CT は専用、MR は共通（開いている窓にも即時に効く）");
    const t2 = await waitTl(vct, CTT, (t) => t.includes("kV: 120"));
    check(t2 === "kV: 120\nmA: 250", "CT の左上が「kV: 120」「mA: 250」（この 2 行だけ）", t2);
    await shot(vct, "02-ct-dedicated");
    const t2m = await tlText(vct, MRT);
    check(t2m === truth.mr.desc && !t2m.includes("kV"), "MR は共通のまま（kV が出ない＝負例）", t2m);
    await shot(vct, "02-ct-and-mr-tiles");

    console.log("\n[3] 専用をオフ→共通に戻る／オンに戻すと専用が復帰（内容は保持）");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-target").selectOption("CT");
    await page.getByTestId("overlay-modality-enable").uncheck();
    await page.waitForTimeout(300);
    const t3 = await waitTl(vct, CTT, (t) => t === truth.ct.desc);
    check(t3 === truth.ct.desc, "オフにすると CT が共通（StudyDescription）に戻る", t3);
    check((await page.getByTestId("overlay-label-topLeft-0").inputValue()) === "", "オフ中は共通の内容を読み取り専用で見せる（見出しは空）");
    await page.getByTestId("overlay-modality-enable").check();
    const t3b = await waitTl(vct, CTT, (t) => t.includes("kV: 120"));
    check(t3b === "kV: 120\nmA: 250", "オンに戻すと専用が復帰（見出し・項目が保持されていた）", t3b);
    await closeSettings(page);

    console.log("\n[4] リセットで専用ごと初期状態");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-reset").click();
    await page.waitForTimeout(300);
    const gone = await page.evaluate(() => [localStorage.getItem("graphy.overlayConfig.v2"), localStorage.getItem("graphy.overlayConfig")]);
    check(gone[0] === null && gone[1] === null, "新旧の保存がどちらも消えた", gone);
    await closeSettings(page);
    const t4 = await waitTl(vct, CTT, (t) => t.includes("OVL"));
    check(t4.includes("OVL SYNTH") && !t4.includes("kV"), "CT の左上が既定（患者名など）に戻った", t4);
    await shot(vct, "04-reset-ct");
    check((await tlText(vct, MRT)).includes("OVL SYNTH") && !(await tlText(vct, MRT)).includes("kV"), "MR のタイルも既定（患者名など）", await tlText(vct, MRT));
    await vct.close({ runBeforeUnload: true });
    // 撮影一式の画像の大きさ（窓ごとに 1 種類であること。途中でモニター構成が変わると 2 倍の画像が混ざる）
    for (const w of ["main", "viewer"]) {
      const n = [...sizes].filter((x) => x.startsWith(w + ":")).length;
      check(n === 1, `${w} の撮影の大きさが一定`, [...sizes]);
    }
  } finally {
    await driver.stop();
  }
  process.exitCode = summary() === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
