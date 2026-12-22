/*
 * 3D の「見えている所」を拾う実機検査（目印と 3D 計測）。期待値は、球殻の形と画面の不透明度の表から解析的に出す。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19590 GRAPHY_AUTOMATOR_SCP_PORT=19591 GRAPHY_AUTOMATOR_VITE_PORT=19593 \
 *          timeout 900 npx tsx src/spike/pickDepthCheck.ts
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
import { dist, openViewerWith } from "./crossPointHelpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "pick-depth");
const { check, summary } = createChecker();
const C = [0, 0, 32];
const R_OUT = 22;
const R_CORE = 12;
type Lut = { rgba: number[]; range: [number, number] };
type Ann = { uid: string; tool: string; points: number[][] };

const points = async (v: Page) => ((await v.evaluate(`window.__graphyDebug.getAnnotationWorldPoints()`)) as Ann[]).filter((a) => a.tool === "GraphyPointROI");

/**
 * 中心を通るレイの合成を、球の形から直接計算する（境目はボクセル 1 つ分 ≈ 1 mm の直線の移り変わり＝描画の補間）。
 * 返すのは寄与が半分になる深さ（外の面から mm）と、陰影なしの画素の色。
 */
function expected(lut: Lut) {
  const at = (hu: number) => {
    const x = Math.min(255, Math.max(0, ((hu - lut.range[0]) / (lut.range[1] - lut.range[0])) * 255));
    const i = Math.min(254, Math.floor(x));
    const f = x - i;
    const v = (k: number) => lut.rgba[i * 4 + k] * (1 - f) + lut.rgba[(i + 1) * 4 + k] * f;
    return { a: v(3) / 255, c: [v(0), v(1), v(2)] };
  };
  const ramp = (r: number, edge: number, inside: number, outside: number) => outside + (inside - outside) * Math.min(1, Math.max(0, edge + 0.5 - r));
  const hu = (r: number) => (r > (R_OUT + R_CORE) / 2 ? ramp(r, R_OUT, 60, -1000) : ramp(r, R_CORE, 900, 60));
  const step = 0.01;
  let acc = 0;
  const color = [0, 0, 0];
  const trace: number[] = [];
  for (let d = -1 + step / 2; d < 2 * R_OUT + 1 && acc <= 0.99; d += step) {
    const s = at(hu(Math.abs(R_OUT - d)));
    const w = (1 - acc) * (1 - Math.pow(1 - s.a, step));
    for (let k = 0; k < 3; k++) color[k] += w * s.c[k];
    acc += w;
    trace.push(acc);
  }
  const total = acc > 0.99 ? 1 : acc;
  return { depth: trace.findIndex((v) => v >= total / 2) * step - 1, color: color.map((c) => Math.round(c / (acc > 0.99 ? acc : 1))), soft: at(60).a };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const gen = path.join(OUT, "data");
  fs.rmSync(gen, { recursive: true, force: true });
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "pickDepthGen.py"), gen]);

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [gen]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());
    const v2 = await openViewerWith(d, "PD-AX");
    const v3 = await d.waitForNewPage(async () => {
      await v2.getByTestId("viewer2d-menu-view").click();
      await v2.getByTestId("menu-viewer3d").click();
    }, (u) => u.includes("viewer3d"));
    await v3.getByTestId("viewer3d-point-toggle").waitFor({ timeout: 180_000 });
    await v3.waitForTimeout(3000);
    await v3.getByTestId("viewer3d-point-toggle").click();
    await v3.waitForTimeout(800);
    const area = (await v3.getByTestId("viewer3d-points").boundingBox())!;
    const center = { x: area.x + area.width / 2, y: area.y + area.height / 2 };

    const preset = async (label: string) => {
      await v3.locator("select").first().selectOption({ label });
      await v3.waitForTimeout(2500);
    };
    /** 中央を押して、できた点を返し、消して元に戻す。 */
    const pickCenter = async (dx = 0): Promise<number[] | null> => {
      await v3.mouse.click(center.x + dx, center.y);
      await v3.waitForTimeout(2000);
      const p = (await points(v2))[0]?.points[0] ?? null;
      if (p) {
        await v3.getByTestId("viewer3d-point-delete").first().click();
        await v3.waitForTimeout(1200);
      }
      return p;
    };
    const direction = async () => ((await v3.evaluate(`window.__graphyDebug.getViewer3dState()`)) as { direction: number[] }).direction;
    const pixel = async () => {
      await v3.getByTestId("viewer3d-point-toggle").click(); // 印と案内の無い画面を読む
      const png = (await v3.screenshot({ clip: { x: center.x - 1, y: center.y - 1, width: 3, height: 3 } })).toString("base64");
      await v3.getByTestId("viewer3d-point-toggle").click();
      return v3.evaluate(async (b64) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext("2d")!;
        g.drawImage(bmp, 0, 0);
        return [...g.getImageData(1, 1, 1, 1).data].slice(0, 3);
      }, png);
    };

    for (const [i, name] of ["CT-Bone", "CT-AAA"].entries()) {
      console.log(`\n[${i + 1}] ${name}`);
      await preset(name);
      const lut = (await v3.evaluate(`window.__graphyDebug.getLut3d()`)) as Lut;
      const e = expected(lut);
      await v3.evaluate(`window.__graphyDebug.setViewer3dShading(false)`);
      await v3.waitForTimeout(1500);
      const seen = await pixel();
      await v3.evaluate(`window.__graphyDebug.setViewer3dShading(true)`);
      await v3.waitForTimeout(1500);
      await v3.screenshot({ path: path.join(OUT, `${name}.png`) });
      check(seen.every((s, k) => Math.abs(s - e.color[k]) <= 12), "解析的に合成した色が画面の中央の画素と合う（式が描画と同じ）", { seen, expected: e });
      const p = await pickCenter();
      const depth = p ? R_OUT - dist(p, C) : NaN;
      check(!!p && Math.abs(depth - e.depth) <= 1.5, "拾った深さは、寄与が半分になる深さ（1.5 mm 以内）", { depth, expected: e.depth, soft: e.soft });
    }

    console.log("\n[3] クリップ面とクロップ箱");
    await preset("CT-AAA");
    const dir = await direction();
    const front = R_OUT - R_CORE;
    const depthOf = (p: number[] | null) => (p ? R_OUT - dist(p, C) : NaN);
    const along = (p: number[] | null) => (p ? (p[0] - C[0]) * dir[0] + (p[1] - C[1]) * dir[1] + (p[2] - C[2]) * dir[2] : NaN);
    check(Math.abs(depthOf(await pickCenter()) - front) <= 1.5, "切らなければ芯の手前の面");
    const plane = (sign: number) => v3.evaluate(`window.__graphyDebug.setViewer3dClipPlanes([{origin:${JSON.stringify(C)},normal:${JSON.stringify(dir.map((x) => x * sign))}}])`);
    await plane(1);
    await v3.waitForTimeout(800);
    const cut = await pickCenter();
    check(Math.abs(along(cut)) <= 1.5, "手前半分を切ると、切り口（中心）に当たる", { cut, along: along(cut) });
    await plane(-1);
    await v3.waitForTimeout(800);
    const kept = await pickCenter();
    check(Math.abs(along(kept) + R_CORE) <= 1.5, "向きを逆にすると、芯の手前の面のまま", { along: along(kept) });
    await v3.evaluate(`window.__graphyDebug.setViewer3dClipPlanes([])`);
    await v3.evaluate(dir[2] > 0 ? `window.__graphyDebug.setViewer3dCropExtent([0,79,0,79,32,64])` : `window.__graphyDebug.setViewer3dCropExtent([0,79,0,79,0,32])`);
    await v3.waitForTimeout(800);
    const boxed = await pickCenter();
    check(Math.abs(along(boxed)) <= 1.5, "クロップ箱で手前を切ると、切り口に当たる", { dir, along: along(boxed) });
    await v3.evaluate(`window.__graphyDebug.setViewer3dCropExtent([0,79,0,79,0,64])`);
    await v3.waitForTimeout(800);

    console.log("\n[4] 投げ縄の切り取り");
    await v3.getByRole("button", { name: /投げ縄で切る/ }).click();
    await v3.waitForTimeout(500);
    const lasso = [[-250, -250], [0, -250], [0, 250], [-250, 250], [-250, -245]];
    await v3.mouse.move(center.x + lasso[0][0], center.y + lasso[0][1]);
    await v3.mouse.down();
    for (const [x, y] of lasso.slice(1)) await v3.mouse.move(center.x + x, center.y + y, { steps: 10 });
    await v3.mouse.up();
    await v3.waitForTimeout(3000);
    console.log("   ", await v3.getByTestId("viewer3d-cut-status").innerText());
    await v3.getByTestId("viewer3d-cut-done").click();
    await v3.waitForTimeout(500);
    // 投げ縄を始めると目印を打つ状態は切れるので、入れ直す
    await v3.getByTestId("viewer3d-point-toggle").click();
    await v3.waitForTimeout(800);
    const left = await pickCenter(-30);
    const right = await pickCenter(30);
    check(!left && !!right, "切り取った左側では点ができず、残した右側ではできる", { left, right });
    await v3.getByRole("button", { name: /すべて戻す/ }).click();
    await v3.waitForTimeout(2000);
    check(!!(await pickCenter(-30)), "戻すと左側にも点ができる");

    console.log("\n[5] 物体を回した後の 3D 計測");
    await v3.getByTestId("viewer3d-point-toggle").click();
    await v3.getByRole("button", { name: /^(表示|View)$/ }).click();
    await v3.getByRole("button", { name: /回転モード/ }).hover();
    await v3.getByRole("button", { name: /Trackball Actor/ }).click();
    await v3.mouse.move(center.x, center.y);
    await v3.mouse.down();
    await v3.mouse.move(center.x + 90, center.y + 40, { steps: 8 });
    await v3.mouse.up();
    await v3.waitForTimeout(1500);
    await v3.getByRole("button", { name: /3D 計測/ }).click();
    // 回転で球は画面上を移る。描かれている範囲の中心を探して押す
    const shot = (await v3.screenshot({ clip: area })).toString("base64");
    const ball = await v3.evaluate(async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
      let x0 = 1e9, x1 = 0, y0 = 1e9, y1 = 0;
      // 左上の凡例と右下の向きの表示は除く
      for (let y = 200; y < bmp.height - 200; y++)
        for (let x = 200; x < bmp.width - 200; x++)
          if (px[(y * bmp.width + x) * 4] > 60) {
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          }
      return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0 };
    }, shot);
    const at = (dx: number, dy: number) => ({ x: area.x + ball.x + dx * ball.w, y: area.y + ball.y + dy * ball.w });
    const clicks = [at(-0.15, 0), at(0.15, 0.08)];
    for (const c of clicks) {
      await v3.mouse.click(c.x, c.y);
      await v3.waitForTimeout(1200);
    }
    const scene = (await v3.evaluate(`window.__graphyDebug.getScene3d()`)) as { measurements: { a: number[]; b: number[] }[] };
    const m = scene.measurements[0];
    check(!!m && Math.abs(dist(m.a, C) - R_CORE) <= 1.5 && Math.abs(dist(m.b, C) - R_CORE) <= 1.5, "両端は患者座標で芯の表面", m && [dist(m.a, C), dist(m.b, C)]);
    const ends = await v3.locator('circle[fill="#ffd24a"]').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    check(ends.length === 2 && clicks.every((c, i) => Math.hypot(ends[i].x - c.x, ends[i].y - c.y) <= 3), "線の端はクリックした画面位置", { ends, clicks });
    await v3.screenshot({ path: path.join(OUT, "ruler-rotated.png") });
  } finally {
    await d.stop().catch(() => {});
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();
