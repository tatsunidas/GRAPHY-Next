/*
 * ROI を別シリーズへ患者座標で写す機能の実機検証スパイク（`fw/roi-manager-design.md`）。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19690 GRAPHY_AUTOMATOR_SCP_PORT=19691 GRAPHY_AUTOMATOR_VITE_PORT=19693 \
 *     timeout 900 npx tsx src/spike/roiTransferCheck.ts
 *
 * 検査データは `scripts/make-roi-transfer-phantom.py` が**毎回 UID を新しく**作る。同じ球（患者座標 LPS mm の式）を
 *   CT（128²・1.0mm・間隔 2.0mm）／PET 風（32²・4.0mm・間隔 8.0mm・原点を別に）／別の座標系の CT（CTX）
 * に入れる。正解は式（manifest）。**測る側は、アプリの変換を使わない**:
 *   - 写した ROI の位置・半径は、注釈の患者座標（world）を `getAnnotationWorldPoints` で読んで、球の式と突き合わせる。
 *   - 値は、CT の画素（900）と PET の画素（8000）で区別できる。
 *
 * 検査: PET で球の円 ROI を描く → ［写す］（宛先は**既定のまま**＝先頭の候補）→ CT 上で重心が球の中心に ±1 CT 画素、
 *   半径が実寸で ±1 画素、面の z が CT のスライスに一致、統計が CT の画素から再計算（PET の値と違う）、元の ROI は不変。
 * 負例: 別の座標系／範囲外 → ROI が増えず、理由が出る。右クリック経路も 1 回通す。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { addTile, blobCentroid, openViewerWith, setSync, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-transfer-check");
const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

interface Manifest {
  sphere: { c: [number, number, number]; r: number };
  series: Record<string, { n: number; ps: number; dz: number; nz: number; x0: number; y0: number; z0: number }>;
}
interface WAnn { uid: string; tool: string; refImageId: string | null; points: number[][]; polyline: number[][] }

const worlds = (v: Page) => v.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`) as Promise<WAnn[]>;
const shape = (a: WAnn) => (a.polyline.length >= 3 ? a.polyline : a.points);
/** 円 ROI は handles が [中心, 縁の 1 点] なので、頂点の平均ではなく中心 = points[0]・半径 = 中心から縁までの距離で測る。 */
const cen = (a: WAnn) => (a.tool === "CircleROI" ? [...a.points[0]] : [0, 1, 2].map((k) => shape(a).reduce((s, q) => s + q[k], 0) / shape(a).length));
const rad = (a: WAnn, c: number[]) => (a.tool === "CircleROI" ? Math.hypot(a.points[1][0] - c[0], a.points[1][1] - c[1], a.points[1][2] - c[2]) : shape(a).reduce((s, q) => s + Math.hypot(q[0] - c[0], q[1] - c[1]), 0) / shape(a).length);
const meanOf = async (v: Page, uid: string) =>
  ((await v.evaluate(`window.__graphyDebug.getRoiStatsPair()`)) as Array<{ uid: string; byUidMean: number | null }>).find((r) => r.uid === uid)?.byUidMean ?? null;

/** タイル（series-viewer-root）の canvas 上で、生の Pointer/Mouse イベントでドラッグする（Playwright の mouse は Cornerstone に届かない）。 */
async function dragIn(v: Page, root: Locator, pts: number[][]): Promise<void> {
  await root.evaluate((e) => e.setAttribute("data-roi-xfer", "1"));
  const args = JSON.stringify({ pts });
  await v.evaluate(`
    (function (a) {
      var root = document.querySelector('[data-testid="series-viewer-root"][data-roi-xfer="1"]');
      var canvas = root.querySelector("canvas");
      var r = canvas.getBoundingClientRect();
      function fire(type, x, y, btns) {
        var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns };
        canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
        canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
      }
      fire("pointermove", a.pts[0][0], a.pts[0][1], 0);
      fire("pointerdown", a.pts[0][0], a.pts[0][1], 1);
      for (var k = 1; k < a.pts.length; k++) for (var i = 1; i <= 8; i++)
        fire("pointermove", a.pts[k-1][0] + (a.pts[k][0] - a.pts[k-1][0]) * i / 8, a.pts[k-1][1] + (a.pts[k][1] - a.pts[k-1][1]) * i / 8, 1);
      var e = a.pts[a.pts.length - 1];
      fire("pointerup", e[0], e[1], 0);
    })(${args})
  `);
  await root.evaluate((e) => e.removeAttribute("data-roi-xfer"));
  await v.waitForTimeout(800);
}

async function pickCircle(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  const item = v.getByRole("button", { name: /^(✓\s*)?(円 ROI|Circle ROI)$/ }).first();
  await item.waitFor({ state: "visible", timeout: 5_000 }).catch(async () => {
    await v.screenshot({ path: path.join(OUT_DIR, "pickCircle-fail.png") });
  });
  await item.click({ timeout: 5_000 });
  await v.waitForTimeout(250);
}

/** PET の球の画面上の重心を中心に、半径 mm の円 ROI を描き、増えた 1 件を返す。 */
async function drawCircleAt(v: Page, root: Locator, z: number, label: string): Promise<{ ann: WAnn; blob: { x: number; y: number; n: number } }> {
  await setZ(v, root, z);
  const blob = await blobCentroid(v, root);
  if (!blob) throw new Error(`${label}: 球が写っていない`);
  const box = (await root.locator("canvas").first().boundingBox())!;
  const rpx = Math.sqrt(blob.n / Math.PI) * 0.9;
  const before = new Set((await worlds(v)).map((a) => a.uid));
  await pickCircle(v);
  const cx = blob.x - box.x;
  const cy = blob.y - box.y;
  await dragIn(v, root, [[cx, cy], [cx + rpx, cy]]);
  const added = (await worlds(v)).filter((a) => !before.has(a.uid));
  if (added.length !== 1) throw new Error(`${label}: ROI を 1 つ描けなかった (${added.length})`);
  return { ann: added[0], blob };
}

async function openTransferDialogViaMenu(v: Page, roiCanvasPt: { x: number; y: number }): Promise<void> {
  await v.mouse.click(roiCanvasPt.x, roiCanvasPt.y, { button: "right" });
  await v.getByTestId("roi-ctx-transfer").waitFor({ state: "visible", timeout: 5_000 });
  await v.getByTestId("roi-ctx-transfer").click();
  await v.getByTestId("roi-transfer-dialog").waitFor({ state: "visible", timeout: 5_000 });
}
const toastText = async (v: Page) => {
  await v.getByTestId("viewer2d-toast").waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  return ((await v.getByTestId("viewer2d-toast").textContent().catch(() => "")) ?? "").trim();
};

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-roi-transfer-phantom.py"), genDir, manifestPath], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  const S = M.sphere;
  const CT = M.series.CT;

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());

    const v = await openViewerWith(d, "RT-PET");
    await addTile(v, "RT-CT");
    await addTile(v, "RT-CTX");
    const pet = await tileByDesc(v, "RT-PET");
    const ct = await tileByDesc(v, "RT-CT");
    const ctx = await tileByDesc(v, "RT-CTX");
    for (const t of [pet, ct, ctx]) await setSync(t.wrap, false);
    check((await v.locator('[data-testid="series-viewer-root"]').count()) === 3, "3 タイル（PET・CT・別座標系の CT）が開いている");

    // ---- 正例（右クリック経路・宛先は既定のまま） ----
    console.log("\n[1] PET の球に円 ROI → 右クリック→ 別シリーズへ写す（宛先は既定のまま）");
    const kPet = Math.round((S.c[2] - M.series.PET.z0) / M.series.PET.dz);
    const src = await drawCircleAt(v, pet.root, kPet, "PET");
    const sc = cen(src.ann);
    const sr = rad(src.ann, sc);
    check(Math.hypot(sc[0] - S.c[0], sc[1] - S.c[1]) <= M.series.PET.ps, "元の ROI が PET の球の中心に ±1 PET 画素で載っている", { sc, expected: S.c });
    const srcMean = await meanOf(v, src.ann.uid);
    check(srcMean !== null && srcMean > 6000, "元の ROI の統計は PET の画素（約 8000）", srcMean);
    const wBefore = (await worlds(v)).length;
    const edge = { x: src.blob.x + Math.sqrt(src.blob.n / Math.PI) * 0.9, y: src.blob.y };
    await openTransferDialogViaMenu(v, edge);
    const firstRadio = v.locator('[data-testid^="roi-transfer-tile-"]').first();
    check(await firstRadio.isChecked(), "ダイアログの既定は先頭の候補（選び直さなくても通る）");
    const candCount = await v.locator('[data-testid^="roi-transfer-tile-"]').count();
    check(candCount === 2, "候補は PET 以外の 2 タイル（CT・別座標系の CT）", candCount);
    // 既定の先頭が CT であることは、写した結果（CT の面・値）で確かめる。
    await v.getByTestId("roi-transfer-confirm").click();
    const toast = await toastText(v);
    check(/写しました/.test(toast) && /mm/.test(toast), "成功の通知（距離つき）が出る", toast);
    await v.waitForTimeout(800);
    const after = await worlds(v);
    check(after.length === wBefore + 1, "ROI が 1 つ増えた", { wBefore, n: after.length });
    const dst = after.filter((a) => a.uid !== src.ann.uid).pop()!;
    const dc = cen(dst);
    const dr = rad(dst, dc);
    check(Math.hypot(dc[0] - sc[0], dc[1] - sc[1]) <= CT.ps, "写した ROI の重心が元と患者座標で ±1 CT 画素", { dc, sc });
    check(Math.abs(dr - sr) <= CT.ps, `半径が実寸で保たれる（元 ${sr.toFixed(2)} mm → ${dr.toFixed(2)} mm・±1 CT 画素）`);
    const zCtExpected = CT.z0 + Math.round((sc[2] - CT.z0) / CT.dz) * CT.dz;
    check(Math.abs(dc[2] - zCtExpected) < 1e-3, `面の z が CT のスライスに一致（${zCtExpected}）`, dc[2]);
    check(dst.refImageId !== src.ann.refImageId, "写した ROI は別の画像（CT）に付いている");
    const dstMean = await meanOf(v, dst.uid);
    check(dstMean !== null && dstMean > 500 && dstMean < 1000, "写した ROI の統計は CT の画素から再計算（約 900 HU・PET の値ではない）", dstMean);
    const srcAfter = (await worlds(v)).find((a) => a.uid === src.ann.uid)!;
    check(JSON.stringify(shape(srcAfter)) === JSON.stringify(shape(src.ann)), "元の ROI は変わっていない");
    await v.screenshot({ path: path.join(OUT_DIR, "1-transferred.png") });

    // ---- 負例: 別の座標系 ----
    console.log("\n[2] 負例: 別の座標系の CT を選ぶ → 写さず、理由が出る");
    const n2 = (await worlds(v)).length;
    await openTransferDialogViaMenu(v, edge);
    const radios = v.locator('[data-testid^="roi-transfer-tile-"]');
    await radios.nth(1).check();
    await v.getByTestId("roi-transfer-confirm").click();
    const t2 = await toastText(v);
    check(/座標系/.test(t2), "座標系が違うと理由が出る", t2);
    check((await worlds(v)).length === n2, "ROI は増えない");

    // ---- 負例: 範囲外 ----
    console.log("\n[3] 負例: PET の端のスライス（z=-4）の ROI → CT の範囲外で拒否");
    await setZ(v, pet.root, 0);
    const pbox = (await pet.root.locator("canvas").first().boundingBox())!;
    const before3 = new Set((await worlds(v)).map((a) => a.uid));
    await pickCircle(v);
    await dragIn(v, pet.root, [[pbox.width * 0.4, pbox.height * 0.5], [pbox.width * 0.4 + 40, pbox.height * 0.5]]);
    const e0 = (await worlds(v)).filter((a) => !before3.has(a.uid));
    check(e0.length === 1, "端のスライス（z=-4）に ROI を描けた", e0.length);
    const n3 = (await worlds(v)).length;
    await openTransferDialogViaMenu(v, { x: pbox.x + pbox.width * 0.4 + 40, y: pbox.y + pbox.height * 0.5 });
    await v.getByTestId("roi-transfer-confirm").click();
    const t3 = await toastText(v);
    check(/範囲の外/.test(t3), "範囲外だと理由が出る", t3);
    check((await worlds(v)).length === n3, "ROI は増えない");
  } finally {
    await d.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log(failures.map((f) => `  - ${f}`).join("\n"));
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
