/*
 * 2D で重ねた PET が、3D ビューアの直交断面に同じ位置・色・濃さで出ることと、
 * MPR の 3D パネルを重ねたシリーズだけの MIP に切り替えられることを、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/viewer3dFusionCheck.ts
 * 前提: backend jar・python（numpy・pydicom）。出力は automator/.results/viewer3d-fusion-check/。
 *
 * 判定の根拠: 視点は平行投影なので、画面の画素の患者座標は視点の値から決まる。
 * 断面は前景の値が患者座標の 1 次式なので色の正解が決まる。MIP は非対称な位置の明るい箱 2 つの位置と明るさで見る。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-fusion-check");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ONLY = (process.env.FUSION_CASES ?? "plain,tilt,frame,hot").split(",");

interface Case { dir: string; count: number; ptSeries: string }
type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const n = Math.hypot(...a);
  return [a[0] / n, a[1] / n, a[2] / n];
};
const round = (v: number[]) => v.map((x) => Math.round(x * 10) / 10);

interface Camera { position: number[]; focalPoint: number[]; viewUp: number[]; parallelScale: number }
interface Shot { w: number; h: number; data: Buffer }

/** 要素を撮って画素を読む。 */
async function shoot(p: Page, testId: string, file?: string): Promise<Shot> {
  const png = await p.getByTestId(testId).screenshot(file ? { path: path.join(OUT, file) } : {});
  // 画素は base64 で受け取る（数値の配列で返すと 1 枚に十数秒かかる）
  const r = (await p.evaluate(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64,${png.toString("base64")}";
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let text = "";
    for (let i = 0; i < d.length; i += 32768) text += String.fromCharCode.apply(null, d.subarray(i, i + 32768));
    return { w: c.width, h: c.height, data: btoa(text) };
  })()`)) as { w: number; h: number; data: string };
  return { w: r.w, h: r.h, data: Buffer.from(r.data, "base64") };
}
const rgb = (s: Shot, x: number, y: number): V3 => {
  const q = (Math.round(y) * s.w + Math.round(x)) * 4;
  return [s.data[q], s.data[q + 1], s.data[q + 2]];
};

function view(camera: Camera, shot: Shot) {
  const d = unit(camera.focalPoint.map((v, i) => v - camera.position[i]) as V3);
  const right = unit(cross(d, camera.viewUp as V3));
  const up = cross(right, d);
  const mm = (2 * camera.parallelScale) / shot.h;
  const focal = camera.focalPoint as V3;
  return {
    mm, d,
    screen: (p: V3): [number, number] => {
      const r = p.map((v, i) => v - focal[i]) as V3;
      return [shot.w / 2 + dot(r, right) / mm - 0.5, shot.h / 2 - dot(r, up) / mm - 0.5];
    },
    /** 画素の視線が平面（点 o・法線 n）と交わる患者座標。 */
    world: (x: number, y: number, o: V3, n: V3): V3 => {
      const a = (x + 0.5 - shot.w / 2) * mm, b = (shot.h / 2 - y - 0.5) * mm;
      const q = focal.map((v, i) => v + a * right[i] + b * up[i]) as V3;
      const t = dot(o.map((v, i) => v - q[i]) as V3, n) / dot(d, n);
      return q.map((v, i) => v + t * d[i]) as V3;
    },
  };
}

async function waitFor(cond: () => Promise<boolean>, ms = 25_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond().catch(() => false)) return true;
    await sleep(400);
  }
  return false;
}

async function openStudy(main: Page): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await openFirstSeriesInViewer(main, createStepRecorder());
}

async function openFused2d(driver: DesktopDriver, main: Page): Promise<Page> {
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("dialog", (d) => void d.accept());
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3_000);
  const tile = v.getByTestId("series-viewer-root").first();
  const box = (await tile.boundingBox())!;
  await v.getByText(/PT foreground/).first().dragTo(tile, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
  await v.waitForTimeout(3_000);
  if (!(await v.getByTestId("fusion-blend").count())) await v.getByTestId("series-controls-toggle").first().click();
  await v.getByTestId("fusion-blend").waitFor({ timeout: 15_000 });
  await v.waitForTimeout(1_500);
  return v;
}

async function pickLut(driver: DesktopDriver, v: Page): Promise<{ name: string; r: number[]; g: number[]; b: number[] }> {
  await v.getByTestId("fusion-blend").locator("xpath=..").getByRole("button", { name: "LUT", exact: true }).click();
  await v.getByTestId("lut-dialog").waitFor();
  const names = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/luts`)).json()) as string[];
  const name = names.find((n) => /fire|hot|jet|spectrum/i.test(n)) ?? names[0];
  await v.getByTestId("lut-dialog").locator(`[data-lut="${name}"]`).dblclick();
  await v.waitForTimeout(1_000);
  const lut = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/luts/${encodeURIComponent(name)}`)).json()) as { r: number[]; g: number[]; b: number[] };
  return { name, ...lut };
}

const setSuv = (v: Page, series: string, scale: number | null) =>
  v.evaluate(`import("/src/viewer/suvStore.ts").then((m) => m.setSuv(${JSON.stringify(series)}, ${scale === null ? "null" : `{ scale: ${scale}, unit: "SUVbw", type: "bw" }`}))`);

// ───────────────────────── 3D ビューアの直交断面 ─────────────────────────

const field = (p: V3) => 40000 + 100 * p[0] + 150 * p[1] + 200 * p[2];
/** 前景の中（縁の 1 画素ぶんは除く）／外。 */
const where = (p: V3, shift: V3): "in" | "out" | "edge" => {
  const q = [p[0] - shift[0], p[1] - shift[1], p[2] - shift[2]];
  const lo = [-30, -90, -50], hi = [-30 + 39 * 3, -90 + 49 * 3.5, 50], half = [1.5, 1.75, 2];
  if (q.every((v, i) => v >= lo[i] && v <= hi[i])) return "in";
  return q.some((v, i) => v < lo[i] - half[i] - 0.6 || v > hi[i] + half[i] + 0.6) ? "out" : "edge";
};

interface Geom { dims: number[]; spacing: number[]; origin: number[]; direction: number[] }
const geomOf = (p: Page) => p.evaluate(`(() => {
  const g = window.__graphyDebug.getViewer3dVolume();
  return { dims: g.dims, spacing: g.spacing, origin: g.origin, direction: g.direction };
})()`) as Promise<Geom>;

/** 面の名前 → 添字の法線軸と、正面から見る視点。 */
const PLANES = {
  axial: { axis: 2, direction: [0, 0, 1] as V3, up: [0, -1, 0] as V3 },
  sagittal: { axis: 0, direction: [1, 0, 0] as V3, up: [0, 0, 1] as V3 },
  coronal: { axis: 1, direction: [0, 1, 0] as V3, up: [0, 0, 1] as V3 },
};
type PlaneName = keyof typeof PLANES;

const camera3d = (p: Page) => p.evaluate(`window.__graphyDebug.getViewer3dState()`) as Promise<Camera>;
async function look(p: Page, plane: PlaneName): Promise<void> {
  const s = PLANES[plane];
  await p.evaluate(`window.__graphyDebug.applyViewer3dCamera(${JSON.stringify({ direction: s.direction, up: s.up, focalPoint: [0, 0, 0], distanceMm: 600, projection: "parallel", parallelScaleMm: 100 })})`);
  await p.waitForTimeout(700);
}

interface Sample { x: number; y: number; w: V3; under: V3 }
/** 重ね合わせを隠して撮った下の画像から、比べる点を決める。 */
async function samples(p: Page, plane: PlaneName, fraction: number, under: Shot): Promise<Sample[]> {
  const g = await geomOf(p);
  const axis = PLANES[plane].axis;
  const col = (a: number) => g.direction.slice(a * 3, a * 3 + 3) as V3;
  const index = Math.round(fraction * (g.dims[axis] - 1));
  const o = [0, 1, 2].map((i) => g.origin[i] + index * g.spacing[axis] * col(axis)[i]) as V3;
  const v = view(await camera3d(p), under);
  const out: Sample[] = [];
  for (let y = 90; y < under.h - 90; y += 7) {
    for (let x = 90; x < under.w - 90; x += 7) {
      const w = v.world(x, y, o, col(axis));
      const rel = w.map((q, i) => q - g.origin[i]) as V3;
      // 面の中（縁は除く）
      const inside = [0, 1, 2].filter((a) => a !== axis).every((a) => {
        const q = dot(rel, col(a));
        return q >= 2.5 && q <= (g.dims[a] - 1) * g.spacing[a] - 2.5;
      });
      if (inside) out.push({ x, y, w, under: rgb(under, x, y) });
    }
  }
  return out;
}

interface Mode { shift?: V3; lut?: { r: number[]; g: number[]; b: number[] }; map?: (v: number) => number; opacity?: number; blend?: "normal" | "difference" }
const gray = (v: number, center = 40000, width = 50000) => Math.max(0, Math.min(255, ((v - (center - width / 2)) / width) * 255));

interface Judge { inside: number; bad: number; outside: number; changed: number; worst: number }
function judge(shot: Shot, points: Sample[], m: Mode = {}): Judge {
  const shift = m.shift ?? [0, 0, 0], opacity = m.opacity ?? 0.5;
  const j: Judge = { inside: 0, bad: 0, outside: 0, changed: 0, worst: 0 };
  for (const s of points) {
    const at = where(s.w, shift);
    if (at === "edge") continue;
    const got = rgb(shot, s.x, s.y);
    if (at === "out") {
      j.outside++;
      if (got.some((c, i) => Math.abs(c - s.under[i]) > 3)) j.changed++;
      continue;
    }
    const g = Math.round((m.map ?? ((v) => gray(v)))(field([s.w[0] - shift[0], s.w[1] - shift[1], s.w[2] - shift[2]])));
    if (g < 2) continue;
    j.inside++;
    let diff = 255;
    for (const d of [-1, 0, 1]) {
      const q = Math.max(0, Math.min(255, g + d));
      const fg = m.lut ? [m.lut.r[q], m.lut.g[q], m.lut.b[q]] : [q, q, q];
      const want = fg.map((c, i) => (m.blend === "difference" ? Math.abs(s.under[i] - c) : c) * opacity + s.under[i] * (1 - opacity));
      diff = Math.min(diff, Math.max(...want.map((c, i) => Math.abs(c - got[i]))));
    }
    if (diff > 3) {
      j.bad++;
      j.worst = Math.max(j.worst, Math.round(diff));
    }
  }
  return j;
}
const good = (j: Judge) => j.inside > 100 && j.bad === 0 && j.changed === 0;

/** 下の CT の明るい箱が、視点の値から求めた位置にあるか（座標の読み方と、下の画像の向きの確認）。 */
function boxAgrees(points: Sample[]) {
  const out = { box: 0, bright: 0, rest: 0, falseBright: 0 };
  const lo = [5, -35, -8], hi = [35, -12, 22];
  for (const s of points) {
    const inner = s.w.every((v, i) => v >= lo[i] + 2.5 && v <= hi[i] - 2.5);
    const outer = s.w.some((v, i) => v < lo[i] - 2.5 || v > hi[i] + 2.5);
    if (inner) { out.box++; if (s.under[0] > 230) out.bright++; }
    else if (outer) { out.rest++; if (s.under[0] > 230) out.falseBright++; }
  }
  return out;
}

const toggle3dFusion = async (p: Page) => {
  await p.getByTestId("viewer3d-fusion-toggle").click();
  await p.waitForTimeout(800);
};
/** いま出ている重ね合わせを隠した画像（下）と、出した画像を撮る。 */
async function pair(p: Page, plane: PlaneName, fraction = 0.5, file?: string): Promise<{ shot: Shot; points: Sample[] }> {
  await look(p, plane);
  await toggle3dFusion(p);
  const under = await shoot(p, "viewer3d-view", file && `${file}-under.png`);
  const points = await samples(p, plane, fraction, under);
  await toggle3dFusion(p);
  const shot = await shoot(p, "viewer3d-view", file && `${file}.png`);
  return { shot, points };
}

async function open3d(driver: DesktopDriver, main: Page): Promise<Page> {
  const p = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("    [3d console]", m.text().slice(0, 300)); });
  await p.getByTestId("viewer3d-mode-ortho").waitFor({ state: "visible", timeout: 40_000 }).catch(async (e) => {
    await p.screenshot({ path: path.join(OUT, "open3d-timeout.png") });
    throw e;
  });
  await p.getByTestId("viewer3d-fusion-name").waitFor({ timeout: 30_000 });
  await p.getByTestId("viewer3d-mode-ortho").click();
  await p.waitForTimeout(2_500);
  return p;
}

async function sectionsFlow(driver: DesktopDriver, main: Page, v: Page, name: string, ptSeries: string, errors: string[]): Promise<void> {
  const p = await open3d(driver, main);
  p.on("pageerror", (e) => errors.push(`3D: ${e.message}`));
  for (const plane of Object.keys(PLANES) as PlaneName[]) {
    const { shot, points } = await pair(p, plane, 0.5, `${name}-3d-${plane}`);
    const j = judge(shot, points);
    check(good(j), `${name} ${plane}: 色が患者座標の式の値と一致し、前景の外は下の画像のまま`, j);
    const b = boxAgrees(points);
    check(b.box === 0 || (b.bright / b.box > 0.97 && b.falseBright / b.rest < 0.005), `${name} ${plane}: CT の箱が視点の式の位置にある`, b);
    if (plane === "axial") check(!good(judge(shot, points, { shift: [0, 8, 0] })), `${name}: 対照: 8 mm ずれた式とは一致しない`);
  }
  const notes = await p.getByTestId("viewer3d-fusion-unconfirmed").count();
  if (name === "frame") check(notes === 1, "frame: 座標系が違い位置合わせが無いので、注意が出る");
  else check(notes === 0, `${name}: 注意は出ない`);
  if (name !== "plain") {
    await p.close();
    return;
  }
  check(/BQML/.test(await p.getByTestId("viewer3d-fusion-note").innerText()), "窓と単位（BQML）が出る", await p.getByTestId("viewer3d-fusion-note").innerText());

  await p.screenshot({ path: path.join(OUT, "plain-3d-window.png") });

  // ── 断面の位置を動かす ──
  await p.getByTestId("viewer3d-ortho-z").fill("75");
  await p.waitForTimeout(800);
  const moved = await pair(p, "axial", 0.75, "plain-3d-slider");
  check(good(judge(moved.shot, moved.points)), "断面の位置を動かしても一致する（z=75%）", judge(moved.shot, moved.points));
  await p.getByTestId("viewer3d-ortho-z").fill("50");

  // ── ほかのモードには重ねない ──
  await p.getByTestId("viewer3d-mode-mip").click();
  await p.waitForTimeout(1_500);
  check(/Ortho/.test(await p.getByTestId("viewer3d-fusion-note").innerText()), "MIP では「直交断面にだけ」と出る", await p.getByTestId("viewer3d-fusion-note").innerText());
  const mipOn = await shoot(p, "viewer3d-view");
  await toggle3dFusion(p);
  const mipOff = await shoot(p, "viewer3d-view");
  await toggle3dFusion(p);
  check(mipOn.data.every((c, i) => Math.abs(c - mipOff.data[i]) <= 2), "MIP の画像は重ね合わせの有無で変わらない");
  await p.getByTestId("viewer3d-mode-ortho").click();
  await p.waitForTimeout(1_500);
  const back = await pair(p, "axial");
  check(good(judge(back.shot, back.points)), "直交断面へ戻ると重なる", judge(back.shot, back.points));

  // ── 2D の手動の位置合わせ・色・濃さ・重ね方に追従 ──
  await v.bringToFront();
  await v.getByTestId("fusion-adjust-toggle").click();
  await v.getByTestId("fusion-adjust-tx").fill("10");
  await v.getByTestId("fusion-adjust-ty").fill("-6");
  await v.waitForTimeout(1_000);
  await p.bringToFront();
  await p.waitForTimeout(2_000);
  const shift: V3 = [10, -6, 0];
  const shifted = await pair(p, "axial", 0.5, "plain-3d-shifted");
  check(good(judge(shifted.shot, shifted.points, { shift })), "2D で (10, -6, 0) mm ずらすと追随する", judge(shifted.shot, shifted.points, { shift }));
  check(!good(judge(shifted.shot, shifted.points)), "対照: ずらす前の式とは一致しない");

  await v.bringToFront();
  await v.getByTestId("fusion-adjust-tx").fill("0");
  await v.getByTestId("fusion-adjust-ty").fill("0");
  await v.getByTestId("fusion-blend").selectOption("difference");
  await v.locator('input[type="range"][min="0"][max="100"]').first().fill("80");
  const lut = await pickLut(driver, v);
  await p.bringToFront();
  await p.waitForTimeout(2_000);
  const colored = await pair(p, "coronal", 0.5, "plain-3d-lut");
  const mode: Mode = { lut, opacity: 0.8, blend: "difference" };
  await look(p, "coronal");
  await p.mouse.move(400, 400);
  await p.screenshot({ path: path.join(OUT, "plain-3d-window-lut.png") });
  check(good(judge(colored.shot, colored.points, mode)), `色の表（${lut.name}）・濃さ 80%・差分が当たる`, judge(colored.shot, colored.points, mode));

  await setSuv(v, ptSeries, 0.0001);
  await v.getByTestId("fusion-blend").selectOption("normal");
  await v.waitForTimeout(1_500);
  await p.bringToFront();
  await p.waitForTimeout(2_000);
  const suv = await pair(p, "axial", 0.5, "plain-3d-suv");
  const suvMode: Mode = { lut, opacity: 0.8, map: (x) => gray(x * 0.0001, 3.5, 7) };
  check(good(judge(suv.shot, suv.points, suvMode)), "SUV の窓（0〜7）で色が合う（1 回だけ掛かる）", judge(suv.shot, suv.points, suvMode));
  check(/SUVbw/.test(await p.getByTestId("viewer3d-fusion-note").innerText()), "単位が SUVbw", await p.getByTestId("viewer3d-fusion-note").innerText());
  await setSuv(v, ptSeries, null);

  // ── 2D で外す ──
  await v.bringToFront();
  await v.locator('button[title="Fusion 解除"], button[title="Remove Fusion"]').first().click();
  await p.bringToFront();
  check(await waitFor(async () => (await p.getByTestId("viewer3d-fusion-name").count()) === 0), "2D で外すと 3D の欄が消える");
  await look(p, "axial");
  const removed = await shoot(p, "viewer3d-view");
  const inside = back.points.filter((s) => where(s.w, [0, 0, 0]) === "in");
  check(inside.every((s) => rgb(removed, s.x, s.y).every((c, i) => Math.abs(c - s.under[i]) <= 3)), "断面も下の画像だけに戻る");
  await p.close();
}

// ───────────────────────── MPR の 3D パネル（前景の MIP） ─────────────────────────

const BOXES = { a: { lo: [15, -62, 18] as V3, hi: [27, -48, 30] as V3, value: 100000 }, b: { lo: [-18, 20, -34] as V3, hi: [-9, 34, -22] as V3, value: 60000 } };
const centre = (b: { lo: V3; hi: V3 }) => b.lo.map((v, i) => (v + b.hi[i]) / 2) as V3;

const mpr3d = (p: Page) => p.evaluate(`window.__graphyDebug.mpr3d()?.getState() ?? null`) as Promise<{ center: V3; camera: Camera } | null>;

interface MipLook { a: V3; b: V3; stray: number; lit: number; mirrored: number }
/** 2 つの箱の位置の明るさと、箱の外にある明るい画素の数。 */
async function readMip(p: Page, shift: V3, file?: string): Promise<MipLook> {
  await p.evaluate(`window.__graphyDebug.mpr3d().setMarkerVisible(false)`);
  await p.waitForTimeout(500);
  const shot = await shoot(p, "mpr-3d-view", file);
  const state = (await mpr3d(p))!;
  const v = view(state.camera, shot);
  await p.evaluate(`window.__graphyDebug.mpr3d().setMarkerVisible(true)`);
  const boxes = Object.values(BOXES).map((box) => {
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => v.screen([0, 1, 2].map((i) => ((n >> i) & 1 ? box.hi[i] + 4 : box.lo[i] - 4) + shift[i]) as V3));
    return [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
  });
  let stray = 0, lit = 0;
  // 上の見出し・下の案内とボタンの帯は除く
  for (let y = 75; y < shot.h - 34; y++) {
    for (let x = 0; x < shot.w; x++) {
      const c = rgb(shot, x, y);
      // 右下の向きの立方体は除く
      if (Math.max(...c) < 60 || (x > shot.w - 80 && y > shot.h - 80)) continue;
      lit++;
      if (!boxes.some((b) => x >= b[0] && x <= b[1] && y >= b[2] && y <= b[3])) stray++;
    }
  }
  const at = (w: V3) => rgb(shot, ...v.screen(w.map((q, i) => q + shift[i]) as V3));
  const a = centre(BOXES.a);
  // 負例: 画面の中で左右・上下を逆にした位置
  const [sx, sy] = v.screen(a.map((q, i) => q + shift[i]) as V3);
  return { a: at(a), b: at(centre(BOXES.b)), stray, lit, mirrored: Math.max(...rgb(shot, shot.w - 1 - sx, sy), ...rgb(shot, sx, shot.h - 1 - sy)) };
}

const label = (p: Page) => p.getByTestId("mpr-3d-source-label");
const near = (c: V3, want: number[], tol = 5) => c.every((v, i) => Math.abs(v - want[i]) <= tol);

async function mipFlow(driver: DesktopDriver, main: Page, v: Page, ptSeries: string, errors: string[]): Promise<void> {
  const p = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  p.on("pageerror", (e) => errors.push(`MPR: ${e.message}`));
  await p.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
  await p.getByTestId("mpr-fusion-name").waitFor({ timeout: 30_000 });
  await p.getByTestId("mpr-3d-toggle").click();
  await p.getByTestId("mpr-3d-source-fg").waitFor({ timeout: 30_000 });
  await p.waitForTimeout(2_000);
  check((await label(p).getAttribute("data-source")) === "background", "開いた直後は下の画像の MIP");
  const bgBefore = await shoot(p, "mpr-3d-view", "hot-mpr-0-background.png");

  await p.getByTestId("mpr-3d-source-fg").click();
  check(await waitFor(async () => (await label(p).getAttribute("data-source")) === "foreground"), "［重ねた画像］で前景の MIP になる");
  await p.waitForTimeout(1_500);
  const text = await label(p).innerText();
  check(/PT foreground/.test(text) && /BQML/.test(text) && /MIP/.test(text), "見出しに、前景の MIP・名前・単位が出る", text);
  check(Math.abs(Number(await label(p).getAttribute("data-mip-max")) - 100000) < 1, "投影する体積の最大値は 100000 BQML", await label(p).getAttribute("data-mip-max"));
  check((await label(p).getAttribute("data-mip-dims")) === "40x50x26", "格子は前景のボクセルと同じ（40x50x26）", await label(p).getAttribute("data-mip-dims"));
  const window = [...text.matchAll(/窓 ([\d.]+)〜([\d.]+)|Window ([\d.]+) to ([\d.]+)/g)][0];
  const lo = Number(window?.[1] ?? window?.[3]), hi = Number(window?.[2] ?? window?.[4]);
  check(lo === 0 && hi === 100000, "窓は 2D と同じ 0〜100000", [lo, hi]);

  for (const snap of ["cor", "sag", "ax"]) {
    await p.getByTestId(`mpr-3d-snap-${snap}`).click();
    const r = await readMip(p, [0, 0, 0], `hot-mpr-1-${snap}.png`);
    check(near(r.a, [255, 255, 255]) && near(r.b, [153, 153, 153]), `${snap}: 2 つの箱が患者座標の位置に、値どおりの明るさで出る`, [r.a, r.b]);
    check(r.lit > 100 && r.stray === 0, `${snap}: 箱の外に明るい画素が無い`, { lit: r.lit, stray: r.stray });
    check(r.mirrored < 40, `${snap}: 対照: 左右・上下を逆にした位置は暗い`, r.mirrored);
  }

  // ── 指した位置へ 3 面が移り、値が読める ──
  await p.getByTestId("mpr-3d-snap-cor").click();
  await p.waitForTimeout(500);
  const shot = await shoot(p, "mpr-3d-view");
  const cam = (await mpr3d(p))!.camera;
  const [sx, sy] = view(cam, shot).screen(centre(BOXES.a));
  const rect = (await p.getByTestId("mpr-3d-view").boundingBox())!;
  await p.mouse.dblclick(rect.x + sx + 0.5, rect.y + sy + 0.5);
  await p.waitForTimeout(1_500);
  const c = (await mpr3d(p))!.center;
  check(c.every((q, i) => q >= BOXES.a.lo[i] - 4 && q <= BOXES.a.hi[i] + 4), "MIP の明るい所のダブルクリックで、交点が箱の中へ移る", round(c));

  // ── 下の画像へ戻す（向きは変えない） ──
  await p.getByTestId("mpr-3d-source-bg").click();
  await p.waitForTimeout(2_000);
  check((await label(p).getAttribute("data-source")) === "background", "［下の画像］で戻る");
  const bg = await shoot(p, "mpr-3d-view", "hot-mpr-2-background.png");
  const bgView = view((await mpr3d(p))!.camera, bg);
  const ctBox = rgb(bg, ...bgView.screen([10, -20, 0]));
  check(Math.max(...ctBox) > 200 && bgView.d[1] > 0.99, "下の画像の MIP に CT の箱が出て、正面のまま", [ctBox, round(bgView.d)]);
  check(Math.max(...rgb(bg, ...bgView.screen(centre(BOXES.b)))) < 150 && bg.w === bgBefore.w, "前景の箱は残らない");
  await p.getByTestId("mpr-3d-source-fg").click();
  await waitFor(async () => (await label(p).getAttribute("data-source")) === "foreground");
  await p.waitForTimeout(1_500);

  // ── 2D の変更に追従 ──
  await v.bringToFront();
  await v.getByTestId("fusion-adjust-toggle").click();
  await v.getByTestId("fusion-adjust-tx").fill("10");
  await v.getByTestId("fusion-adjust-ty").fill("-6");
  await v.waitForTimeout(1_000);
  await p.bringToFront();
  await p.waitForTimeout(3_000);
  const moved = await readMip(p, [10, -6, 0], "hot-mpr-3-shifted.png");
  check(near(moved.a, [255, 255, 255]) && near(moved.b, [153, 153, 153]) && moved.stray === 0, "2D で (10, -6, 0) mm ずらすと MIP も動く", moved);

  await v.bringToFront();
  await v.getByTestId("fusion-adjust-tx").fill("0");
  await v.getByTestId("fusion-adjust-ty").fill("0");
  const lut = await pickLut(driver, v);
  await p.bringToFront();
  await p.waitForTimeout(3_000);
  const colored = await readMip(p, [0, 0, 0], "hot-mpr-4-lut.png");
  const of = (g: number) => [lut.r[g], lut.g[g], lut.b[g]];
  check(near(colored.a, of(255), 8) && near(colored.b, of(153), 8), `2D の色の表（${lut.name}）が当たる`, [colored.a, of(255), colored.b, of(153)]);

  await setSuv(v, ptSeries, 0.0001);
  await v.waitForTimeout(1_500);
  await p.bringToFront();
  check(await waitFor(async () => Math.abs(Number(await label(p).getAttribute("data-mip-max")) - 10) < 1e-3), "SUV にすると投影する値も SUV（最大 10、1 回だけ掛かる）", await label(p).getAttribute("data-mip-max"));
  check(/SUVbw/.test(await label(p).innerText()), "見出しの単位が SUVbw", await label(p).innerText());
  await p.screenshot({ path: path.join(OUT, "hot-mpr-5-suv.png") });
  await setSuv(v, ptSeries, null);

  await v.bringToFront();
  await v.locator('button[title="Fusion 解除"], button[title="Remove Fusion"]').first().click();
  await p.bringToFront();
  check(await waitFor(async () => (await p.getByTestId("mpr-3d-source-fg").count()) === 0 && (await label(p).getAttribute("data-source")) === "background"), "2D で外すと下の画像に戻り、切り替えが消える");
  await p.close();
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const cases = JSON.parse(execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "mprFusionSynth.py"), path.join(OUT, "data")],
    { encoding: "utf8" })) as Record<string, Case>;
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  const errors: string[] = [];
  try {
    await driver.start();
    const main = driver.page;
    await waitForMainScreenReady(main, 60_000);
    for (const name of ONLY) {
      const c = cases[name];
      console.log(`\n=== ${name} ===`);
      await resetDb(driver.ports.http);
      check((await importPaths(driver.ports.http, [c.dir])).imported === c.count, `${name}: CT と PT を取り込めた`);
      await openStudy(main);
      const v = await openFused2d(driver, main);
      v.on("pageerror", (e) => errors.push(`2D: ${e.message}`));
      if (name === "hot") await mipFlow(driver, main, v, c.ptSeries, errors);
      else await sectionsFlow(driver, main, v, name, c.ptSeries, errors);
      await v.close();
    }
    check(errors.length === 0, "画面のエラーが無い", errors.slice(0, 5));
  } finally {
    await driver.stop();
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(failures.length ? 1 : 0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
