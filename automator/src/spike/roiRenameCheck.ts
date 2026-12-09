/*
 * ROI 名の一括変更（形・塗り・計測）と、新規 ROI の既定名の実アプリ検査。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 500 npx tsx src/spike/roiRenameCheck.ts
 * 患者 1 人・1 タイル。円・点・長さ・角度・塗り（ブラシ）を作って全部チェック→［名前を変更…］。名前は行の名前欄（DOM）と保存（/api/rois）の両方で読む。
 * 球（3D）は別の幾何（ボリューム）が要るので、この検査には含めない（行の名前欄は同じ書き込み関数を通る。実機は未確認）。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-rename");
const { check, summary } = createChecker();
interface Truth { studyUid: string; seriesUid: string; patientId: string }

const box = async (v: Page) => (await v.evaluate(`(function(){var c=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[0].querySelector("canvas").getBoundingClientRect();return {x:c.left,y:c.top,w:c.width,h:c.height};})()`)) as { x: number; y: number; w: number; h: number };
const pt = async (v: Page, fx: number, fy: number): Promise<[number, number]> => { const b = await box(v); return [b.x + b.w * fx, b.y + b.h * fy]; };
async function click(v: Page, fx: number, fy: number): Promise<void> {
  const [x, y] = await pt(v, fx, fy);
  await v.mouse.move(x, y, { steps: 3 }); await v.mouse.down(); await v.mouse.up(); await v.waitForTimeout(500);
}
async function drag(v: Page, a: [number, number], b: [number, number]): Promise<void> {
  const [x1, y1] = await pt(v, ...a); const [x2, y2] = await pt(v, ...b);
  await v.mouse.move(x1, y1, { steps: 3 }); await v.mouse.down(); await v.mouse.move(x2, y2, { steps: 8 }); await v.mouse.up(); await v.waitForTimeout(600);
}
async function pickTool(v: Page, menus: string[], re: RegExp): Promise<void> {
  for (const m of menus) {
    await v.getByTestId(m).click();
    const b = v.getByRole("button", { name: re }).first();
    if ((await b.count()) > 0) { await b.click(); await v.waitForTimeout(400); return; }
    await v.getByTestId(m).click();
  }
  throw new Error(`ツールが見つからない: ${re}`);
}

interface Row { id: string; kind: string; name: string }
/** ROI マネージャの全行（形・塗り・計測）を文書順に。名前は名前欄の値。 */
async function rows(v: Page): Promise<Row[]> {
  return (await v.evaluate(`(function(){var out=[];[].slice.call(document.querySelectorAll('[data-testid="roi-mgr-row"],[data-testid="roi-row"][data-kind="painted"],[data-testid="roi-row"][data-kind="sphere"],[data-testid="measure-row"]')).forEach(function(e){
    var k=e.getAttribute("data-testid")==="measure-row"?"measure":(e.getAttribute("data-kind")||"shape");
    var id=e.getAttribute("data-roi-uid")||e.getAttribute("data-roi-key")||"";var i=e.querySelector('input[type="text"]');out.push({id:id,kind:k,name:i?i.value:""});});return out;})()`)) as Row[];
}
async function saved(port: number, key: string): Promise<string[]> {
  const res = await fetch(`http://127.0.0.1:${port}/api/rois?patientKey=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`GET /api/rois ${res.status}`);
  const outer = (await res.json()) as { json: string };
  const rois = (JSON.parse(outer.json) as { rois: Array<{ label?: string }> }).rois;
  return rois.map((r) => r.label ?? "");
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const port = driver.ports.http;
  const sizes = new Set<string>();
  try {
    await driver.start();
    const page = driver.page;
    await resetDb(port);
    await importPaths(port, [path.join(dir, "dicom")]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-patientid-input").fill(one.patientId);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2500);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);

    // ── ② 設定の既定名: 空のあいだは従来どおり ──
    const setDefault = async (val: string): Promise<void> => {
      await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "roi.defaultName": val }) }).then(async (res) => { if (!res.ok) throw new Error(`PUT /api/settings ${res.status} ${await res.text()}`); });
      await v.evaluate(`window.dispatchEvent(new Event("focus"))`); // 窓の再フォーカスで設定を読み直す
      await v.waitForTimeout(1200);
    };
    const newRows = async (before: Set<string>, op: () => Promise<void>): Promise<Row[]> => { await op(); return (await rows(v)).filter((x) => !before.has(x.id)); };
    const ids = async (): Promise<Set<string>> => new Set((await rows(v)).map((x) => x.id));

    await setDefault("");
    let n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-roi"], /(円 ROI|Circle ROI)$/); await drag(v, [0.3, 0.3], [0.36, 0.3]); });
    check(n.length === 1 && n[0].name !== "腫瘍", "既定名が空のあいだ、円 ROI の名前は従来どおり（既定名にならない）", n);
    const circleBefore = n[0];

    await setDefault("腫瘍");
    n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-roi"], /(円 ROI|Circle ROI)$/); await drag(v, [0.6, 0.3], [0.66, 0.3]); });
    check(n.length === 1 && n[0].name === "腫瘍", "既定名「腫瘍」を入れると、新しい円 ROI の名前が「腫瘍」", n);
    const circleNew = n[0];
    const stillOld = (await rows(v)).find((x) => x.id === circleBefore.id);
    check(stillOld?.name === circleBefore.name && stillOld.name !== "腫瘍", "既存の ROI の名前は変わらない", stillOld);
    n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-measure", "viewer2d-menu-roi"], /(長さ|Length)$/); await drag(v, [0.3, 0.6], [0.45, 0.6]); });
    check(n.length === 1 && n[0].kind === "measure" && n[0].name !== "腫瘍", "計測（長さ）には既定名が付かない", n);
    const lenRow = n[0];

    // 塗り ROI（ブラシ）: 既定名が使われる（連番なし）
    n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-roiTools"], /ROI ブラシ|ROI Brush/); await v.waitForTimeout(1200); await drag(v, [0.4, 0.8], [0.55, 0.8]); });
    check(n.length === 1 && n[0].kind === "painted" && n[0].name === "腫瘍", "新しい塗り ROI の名前も既定名「腫瘍」（「ROI 1」ではない）", n);
    await setDefault("");
    // 角度（3 点）と点 ROI
    n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-measure", "viewer2d-menu-roi"], /(角度|Angle)$/); await click(v, 0.7, 0.55); await click(v, 0.8, 0.6); await click(v, 0.75, 0.7); });
    const angRow = n.find((x) => x.kind === "measure");
    check(!!angRow, "計測（角度）を描けた", n);
    n = await newRows(await ids(), async () => { await pickTool(v, ["viewer2d-menu-roi"], /(点 ROI|Point ROI)$/); await click(v, 0.2, 0.85); });
    check(n.length === 1, "点 ROI を描けた", n);
    await v.keyboard.press("Escape");

    // ── ① 一括変更 ──
    const all = await rows(v);
    check(all.length === 6, "行は 6 つ（円×2・長さ・塗り・角度・点）", all.map((x) => `${x.kind}:${x.name}`));
    const renameBtn = v.getByTestId("roi-bulk-rename");
    check(await renameBtn.isDisabled(), "選択 0 件では［名前を変更…］が押せない（負例）");
    // 形・塗りはチェックボックス、計測は Ctrl＋行クリックで選ぶ
    for (const r of all) {
      if (r.kind === "measure") await v.locator(`[data-testid="measure-row"][data-roi-uid="${r.id}"]`).click({ modifiers: ["Control"], position: { x: 6, y: 6 } });
      else await v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${r.id}"] [data-testid="roi-row-select"], [data-testid="roi-row"][data-roi-key="${r.id}"] [data-testid="roi-row-select"]`).first().check();
      await v.waitForTimeout(150);
    }
    const label = (await renameBtn.textContent()) ?? "";
    check(/\(6\)/.test(label), "［名前を変更…］の件数が 6", label);
    await renameBtn.click();
    await v.getByTestId("roi-rename-dialog").waitFor({ timeout: 5000 });
    check(await v.getByTestId("roi-rename-apply").isDisabled(), "窓: 空欄では［変更］が押せない");
    await v.getByTestId("roi-rename-input").fill("病変A");
    await v.getByRole("button", { name: /^(キャンセル|Cancel)$/ }).click();
    await v.waitForTimeout(400);
    check((await rows(v)).every((x, i) => x.name === all[i].name), "キャンセルでは何も変わらない（負例）");

    await renameBtn.click();
    await v.getByTestId("roi-rename-input").fill("病変A");
    await v.screenshot({ path: path.join(OUT_DIR, "01-dialog.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    await v.getByTestId("roi-rename-apply").click();
    await v.waitForTimeout(800);
    let after = await rows(v);
    check(after.length === 6 && after.every((x) => x.name === "病変A"), "6 行すべて（形・塗り・計測）の名前が「病変A」", after.map((x) => `${x.kind}:${x.name}`));
    await v.screenshot({ path: path.join(OUT_DIR, "02-renamed.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));

    // 連番
    await renameBtn.click();
    await v.getByTestId("roi-rename-input").fill("病変B");
    await v.getByTestId("roi-rename-numbered").check();
    await v.getByTestId("roi-rename-apply").click();
    await v.waitForTimeout(800);
    after = await rows(v);
    check(after.map((x) => x.name).join("|") === [1, 2, 3, 4, 5, 6].map((i) => `病変B ${i}`).join("|"), "連番ありは「病変B 1」〜「病変B 6」（行の表示順）", after.map((x) => x.name));

    // 保存（画面と別経路）。形・計測は /api/rois の label
    await v.waitForTimeout(2500);
    const labels = await saved(port, one.patientId);
    check(labels.filter((l) => /^病変B \d$/.test(l)).length === 5, "保存（/api/rois）にも新しい名前が入っている（形・計測の 5 件。塗りは別の保存）", labels);
    const maskRes = await fetch(`http://127.0.0.1:${port}/api/roi-masks?patientKey=${encodeURIComponent(one.patientId)}`);
    const maskBody = maskRes.ok ? JSON.stringify(await maskRes.json()) : "";
    check(maskRes.ok && maskBody.includes("病変B 4"), "塗り ROI の保存（/api/roi-masks）にも新しい名前が入っている", maskBody.slice(0, 200));
    void circleNew; void lenRow;

    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
