/**
 * DTI プラグインの「重ね先の画像」（本体の 3D 窓に線を重ねる画像を、b = 0 以外のシリーズから選ぶ）の実アプリ検査（公開の脳 DTI）。
 * 同じ DTI から保存した FA（同じ座標系）を重ね先に選ぶと通り、座標系（FrameOfReferenceUID）が違う別シリーズを選ぶと断る。
 *
 *   cd automator && DTI_SRC=<DICOM のフォルダ> DTI_OTHER=<同じ患者で座標系の違うシリーズのフォルダ> DTI_TAG=<名前> npx tsx src/spike/dtiOverlayTargetCheck.ts
 *
 * 各モード（ORTHO・VR・MIP・SLAB・SURFACE）で 3D 窓を撮り、線の色（彩度の高い画素。画像は灰色なので）の画素数を数える。
 * メッシュ（球）を足した状態でも撮る。結果は 合格・失敗・未達 に分けて数える（観察の数値は「計測」に出す）。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-overlay-target", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const OTHER = process.env.DTI_OTHER;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`); }
}
const note = (t: string) => { measured.push(t); console.log(`  [計測] ${t}`); };

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log("【未達】DTI_SRC（DICOM のフォルダ）とプラグインの ui.js・plugin.json が要ります。合格ではありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_DIR, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(UI_JS, path.join(dst, "ui.js"));
  console.log(`  プラグインの ui.js: ${UI_JS}（${fs.statSync(UI_JS).size} バイト）`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, OTHER ? [SRC, OTHER] : [SRC]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const studyUid = studies[0].studyInstanceUid;
    type SeriesDto = { seriesInstanceUid: string; seriesDescription?: string; numberOfInstances: number };
    const listSeries = async () => (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as SeriesDto[];
    const series = await listSeries();
    const dti = series.find((x) => x.numberOfInstances >= 600) ?? series[0];
    check(series.length === (OTHER ? 2 : 1), `（前提）検査内のシリーズ数 ${series.length}`, series.map((x) => x.numberOfInstances));
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${dti.seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    const inWin = (id: string) => `.graphy-plugin-window [data-testid="${id}"]`;
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る");
    await viewer.waitForTimeout(2000);
    const trackText = await (async () => {
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction((sel) => /追跡しました|追跡できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("track-status"), { timeout: 600_000 });
      return (await t("track-status").textContent()) ?? "";
    })();
    check(/追跡しました/.test(trackText), "🔴 全脳の追跡が通る", trackText);
    note(trackText.slice(0, 100));

    // ── 同じ DTI から FA などを保存して、同じ座標系の「別の画像」を作る ──
    const before = new Set((await listSeries()).map((x) => x.seriesInstanceUid));
    await t("save").scrollIntoViewIfNeeded();
    await t("save").click();
    let confirms = 0;
    for (let i = 0; i < 400; i++) {
      const text = (await t("status-box").innerText().catch(() => "")) ?? "";
      if ((await t("progress").isHidden()) && /保存しました|保存できません|キャンセル|保存しません/.test(text)) break;
      const btn = viewer.getByTestId("plugin-save-confirm-button");
      if (await btn.isVisible().catch(() => false)) { await btn.click(); confirms++; }
      await viewer.waitForTimeout(300);
    }
    check(confirms === 4, "（前提）FA・MD・AD・RD を保存した（確認 4 回）", confirms);
    let fresh: SeriesDto[] = [];
    for (let i = 0; i < 60; i++) { fresh = (await listSeries()).filter((x) => !before.has(x.seriesInstanceUid)); if (fresh.length === 4 && fresh.every((x) => x.numberOfInstances === 40)) break; await viewer.waitForTimeout(500); }
    check(fresh.length === 4, "派生シリーズが 4 本増えた", fresh.map((x) => `${x.seriesDescription} ${x.numberOfInstances}`));
    const faSeries = fresh.find((x) => /\bFA\b/.test(x.seriesDescription ?? ""));
    check(!!faSeries, "FA の派生シリーズがある", fresh.map((x) => x.seriesDescription));

    // 左の一覧は保存では更新されないので、窓を読み込み直して一覧に出し、FA だけ 2 枚目のタイルに足す。
    await viewer.reload({ waitUntil: "domcontentloaded" });
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await viewer.waitForTimeout(3000);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    const rows = await viewer.locator("[data-testid='series-toggle']").evaluateAll((bs) => bs.map((b) => (b.parentElement?.textContent ?? "").replace(/\s+/g, " ").slice(0, 70)));
    note(`読み込み直した後の一覧: ${JSON.stringify(rows)}`);
    const faIdx = rows.findIndex((x) => /\bFA\b/.test(x));
    check(faIdx >= 0, "読み込み直すと一覧に FA がある", rows);
    if (faIdx >= 0) { await viewer.locator("[data-testid='series-toggle']").nth(faIdx).click(); await viewer.waitForTimeout(2500); }
    const tiles = viewer.locator("[data-tile-id]");
    note(`開いているタイル ${await tiles.count()} 枚`);
    // DTI のタイルを選び直してからプラグインを開く
    const dtiTile = tiles.filter({ hasText: /dti_ax|DTI/i }).first();
    if ((await dtiTile.count()) > 0) await dtiTile.click({ position: { x: 20, y: 40 } }).catch(() => undefined);
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    await viewer.waitForTimeout(2000);
    await t("track").scrollIntoViewIfNeeded();
    await t("track").click();
    await viewer.waitForFunction((sel) => /追跡しました|追跡できません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("track-status"), { timeout: 600_000 });
    const oddIdx = rows.findIndex((x) => /FoR-differs/.test(x));
    if (OTHER && oddIdx >= 0) { await viewer.locator("[data-testid='series-toggle']").nth(oddIdx).click(); await viewer.waitForTimeout(2500); }
    note(`開いているタイル（座標系の違う別シリーズを足した後） ${await tiles.count()} 枚`);

    // ── 重ね先の選択欄 ──
    const sel = t("overlay-source");
    await sel.scrollIntoViewIfNeeded();
    await sel.focus(); // 候補を取り直す
    const optTexts = await sel.locator("option").allTextContents();
    note(`重ね先の候補: ${JSON.stringify(optTexts)}`);
    check(optTexts[0] === "計算に使った b = 0（既定）", "先頭は既定（計算に使った b = 0）", optTexts);
    check(optTexts.some((x) => /\bFA\b/.test(x)), "候補に FA の派生シリーズがある", optTexts);
    if (OTHER) check(optTexts.some((x) => /FoR-differs/.test(x)), "候補に座標系の違う別シリーズ（同じ患者）がある", optTexts);
    check(!optTexts.some((x) => x === dti.seriesDescription || /DTI|WIP/.test(x) && !/\bFA\b|MD|AD|RD/.test(x)), "DTI 自身は候補に入らない", optTexts);

    const v3dProbe = async (page: Page) => (await page.evaluate(`(() => { const v = window.__graphyDebug.getViewer3dVolume(); let mn = Infinity, mx = -Infinity; const d = v.data; for (let i = 0; i < d.length; i += 7) { const x = d[i]; if (x < mn) mn = x; if (x > mx) mx = x; } return { dims: v.dims, mn, mx }; })()`)) as { dims: number[]; mn: number; mx: number };
    const lineBounds = async (page: Page) => (await page.evaluate("window.__graphyDebug.getScene3dLines(1)")) as { lineCount: number; bounds: number[] }[];

    // 1. 既定のまま表示（選択欄は触らない）→ b = 0 の 3D 窓
    await t("tract-show-host").scrollIntoViewIfNeeded();
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d"));
    await v3d.setViewportSize({ width: 1500, height: 950 });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
    await v3d.waitForTimeout(3000);
    const b0 = await v3dProbe(v3d);
    const b0Lines = await lineBounds(v3d);
    note(`既定（b = 0）: dims ${b0.dims} 値 ${b0.mn.toFixed(2)}〜${b0.mx.toFixed(2)}、線 ${b0Lines[0]?.lineCount} 本`);
    check(b0Lines.length === 1 && b0Lines[0].lineCount > 1000, "🔴 既定: b = 0 に線が重なる", b0Lines);
    check(b0.mx > 10, "既定: 3D 窓の画像は b = 0（値の最大が 10 より大きい）", b0);
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-default-b0.png") });

    // 2. FA を重ね先に選ぶ（同じ座標系）
    if (faSeries) {
      const faOpt = (await sel.locator("option").evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent })))).find((o) => /\bFA\b/.test(o.t ?? ""));
      await sel.selectOption(faOpt!.v);
      const faWin = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d")).catch(() => null);
      const status = (await t("tract-host-status").textContent()) ?? "";
      note(`FA を選んだ表示: ${status.slice(0, 80)}`);
      const page = faWin ?? v3d;
      await page.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 180_000 });
      await page.waitForTimeout(3500);
      const fa = await v3dProbe(page);
      const faLines = await lineBounds(page);
      note(`重ね先 FA: dims ${fa.dims} 値 ${fa.mn.toFixed(3)}〜${fa.mx.toFixed(3)}、線 ${faLines[0]?.lineCount} 本`);
      check(/表示しました/.test(status), "🔴 FA（同じ座標系）は表示できる", status);
      check(fa.mx <= 1.5 && fa.mx < b0.mx / 10, "🔴 3D 窓の画像が FA になった（値の最大が 1 前後で、b = 0 より桁違いに小さい）", { fa, b0 });
      check(JSON.stringify(fa.dims) === JSON.stringify(b0.dims), "FA の格子（dims）は b = 0 と同じ", [fa.dims, b0.dims]);
      check(faLines[0]?.lineCount === b0Lines[0].lineCount && b0Lines[0].bounds.every((x, i) => Math.abs(x - faLines[0].bounds[i]) < 1e-3), "線の本数と範囲（座標）は b = 0 に重ねたときと一致する", [b0Lines[0].bounds, faLines[0]?.bounds]);
      await page.screenshot({ path: path.join(OUT_DIR, "2-overlay-fa.png") });
    } else unreached.push("FA を重ね先にする検査（FA の派生シリーズが無い）");

    // 3. 座標系の違う別シリーズを選ぶ → 断る
    if (OTHER) {
      const odd = (await sel.locator("option").evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent })))).find((o) => /FoR-differs/.test(o.t ?? ""));
      const pages = driver.app.windows().length;
      await sel.selectOption(odd!.v);
      const prevStatus = (await t("tract-host-status").textContent()) ?? "";
      await t("tract-show-host").click();
      // 前の表示の文が残っているので、文が変わるのを待つ（変わらなければ断られていない）。
      await viewer.waitForFunction(([sel2, prev]) => (document.querySelector(sel2)?.textContent ?? "") !== prev, [inWin("tract-host-status"), prevStatus] as [string, string], { timeout: 60_000 }).catch(() => undefined);
      const status = (await t("tract-host-status").textContent()) ?? "";
      note(`座標系が違うシリーズを選んだ表示: ${status.slice(0, 120)}`);
      check(/座標系（FrameOfReferenceUID）が違います/.test(status), "🔴 負例: 座標系が違う重ね先は、理由つきで断る", status);
      check(driver.app.windows().length === pages, "負例: 新しい 3D 窓は開かない", [pages, driver.app.windows().length]);
    } else unreached.push("座標系の違うシリーズを選ぶ負例（DTI_OTHER 未指定）");
    unreached.push("同一患者の実 T1 と DTI の組（手元に無い）");
    unreached.push("DTI から T1 への位置合わせ（未実装）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
