/*
 * MPR の目印と、十字線の線の表示切替の実機検査。検査用 DICOM は mprPointsGen.py
 * （傾斜 15 度＋欠け 1 枚の CT。球 2 個が正解の位置。別の座標系の系列が負例）。
 *
 * 画面の位置は、アプリの座標計算を使わず、スクリーンショットの白い塊（球の断面）の重心と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=28810 GRAPHY_AUTOMATOR_SCP_PORT=28811 GRAPHY_AUTOMATOR_VITE_PORT=28813 \
 *          timeout 590 npx tsx src/spike/mprPointsCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { blobCentroid, dist, getZ, openViewerWith, setZ, tileByDesc } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mpr-points");
const { check, summary } = createChecker();
type Manifest = { s1: number[]; s2: number[]; ps: number; dz: number; tilt: number };
type Ann = { uid: string; tool: string; points: number[][] };
const PANES = ["軸位", "矢状", "冠状"];

const points2d = async (v: Page) => ((await v.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`)) as Ann[]).filter((a) => a.tool === "GraphyPointROI");
const pane = (m: Page, i: number) => m.getByTestId("mpr-viewport").nth(i);
const box = async (m: Page, i: number) => (await pane(m, i).boundingBox())!;
const counters = async (m: Page) =>
  m.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid="mpr-viewport"]')).map(
      (h) => Array.from(h.parentElement!.querySelectorAll("span")).map((s) => s.textContent ?? "").find((t) => /^\d+ \/ \d+$/.test(t)) ?? "",
    ),
  );

/** 面 i の印（名前が label のもの）のページ座標。 */
async function mark(m: Page, i: number, label: string): Promise<{ x: number; y: number } | null> {
  const g = pane(m, i).locator("xpath=..").locator(`[data-testid="mpr-point"][data-label="${label}"]`);
  if ((await g.count()) === 0) return null;
  const x = Number(await g.getAttribute("data-x"));
  const y = Number(await g.getAttribute("data-y"));
  const b = await box(m, i);
  return { x: b.x + x, y: b.y + y };
}

/** 面 i の白い塊のうち、near に近いほうの重心（塊が 2 つ写る面では near のまわりだけを見る）。 */
async function blobNear(m: Page, i: number, near: { x: number; y: number }, half = 60) {
  const b = await box(m, i);
  const clip = { x: Math.max(b.x, near.x - half), y: Math.max(b.y, near.y - half), width: half * 2, height: half * 2 };
  const b64 = (await m.screenshot({ clip })).toString("base64");
  const r = (await m.evaluate(
    async ({ b64, w }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sx = 0, sy = 0, n = 0;
      for (let y = 0; y < c.height; y++)
        for (let x = 0; x < c.width; x++) {
          const k = (y * c.width + x) * 4;
          if (d[k] > 235 && d[k + 1] > 235 && d[k + 2] > 235) { sx += x; sy += y; n++; }
        }
      return n ? { x: (sx / n) * (w / c.width), y: (sy / n) * (w / c.width), n } : null;
    },
    { b64, w: clip.width },
  )) as { x: number; y: number; n: number } | null;
  return r ? { x: clip.x + r.x, y: clip.y + r.y, n: r.n } : null;
}

/** 面の十字線の線。stroke が透明でないものだけ。 */
const lines = (m: Page, i: number) =>
  pane(m, i).evaluate((h) =>
    Array.from(h.querySelectorAll("svg line"))
      .filter((l) => l.getAttribute("stroke") !== "rgba(0, 0, 0, 0)")
      .map((l) => ({ x1: Number(l.getAttribute("x1")), y1: Number(l.getAttribute("y1")), x2: Number(l.getAttribute("x2")), y2: Number(l.getAttribute("y2")) })),
  );

async function openMpr(d: DesktopDriver): Promise<Page> {
  const m = await d.waitForNewPage(() => d.page.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  await m.getByTestId("mpr-point-bar").waitFor({ timeout: 120_000 });
  await m.waitForTimeout(3000);
  return m;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  const manifest = path.join(OUT, "manifest.json");
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "mprPointsGen.py"), gen, manifest], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifest, "utf8")) as Manifest;

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [gen]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(main, createStepRecorder());
    const v2 = await openViewerWith(d, "MP-TILT");
    const tile = await tileByDesc(v2, "MP-TILT");
    const m = await openMpr(d);
    const errors: string[] = [];
    m.on("pageerror", (e) => errors.push(e.message));
    check((await m.getByTestId("mpr-point").count()) === 0 && (await m.getByTestId("mpr-point-note").count()) === 0, "始めは印が無く、注意書きも出ない");

    console.log("\n[1] 2D で打つ（傾斜＋欠けの系列）→ MPR の 3 面の球の上に出る");
    // 球 1 の中心はスライス 20 の上。欠けた 1 枚より後ろなので、表示の添字は 19。
    await setZ(v2, tile.root, 19);
    const both = await blobCentroid(v2, tile.root);
    check(!!both && both.n > 100, "2D のスライスに球が写っている", both);
    // 2 個の球の重心は間に落ちるので、左の球だけを白い画素から探す
    const cb = (await tile.root.locator("canvas").first().boundingBox())!;
    const clip = { x: cb.x, y: cb.y, width: cb.width / 2, height: cb.height };
    const left = (await v2.evaluate(
      async ({ b64, w }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        let sx = 0, sy = 0, n = 0;
        for (let y = Math.floor(c.height * 0.15); y < c.height * 0.85; y++)
          for (let x = Math.floor(c.width * 0.2); x < c.width; x++) {
            const k = (y * c.width + x) * 4;
            if (px[k] > 235 && px[k + 1] > 235 && px[k + 2] > 235) { sx += x; sy += y; n++; }
          }
        return { x: (sx / n) * (w / c.width), y: (sy / n) * (w / c.width), n };
      },
      { b64: (await v2.screenshot({ clip })).toString("base64"), w: clip.width },
    )) as { x: number; y: number; n: number };
    await v2.getByTestId("viewer2d-menu-roi").click();
    await v2.getByRole("button", { name: /(点 ROI|Point ROI)$/ }).first().click();
    await v2.waitForTimeout(300);
    await v2.mouse.click(clip.x + left.x, clip.y + left.y);
    await v2.waitForTimeout(1500);
    const p1 = (await points2d(v2))[0]?.points[0] ?? [NaN, NaN, NaN];
    check(dist(p1, M.s1) <= 1.5, `2D の点の患者座標が球 1 の中心に ±1.5 mm（誤差 ${dist(p1, M.s1).toFixed(2)} mm）`, { p1, s1: M.s1 });
    await v2.screenshot({ path: path.join(OUT, "1-2d.png") });

    await m.bringToFront();
    await m.waitForTimeout(800);
    check((await m.getByTestId("mpr-point-select").locator("option").allTextContents()).join() === "P1", "MPR の一覧に P1");
    await m.getByTestId("mpr-point-go").click();
    await m.waitForTimeout(1500);
    await m.screenshot({ path: path.join(OUT, "1-mpr.png") });
    await m.getByTestId("mpr-crosshair-toggle").click();
    await m.waitForTimeout(800);
    const scale: number[] = [];
    for (let i = 0; i < 3; i++) {
      const at = await mark(m, i, "P1");
      const blob = at ? await blobNear(m, i, at) : null;
      const err = at && blob ? Math.hypot(at.x - blob.x, at.y - blob.y) : NaN;
      scale.push(blob?.n ?? 0);
      check(!!blob && blob.n > 100 && err <= 4, `${PANES[i]}: 印が球の断面の重心に ±4 px（誤差 ${err.toFixed(2)} px）`, { at, blob });
    }
    await m.screenshot({ path: path.join(OUT, "2-mpr-hidden.png") });

    console.log("\n[2] 面から離れると出ない");
    await pane(m, 0).focus();
    for (let i = 0; i < 4; i++) await m.keyboard.press("ArrowDown");
    await m.waitForTimeout(800);
    check((await mark(m, 0, "P1")) === null, "軸位を 4 枚送ると、軸位には出ない");
    check(!!(await mark(m, 1, "P1")) && !!(await mark(m, 2, "P1")), "矢状・冠状には残る");
    await m.getByTestId("mpr-point-go").click();
    await m.waitForTimeout(1000);
    check(!!(await mark(m, 0, "P1")), "そこへ移ると、軸位にまた出る");

    console.log("\n[3] MPR で打つ → 2D に同じ座標の点ができる");
    const p1Mark = (await mark(m, 0, "P1"))!;
    const ab = await box(m, 0);
    // 球 2 は球 1 と同じ軸位の面にある。画面の右半分の白い塊を探す
    // 球 1 の画素数から画面の px/mm を出し、球 2 が在るはずの辺りだけを見る（球 1 を混ぜない）
    const pxPerMm = Math.sqrt(scale[0] / Math.PI) / 9;
    const right = await blobNear(m, 0, { x: p1Mark.x + (M.s2[0] - M.s1[0]) * pxPerMm, y: p1Mark.y + (M.s2[1] - M.s1[1]) * pxPerMm }, 13 * pxPerMm);
    check(!!right && right.n > 100 && right.x > p1Mark.x + 30, "軸位に球 2 が写っている", right);
    const before = await counters(m);
    await m.getByTestId("mpr-point-place").click();
    await m.mouse.click(right!.x, right!.y);
    await m.waitForTimeout(2000);
    const all = await points2d(v2);
    const p2 = all.find((a) => dist(a.points[0], p1) > 5)?.points[0] ?? [NaN, NaN, NaN];
    check(all.length === 2 && dist(p2, M.s2) <= 1.5, `2D の点の座標が球 2 の中心に ±1.5 mm（誤差 ${dist(p2, M.s2).toFixed(2)} mm）`, { all: all.map((a) => a.points[0]), s2: M.s2 });
    check(!!(await mark(m, 0, "P2")), "MPR の軸位に P2");
    check((await counters(m)).join() === before.join(), "打っている間のクリックで面は移らない", { before, after: await counters(m) });
    await m.screenshot({ path: path.join(OUT, "3-placed.png") });
    await m.getByTestId("mpr-point-place").click();
    await m.getByTestId("mpr-point-select").selectOption({ label: "P2" });
    await v2.bringToFront();
    await setZ(v2, tile.root, 0);
    await m.bringToFront();
    await m.getByTestId("mpr-point-go").click();
    await m.waitForTimeout(1500);
    check((await getZ(tile.root)) > 10, "「そこへ移る」で 2D も点のスライスへ移る", await getZ(tile.root));
    for (let i = 0; i < 3; i++) check(!!(await mark(m, i, "P2")), `${PANES[i]}: 移った後に P2 が出ている`);

    console.log("\n[4] 十字線: ボタン・C キー・消していてもクリックで移る・入力欄では効かない");
    check((await m.getByTestId("mpr-crosshair-toggle").getAttribute("aria-pressed")) === "false", "ボタンは非表示の状態");
    for (let i = 0; i < 3; i++) check((await lines(m, i)).length === 0, `${PANES[i]}: 見える線が無い`);
    await m.getByTestId("mpr-crosshair-toggle").click();
    await m.waitForTimeout(800);
    const shown = await lines(m, 0);
    check(shown.length > 0, "出すと線が戻る", shown.length);
    // 縦の線（冠状でない側を動かす線）の上の、交点から離れた点。線が在った位置を覚える
    const vertical = shown.filter((l) => Math.abs(l.x1 - l.x2) < 1).sort((a, b) => Math.abs(b.y2 - b.y1) - Math.abs(a.y2 - a.y1))[0];
    check(!!vertical, "軸位に縦の線がある", shown);
    const a0 = await box(m, 0);
    const onLine = { x: a0.x + vertical.x1, y: a0.y + (vertical.y1 + vertical.y2) / 2 };
    const c0 = await counters(m);
    await m.mouse.click(onLine.x, onLine.y);
    await m.waitForTimeout(1000);
    check((await counters(m)).join() === c0.join(), "対照: 線が出ている間、線の上を押しても移らない（線を掴む）", { c0, after: await counters(m), onLine });
    await m.keyboard.press("c");
    await m.waitForTimeout(800);
    check((await lines(m, 0)).length === 0, "C キーで消える");
    await m.mouse.click(onLine.x, onLine.y);
    await m.waitForTimeout(1200);
    const c1 = await counters(m);
    check(c1[2] !== c0[2], "消している間は、線が在った位置を押しても、そこへ移る（冠状の番号が変わる）", { c0, c1, onLine });
    await m.mouse.click(a0.x + a0.width * 0.4, a0.y + a0.height * 0.4);
    await m.waitForTimeout(1200);
    const c2 = await counters(m);
    await m.mouse.click(a0.x + a0.width * 0.6, a0.y + a0.height * 0.55);
    await m.waitForTimeout(1200);
    const c3 = await counters(m);
    check(c3[1] !== c2[1] && c3[2] !== c2[2], "続けて押しても移る", { c2, c3 });
    check(errors.length === 0, "MPR の窓に例外が出ていない", errors);
    await m.screenshot({ path: path.join(OUT, "4-hidden-click.png") });
    await m.keyboard.press("c");
    await m.waitForTimeout(600);
    check((await lines(m, 0)).length > 0, "C キーでもう一度押すと戻る");
    await m.getByTestId("mpr-slab-projection").selectOption("MIP");
    const input = m.getByTestId("mpr-slab-thickness-input");
    await input.focus();
    await m.keyboard.press("c");
    await m.waitForTimeout(600);
    check((await m.getByTestId("mpr-crosshair-toggle").getAttribute("aria-pressed")) === "true" && (await lines(m, 0)).length > 0, "入力欄で c を打っても切り替わらない");
    check(await m.getByTestId("mpr-point-place").isDisabled(), "厚みのある表示では打てない");
    await m.screenshot({ path: path.join(OUT, "5-slab.png") });
    await m.getByTestId("mpr-slab-projection").selectOption("OFF");

    console.log("\n[5] 2D の ROI マネージャの行 → MPR が移る");
    await m.waitForTimeout(800);
    await pane(m, 0).focus();
    for (let i = 0; i < 8; i++) await m.keyboard.press("ArrowDown");
    await m.waitForTimeout(800);
    check((await mark(m, 0, "P1")) === null, "軸位を送って、P1 が出ていない");
    await v2.bringToFront();
    await v2.getByTestId("viewer2d-menu-roiTools").click();
    await v2.getByRole("button", { name: /ROI マネージャ/ }).first().click();
    await v2.waitForTimeout(1000);
    // 行の中の入力欄やボタンでない所を押す
    const row = v2.getByTestId("roi-mgr-row").first();
    const at = await row.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let y = r.top + 2; y < r.bottom; y += 4)
        for (let x = r.left + 2; x < r.right; x += 4)
          if (document.elementFromPoint(x, y) === el) return { x: x - r.left, y: y - r.top };
      return null;
    });
    await row.click({ position: at ?? undefined });
    await v2.waitForTimeout(1500);
    await m.bringToFront();
    await m.waitForTimeout(800);
    check(!!(await mark(m, 0, "P1")) || !!(await mark(m, 0, "P2")), "MPR の軸位が、その点の面へ移った");

    console.log("\n[6] 負例: 座標系が違う系列には出ない／2D ビューアが無ければ理由");
    await v2.waitForTimeout(3000); // 自動保存を待つ
    await main.bringToFront();
    await main.locator('[data-testid^="series-row-"]').filter({ hasText: "MP-OTHER" }).first().click();
    await main.locator('button[title="MPR Viewer"]').click();
    await m.waitForTimeout(8000);
    await m.bringToFront();
    await m.getByTestId("mpr-point-bar").waitFor({ timeout: 120_000 });
    check((await m.locator("body").innerText()).includes("MP-OTHER"), "MPR は別の系列を開いている");
    check((await m.getByTestId("mpr-point-select").locator("option").allTextContents()).join() === "目印なし" && (await m.getByTestId("mpr-point").count()) === 0, "別の座標系には目印が出ない");
    check((await m.getByTestId("mpr-crosshair-toggle").getAttribute("aria-pressed")) === "true", "開き直すと十字線は表示");
    await v2.close();
    await m.evaluate("window.dispatchEvent(new Event('focus'))");
    await m.waitForTimeout(2000);
    check(((await m.getByTestId("mpr-point-note").textContent()) ?? "").includes("2D ビューア") && (await m.getByTestId("mpr-point-place").isDisabled()), "2D が無ければ理由を出し、打てない");
    await m.screenshot({ path: path.join(OUT, "6-no2d.png") });
  } finally {
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();
