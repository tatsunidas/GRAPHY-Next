/*
 * LUT 詳細設定の「はめ込みで区間の色も塗る」の実アプリ検査（Electron・実 3D ビューア）。
 * 3D が使っている色・不透明度の関数（256 段）を、区間の中と外で突き合わせる。保存して 3D を開き直した後も見る。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… \
 *        GRAPHY_CT_DIR=<CT 1 系列のフォルダ> npx tsx src/spike/lutStampColorCheck.ts
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithSummary, exitWithGeomError } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "lut-stamp-color-check");
const NAME = `色分け${Date.now() % 100000}`;

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string; measured?: unknown }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, measured?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label, measured });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond ? "" : ` — 実測 ${JSON.stringify(measured)}`}`);
}

type Lut = { rgba: number[]; range: [number, number] };
const lut3d = async (p: Page) => (await p.evaluate("window.__graphyDebug.getLut3d()")) as Lut;
const BANDS = [
  { lo: 100, hi: 400, hex: "#ff0000", rgb: [255, 0, 0], height: 0.5 },
  { lo: 600, hi: 900, hex: "#00ff00", rgb: [0, 255, 0], height: 0.8 },
];
const xOf = (l: Lut, i: number) => l.range[0] + (i / 255) * (l.range[1] - l.range[0]);
/** 区間の内側（端から 1 段より内）の段が、指定の色と不透明度か。段の数も返す。 */
function inside(l: Lut, b: (typeof BANDS)[number]) {
  const step = (l.range[1] - l.range[0]) / 255;
  let n = 0, bad = 0;
  for (let i = 0; i < 256; i++) {
    const x = xOf(l, i);
    if (x < b.lo + step || x > b.hi - step) continue;
    n++;
    const c = l.rgba.slice(i * 4, i * 4 + 4);
    if (b.rgb.some((v, k) => Math.abs(v - c[k]) > 3) || Math.abs(c[3] - b.height * 255) > 4) bad++;
  }
  return { n, bad };
}
/** 区間の外（端から 1 段より外）で、前と違う段の数。channels=色 3・不透明度 1。 */
function changedOutside(a: Lut, b: Lut, bands: typeof BANDS) {
  const step = (a.range[1] - a.range[0]) / 255;
  let n = 0, bad = 0;
  for (let i = 0; i < 256; i++) {
    const x = xOf(a, i);
    if (bands.some((q) => x > q.lo - step && x < q.hi + step)) continue;
    n++;
    if ([0, 1, 2, 3].some((k) => Math.abs(a.rgba[i * 4 + k] - b.rgba[i * 4 + k]) > 3)) bad++;
  }
  return { n, bad };
}
const same = (a: Lut, b: Lut) => a.rgba.length === 1024 && a.rgba.every((v, i) => Math.abs(v - b.rgba[i]) <= 2);

let drv: DesktopDriver;
async function open3d(main: Page): Promise<Page> {
  const v = await drv.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  v.on("pageerror", (e) => console.log(`  [3d pageerror] ${String(e).slice(0, 200)}`));
  await v.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 300_000 });
  await v.locator('[data-testid="viewer3d-mode-vr"]').click();
  await v.waitForTimeout(3000);
  return v;
}
async function stamp(v: Page, b: (typeof BANDS)[number], paint: boolean): Promise<void> {
  await v.getByTestId("lut-add-rectangle").click();
  // Lower は今の Upper を超えて入れられないので、右へ動かすときは Upper を先に入れる
  const upperFirst = b.lo > Number(await v.getByTestId("lut-field-upper").inputValue());
  const ends = [["lower", b.lo], ["upper", b.hi]] as const;
  for (const [id, val] of [...(upperFirst ? [ends[1], ends[0]] : ends), ["height", b.height] as const]) {
    await v.getByTestId(`lut-field-${id}`).fill(String(val));
    await v.getByTestId(`lut-field-${id}`).press("Enter");
  }
  await v.getByTestId("lut-stamp-paint").setChecked(paint);
  if (paint) await v.getByTestId("lut-stamp-color").fill(b.hex);
  await v.getByTestId("lut-stamp-apply").click();
  await v.waitForTimeout(800);
}

async function main(): Promise<void> {
  const ct = process.env.GRAPHY_CT_DIR;
  if (!ct) throw new Error("GRAPHY_CT_DIR（CT 1 系列のフォルダ）が要ります");
  fs.mkdirSync(OUT, { recursive: true });
  drv = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1"] });
  await drv.start();
  try {
    const page = drv.page;
    await resetDb(drv.ports.http);
    await page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await importPaths(drv.ports.http, [ct]);
    await page.getByTestId("search-patientid-input").waitFor({ timeout: 120_000 });
    await openFirstSeriesInViewer(page, createStepRecorder());

    let v = await open3d(page);
    await v.getByTestId("viewer3d-vr-preset").selectOption("CT-AAA");
    await v.getByTestId("viewer3d-lut-button").click();
    await v.getByTestId("lut-tab-advanced").click();
    await v.getByTestId("lut-editor-canvas").waitFor({ timeout: 60_000 });
    await v.waitForTimeout(1500);
    await v.getByTestId("lut-mode-shape").click();
    const axis = (await v.getByTestId("lut-save-axis").innerText()).trim();
    ok(axis.includes("（HU）") && !axis.includes("{"), "unit", "保存欄の単位に波かっこが残らない", axis);

    await stamp(v, BANDS[0], false);
    const noPaint = await lut3d(v);
    await v.getByTestId("lut-undo").click();
    await v.waitForTimeout(800);
    const base = await lut3d(v);
    await stamp(v, BANDS[0], false);
    const colorSame = base.rgba.every((c, i) => i % 4 === 3 || Math.abs(c - noPaint.rgba[i]) <= 2);
    ok(!same(base, noPaint) && colorSame, "off", "指定オフ: 不透明度は変わり、色は変わらない", { colorSame });
    await v.getByTestId("lut-undo").click();
    await v.waitForTimeout(800);

    await stamp(v, BANDS[0], true);
    const one = await lut3d(v);
    const i0 = inside(one, BANDS[0]);
    ok(i0.n >= 10 && i0.bad === 0, "in1", "区間 1 の中が指定の色と不透明度", i0);
    const o0 = changedOutside(base, one, [BANDS[0]]);
    ok(o0.n >= 100 && o0.bad === 0, "out1", "区間 1 の外は前と同じ", o0);
    await v.getByTestId("lut-undo").click();
    await v.waitForTimeout(800);
    ok(same(base, await lut3d(v)), "undo", "元に戻す 1 回で色も不透明度も戻る");

    await stamp(v, BANDS[0], true);
    await stamp(v, BANDS[1], true);
    const two = await lut3d(v);
    const ins = BANDS.map((b) => inside(two, b));
    ok(ins.every((q) => q.n >= 10 && q.bad === 0), "in2", "2 区間とも指定の色と不透明度", ins);
    const o2 = changedOutside(base, two, BANDS);
    ok(o2.n >= 100 && o2.bad === 0, "out2", "2 区間の外は前と同じ", o2);
    await v.screenshot({ path: path.join(OUT, "editor.png") });

    await v.getByTestId("lut-save-name").fill(NAME);
    await v.getByTestId("lut-save-as").click();
    await v.waitForTimeout(1500);
    await v.close();
    await page.waitForTimeout(1500);
    v = await open3d(page);
    const fresh = await lut3d(v);
    await v.getByTestId("viewer3d-lut-button").click();
    await v.getByTestId("lut-user-group").getByText(NAME).click();
    await v.getByTestId("lut-apply-button").click();
    await v.waitForTimeout(1500);
    const again = await lut3d(v);
    ok(!same(fresh, two) && same(two, again), "reopen", "保存して 3D を開き直し、選ぶと同じ色・不透明度", { freshSame: same(fresh, two), againSame: same(two, again) });
    await v.screenshot({ path: path.join(OUT, "reopened.png") });
  } finally {
    await drv.stop();
  }
  const failures = items.filter((x) => x.status === "失敗").map((x) => x.id);
  exitWithSummary({ name: "LutStampColor", passed: items.length - failures.length, failures, unreached: [] });
}
main().catch((e) => exitWithGeomError("LutStampColor", e));
