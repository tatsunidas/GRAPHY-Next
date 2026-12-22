/**
 * プラグインの窓が開いているとき、2D ビューアのメニュー（プラグイン・解析）の項目が窓の下に隠れず、普通のクリックで押せること。
 *
 *   cd automator && DTI_PHANTOM=<make-dti-phantom.py の出力> npx tsx src/spike/pluginMenuOverlapCheck.ts
 *
 * 窓（z-index 8000）をメニューの項目の上に重ねた状態で、強制せずに（Playwright の通常のクリック＝要素が覆われていると待って失敗する）
 * 項目を押す。結果は 合格・失敗 に分けて数える。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";

const PH = process.env.DTI_PHANTOM;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PROBE_ID = "menu-probe";

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 400)}`}`); }
}

async function main(): Promise<number> {
  if (!PH || !fs.existsSync(path.join(PH, "dwi")) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】DTI_PHANTOM（ファントムのフォルダ）とプラグインの ui.js が要ります。合格ではありません。");
    return 2;
  }
  for (const [id, mk] of [[PLUGIN_ID, "copy"], [PROBE_ID, "probe"]] as const) {
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    if (mk === "copy") for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
    else {
      fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify({ id, name: "Menu probe (test only)", version: "0.0.1", engines: { graphy: ">=0.6.1" }, description: "test", author: "test", license: "UNLICENSED", contributes: ["viewer2d.menu"], ui: "ui.js", permissions: [] }));
      fs.writeFileSync(path.join(dst, "ui.js"), "export function activate() { window.__probeRan = (window.__probeRan || 0) + 1; }\nexport default { activate };\n");
    }
  }
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(PH, "dwi")]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const series = (await (await fetch(`${base}/api/studies/${((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${series[0].seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    // 窓を開く（解析メニュー → プラグイン）。
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    await win.waitFor({ state: "visible", timeout: 20_000 });
    // 窓を、メニューの項目が出る位置（メニューの下）に重ねる。
    const menu = await viewer.getByTestId("viewer2d-menu-plugins").boundingBox();
    await win.evaluate((el, b) => { const e = el as HTMLElement; e.style.left = `${Math.max(0, b.x - 40)}px`; e.style.top = `${b.y + b.height - 6}px`; }, menu ?? { x: 700, y: 40, width: 80, height: 28 });
    await viewer.waitForTimeout(300);

    await viewer.getByTestId("viewer2d-menu-plugins").click();
    const item = viewer.getByTestId(`plugin-item-${PROBE_ID}`);
    await item.waitFor({ state: "visible", timeout: 10_000 });
    const box = await item.boundingBox();
    const covered = box ? await viewer.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? !!e.closest(".graphy-plugin-window") : false; }, [box.x + box.width / 2, box.y + box.height / 2] as [number, number]) : null;
    check(box !== null && covered === false, "窓が重なる位置でも、メニューの項目の中心に最前面の要素が窓でない（項目が見えている）", { box, covered });
    if (covered) {
      // 診断: 項目の祖先のうち、重なり順の文脈を作るもの。
      const chain = await item.evaluate((el) => {
        const out: string[] = [];
        for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) {
          const c = getComputedStyle(e);
          if (c.zIndex !== "auto" || c.transform !== "none" || c.opacity !== "1" || c.isolation === "isolate" || c.position === "fixed") out.push(`${e.tagName}.${(e as HTMLElement).className?.toString().slice(0, 30)} pos=${c.position} z=${c.zIndex} tf=${c.transform !== "none"} op=${c.opacity}`);
        }
        return out;
      });
      console.log("  [診断]", JSON.stringify(chain));
    }
    let clicked = true;
    await item.click({ timeout: 5_000 }).catch(() => { clicked = false; });
    check(clicked, "強制せずに（通常のクリックで）メニューの項目を押せる");
    await viewer.waitForTimeout(1500);
    const ran = await viewer.evaluate(() => (window as unknown as { __probeRan?: number }).__probeRan ?? 0);
    check(ran >= 1, "押した項目のプラグインが実行された", ran);
    await viewer.screenshot({ path: path.join(os.tmpdir(), "menu-overlap.png") });
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
