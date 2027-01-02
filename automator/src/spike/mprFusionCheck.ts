/*
 * 2D で重ねた PET が、MPR と Slicer の断面にも同じ位置・色・濃さで出ることを、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/mprFusionCheck.ts
 * 前提: backend jar・python（numpy・pydicom）。出力は automator/.results/mpr-fusion-check/。
 *
 * 判定の根拠: 前景の値は患者座標の 1 次式なので、画面の画素の患者座標が分かれば色と値の正解が決まる。
 * 画素の患者座標の読み方は、重ね合わせとは別に描かれる CT の明るい箱の位置で確かめる。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mpr-fusion-check");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ONLY = (process.env.FUSION_CASES ?? "plain,tilt,uneven,frame").split(",");

interface Case { dir: string; count: number; ptSeries: string }
type V3 = [number, number, number];

const field = (p: V3) => 40000 + 100 * p[0] + 150 * p[1] + 200 * p[2];
/** 窓 40000/50000 の灰色の段。 */
const gray = (v: number, center = 40000, width = 50000) => Math.max(0, Math.min(255, ((v - (center - width / 2)) / width) * 255));

/** 画面から読んだ 1 面ぶん: 断面の式、重ね合わせの色、下の画像の濃さ（間引いた点）。 */
interface Sample { x: number; y: number; w: V3; rgba: number[]; base: number }
interface Pane { painted: number; opacity: string; blend: string; samples: Sample[] }

const readPane = (p: Page, pane: number): Promise<Pane> =>
  p.evaluate(`(() => {
    const host = document.querySelectorAll('[data-testid="mpr-viewport"]')[${pane}];
    const over = host.querySelector('[data-testid="mpr-fusion-overlay"]');
    const base = Array.from(host.querySelectorAll("canvas")).find((c) => !c.dataset.testid);
    const s = over.dataset.section ? JSON.parse(over.dataset.section) : null;
    const out = { painted: Number(over.dataset.painted), opacity: over.style.opacity, blend: over.style.mixBlendMode, samples: [] };
    if (!s || !out.painted) return out;
    const w = over.width, h = over.height;
    const o = over.getContext("2d").getImageData(0, 0, w, h).data;
    const copy = document.createElement("canvas");
    copy.width = w; copy.height = h;
    const cx = copy.getContext("2d");
    cx.drawImage(base, 0, 0, w, h);
    const g = cx.getImageData(0, 0, w, h).data;
    for (let y = 5; y < h - 5; y += 9) for (let x = 5; x < w - 5; x += 9) {
      const q = (y * w + x) * 4;
      out.samples.push({
        x, y, base: g[q], rgba: [o[q], o[q + 1], o[q + 2], o[q + 3]],
        w: [0, 1, 2].map((i) => s.origin[i] + (x + 0.5) * s.du[i] + (y + 0.5) * s.dv[i]),
      });
    }
    return out;
  })()`) as Promise<Pane>;

const painted = (p: Page) =>
  p.evaluate(() => Array.from(document.querySelectorAll('[data-testid="mpr-fusion-overlay"]'), (c) => Number((c as HTMLElement).dataset.painted)));

async function waitFor(cond: () => Promise<boolean>, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond().catch(() => false)) return true;
    await sleep(300);
  }
  return false;
}

/** 前景の中（縁の 1 画素ぶんは除く）／外。shift は 2D の手動の平行移動。 */
const where = (p: V3, shift: V3): "in" | "out" | "edge" => {
  const q = [p[0] - shift[0], p[1] - shift[1], p[2] - shift[2]];
  const lo = [-30, -90, -50], hi = [-30 + 39 * 3, -90 + 49 * 3.5, 50], half = [1.5, 1.75, 2];
  if (q.every((v, i) => v >= lo[i] && v <= hi[i])) return "in";
  return q.some((v, i) => v < lo[i] - half[i] - 0.3 || v > hi[i] + half[i] + 0.3) ? "out" : "edge";
};

interface Judge { inside: number; bad: number; outside: number; leaked: number; worst: number }
/** 色が「その患者座標の式の値を、窓と色の表に通したもの」かを数える。 */
function judge(pane: Pane, shift: V3 = [0, 0, 0], lut?: { r: number[]; g: number[]; b: number[] }, map = (v: number) => gray(v)): Judge {
  const j: Judge = { inside: 0, bad: 0, outside: 0, leaked: 0, worst: 0 };
  for (const s of pane.samples) {
    const at = where(s.w, shift);
    if (at === "edge") continue;
    if (at === "out") {
      j.outside++;
      if (s.rgba[3]) j.leaked++;
      continue;
    }
    const want = map(field([s.w[0] - shift[0], s.w[1] - shift[1], s.w[2] - shift[2]]));
    if (want < 2) continue;
    j.inside++;
    const g = Math.round(want);
    const expected = lut ? [lut.r[g], lut.g[g], lut.b[g]] : [g, g, g];
    let diff = 255;
    // 段の丸めは 1 段まで
    for (const d of [-1, 0, 1]) {
      const q = Math.max(0, Math.min(255, g + d));
      const e = lut ? [lut.r[q], lut.g[q], lut.b[q]] : [q, q, q];
      diff = Math.min(diff, Math.max(...e.map((v, i) => Math.abs(v - s.rgba[i]))));
    }
    const ok = s.rgba[3] === 255 && diff <= 1;
    if (!ok) {
      j.bad++;
      j.worst = Math.max(j.worst, Math.max(...expected.map((v, i) => Math.abs(v - s.rgba[i]))));
    }
  }
  return j;
}
const good = (j: Judge) => j.inside > 100 && j.bad === 0 && j.leaked === 0;

/** 下の CT の明るい箱が、断面の式が示す位置にあるか（座標の読み方の確認）。 */
function boxAgrees(pane: Pane): { box: number; bright: number; rest: number; falseBright: number } {
  const out = { box: 0, bright: 0, rest: 0, falseBright: 0 };
  const lo = [5, -35, -8], hi = [35, -12, 22];
  for (const s of pane.samples) {
    const inner = s.w.every((v, i) => v >= lo[i] + 2.5 && v <= hi[i] - 2.5);
    const outer = s.w.some((v, i) => v < lo[i] - 2.5 || v > hi[i] + 2.5);
    if (inner) { out.box++; if (s.base > 230) out.bright++; }
    else if (outer) { out.rest++; if (s.base > 230) out.falseBright++; }
  }
  return out;
}

/** 面の上の何点かを指して、帯の値が式の値と合うかを見る。 */
async function hoverCheck(mpr: Page, pane: number, shift: V3 = [0, 0, 0], scale = 1): Promise<{ asked: number; wrong: unknown[]; unit: string }> {
  const s = await readPane(mpr, pane);
  const inside = s.samples.filter((x) => where(x.w, shift) === "in");
  const picked = inside.filter((_, i) => i % Math.max(1, Math.floor(inside.length / 6)) === 0).slice(0, 6);
  const geo = await mpr.evaluate((pane) => {
    const host = document.querySelectorAll('[data-testid="mpr-viewport"]')[pane];
    const r = (host.querySelector('[data-testid="mpr-fusion-overlay"]') as HTMLElement).getBoundingClientRect();
    return { left: r.left, top: r.top, section: JSON.parse((host.querySelector('[data-testid="mpr-fusion-overlay"]') as HTMLElement).dataset.section!) };
  }, pane);
  const wrong: unknown[] = [];
  let unit = "";
  for (const q of picked) {
    const cx = Math.round(geo.left + q.x + 0.5), cy = Math.round(geo.top + q.y + 0.5);
    await mpr.mouse.move(cx, cy);
    await sleep(80);
    const el = mpr.getByTestId("mpr-fusion-value");
    const value = Number(await el.getAttribute("data-value"));
    unit = (await el.innerText()).replace(/^[\d.e+-]+\s*/, "");
    // 指した画面の点の患者座標
    const p = [0, 1, 2].map((i) => geo.section.origin[i] + (cx - geo.left) * geo.section.du[i] + (cy - geo.top) * geo.section.dv[i]) as V3;
    const want = field([p[0] - shift[0], p[1] - shift[1], p[2] - shift[2]]) * scale;
    // 画面の 1 画素ぶんの勾配と、保存の丸め
    const tol = (200 * Math.hypot(geo.section.du[0], geo.section.du[1], geo.section.du[2]) + 3) * scale;
    if (!(Math.abs(value - want) <= tol)) wrong.push({ p, value, want, tol });
  }
  return { asked: picked.length, wrong, unit };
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

async function openMpr(driver: DesktopDriver, main: Page): Promise<Page> {
  const mpr = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
  await mpr.waitForTimeout(2_000);
  return mpr;
}

async function checkPanes(mpr: Page, label: string, shift: V3 = [0, 0, 0], min = 3): Promise<Pane[]> {
  const panes: Pane[] = [];
  for (const [i, plane] of ["axial", "sagittal", "coronal"].entries()) {
    const pane = await readPane(mpr, i);
    panes.push(pane);
    const j = judge(pane, shift);
    if (i < min) check(good(j), `${label} ${plane}: 色が患者座標の式の値と一致し、前景の外は透明`, j);
  }
  return panes;
}

async function plainFlow(driver: DesktopDriver, main: Page, v: Page, mpr: Page, errors: string[], ptSeries: string): Promise<void> {
  // ── 既定のまま ──
  const panes = await checkPanes(mpr, "plain（既定のまま）");
  check(panes.every((p) => p.opacity === "0.5" && (p.blend === "normal" || p.blend === "")), "濃さと重ね方が 2D の既定と同じ", panes.map((p) => [p.opacity, p.blend]));
  check((await mpr.getByTestId("mpr-fusion-unconfirmed").count()) === 0, "座標系が同じなら注意は出ない");
  panes.forEach((p, i) => {
    const b = boxAgrees(p);
    check(b.box === 0 || (b.bright / b.box > 0.98 && b.falseBright / b.rest < 0.002), `CT の箱が断面の式の位置にある（面 ${i}）`, b);
  });
  check(panes.some((p) => boxAgrees(p).box > 10), "少なくとも 1 面が CT の箱を切る");
  check(!good(judge(panes[0], [6, 0, 0])), "対照: 6 mm ずれた式とは一致しない");
  for (let i = 0; i < 3; i++) {
    const h = await hoverCheck(mpr, i);
    check(h.asked >= 4 && h.wrong.length === 0 && h.unit === "BQML", `面 ${i}: 指した位置の値（${h.asked} 点・単位 BQML）`, h.wrong.length ? h.wrong.slice(0, 3) : h.unit);
  }
  await mpr.screenshot({ path: path.join(OUT, "plain-1-mpr.png") });
  await v.screenshot({ path: path.join(OUT, "plain-0-2d.png") });

  // ── 隠す ──
  await mpr.getByTestId("mpr-fusion-toggle").click();
  check(await waitFor(async () => (await painted(mpr)).every((n) => n === 0)), "［表示］で 3 面とも消える", await painted(mpr));
  await mpr.screenshot({ path: path.join(OUT, "plain-2-hidden.png") });
  await mpr.getByTestId("mpr-fusion-toggle").click();
  check(await waitFor(async () => (await painted(mpr)).every((n) => n > 0)), "もう一度押すと出る", await painted(mpr));

  // ── 2D の手動の位置合わせに追従 ──
  await v.bringToFront();
  await v.getByTestId("fusion-adjust-toggle").click();
  await v.getByTestId("fusion-adjust-tx").fill("10");
  await v.getByTestId("fusion-adjust-ty").fill("-6");
  await v.waitForTimeout(1_000);
  await mpr.bringToFront();
  const shift: V3 = [10, -6, 0];
  await waitFor(async () => good(judge(await readPane(mpr, 0), shift)));
  await checkPanes(mpr, "2D で (10, -6, 0) mm ずらした後", shift);
  check(!good(judge(await readPane(mpr, 0))), "対照: ずらす前の式とは一致しない");
  const h = await hoverCheck(mpr, 0, shift);
  check(h.asked >= 4 && h.wrong.length === 0, "ずらした後の値", h.wrong.slice(0, 3));
  await mpr.screenshot({ path: path.join(OUT, "plain-3-shifted.png") });

  // ── 色・濃さ・重ね方に追従 ──
  await v.bringToFront();
  await v.getByTestId("fusion-adjust-tx").fill("0");
  await v.getByTestId("fusion-adjust-ty").fill("0");
  await v.getByTestId("fusion-blend").selectOption("difference");
  await v.locator('input[type="range"][min="0"][max="100"]').first().fill("80");
  // 重ね合わせの帯の LUT（道具箱の LUT は背景の色の表）
  await v.getByTestId("fusion-blend").locator("xpath=..").getByRole("button", { name: "LUT", exact: true }).click();
  await v.getByTestId("lut-dialog").waitFor();
  const names = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/luts`)).json()) as string[];
  const name = names.find((n) => /fire|hot|jet|spectrum/i.test(n)) ?? names[0];
  await v.getByTestId("lut-dialog").locator(`[data-lut="${name}"]`).dblclick();
  await v.waitForTimeout(1_000);
  await v.screenshot({ path: path.join(OUT, "plain-4-2d-lut.png") });
  const lut = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/luts/${encodeURIComponent(name)}`)).json()) as { r: number[]; g: number[]; b: number[] };
  await mpr.bringToFront();
  await waitFor(async () => good(judge(await readPane(mpr, 0), [0, 0, 0], lut)));
  const colored = await readPane(mpr, 0);
  check(good(judge(colored, [0, 0, 0], lut)), `2D で選んだ色の表（${name}）が当たる`, judge(colored, [0, 0, 0], lut));
  check(colored.opacity === "0.8" && colored.blend === "difference", "濃さ 80%・差分が当たる", [colored.opacity, colored.blend]);
  await mpr.screenshot({ path: path.join(OUT, "plain-5-lut.png") });

  // ── 2D で SUV にする → 1 回だけ掛かる ──
  const scale = 0.0001;
  await v.evaluate(`import("/src/viewer/suvStore.ts").then((m) => m.setSuv(${JSON.stringify(ptSeries)}, { scale: ${scale}, unit: "SUVbw", type: "bw" }))`);
  await v.waitForTimeout(1_500);
  await mpr.bringToFront();
  const suv = (x: number) => gray(x * scale, 3.5, 7);
  await waitFor(async () => good(judge(await readPane(mpr, 0), [0, 0, 0], lut, suv)));
  check(good(judge(await readPane(mpr, 0), [0, 0, 0], lut, suv)), "SUV の窓（0〜7）で色が合う", judge(await readPane(mpr, 0), [0, 0, 0], lut, suv));
  const hs = await hoverCheck(mpr, 0, [0, 0, 0], scale);
  check(hs.asked >= 4 && hs.wrong.length === 0 && hs.unit === "SUVbw", "値は SUV（1 回だけ掛かる）", hs.wrong.length ? hs.wrong.slice(0, 3) : hs.unit);
  await mpr.screenshot({ path: path.join(OUT, "plain-6-suv.png") });
  await v.evaluate(`import("/src/viewer/suvStore.ts").then((m) => m.setSuv(${JSON.stringify(ptSeries)}, null))`);
  await v.getByTestId("fusion-blend").selectOption("normal");
  await sleep(1_500);
  await waitFor(async () => good(judge(await readPane(mpr, 0), [0, 0, 0], lut)));

  // ── 斜めの向き: 十字線の回転つまみを引く ──
  await mpr.bringToFront();
  const cell = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
  const cx = cell.x + cell.width / 2, cy = cell.y + cell.height / 2;
  await mpr.mouse.move(cx + 180, cy + 30);
  await mpr.mouse.move(cx + 200, cy, { steps: 6 });
  await mpr.waitForTimeout(800);
  const handle = await mpr.evaluate(() => {
    const c = Array.from(document.querySelectorAll('[data-testid="mpr-viewport"]')[0].querySelectorAll("svg circle"))
      .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.width < 24);
    const right = c.sort((a, b) => b.x - a.x)[0];
    return right ? { x: right.x + right.width / 2, y: right.y + right.height / 2 } : null;
  });
  check(!!handle, "回転のつまみが見つかる", handle);
  if (handle) {
    const a = Math.atan2(handle.y - cy, handle.x - cx) + 0.5, r = Math.hypot(handle.x - cx, handle.y - cy);
    await mpr.mouse.move(handle.x, handle.y);
    await mpr.mouse.down();
    await mpr.mouse.move(cx + r * Math.cos(a), cy + r * Math.sin(a), { steps: 10 });
    await mpr.mouse.up();
    await mpr.waitForTimeout(2_000);
  }
  let oblique = 0;
  for (const i of [1, 2]) {
    const pane = await readPane(mpr, i);
    const j = judge(pane, [0, 0, 0], lut);
    const s = pane.samples;
    const a = s[0]?.w, b = s[s.length - 1]?.w;
    // 斜め: 断面の 2 点の差が、3 軸すべてに成分を持つ
    if (a && b && a.every((q, k) => Math.abs(q - b[k]) > 5)) oblique++;
    check(good(j), `斜めの面 ${i}: 色が患者座標の式の値と一致する`, j);
    const h2 = await hoverCheck(mpr, i);
    check(h2.asked >= 4 && h2.wrong.length === 0, `斜めの面 ${i}: 指した位置の値`, h2.wrong.slice(0, 3));
  }
  check(oblique === 2, "2 面が斜めになっている", oblique);
  await mpr.screenshot({ path: path.join(OUT, "plain-7-oblique.png") });

  // ── Slicer ──
  const slicer = await driver.waitForNewPage(() => mpr.getByTestId("mpr-open-slicer").click(), (u) => u.includes("slicer"));
  slicer.on("pageerror", (e) => errors.push(`Slicer: ${e.message}`));
  await slicer.getByTestId("slicer-fusion-toggle").waitFor({ timeout: 90_000 });
  const read = () => slicer.evaluate(`(() => Array.from(document.querySelectorAll("canvas[data-fusion-painted]")).map((c) => {
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const s = JSON.parse(c.dataset.section);
    const out = [];
    for (let y = 5; y < c.height - 5; y += 9) for (let x = 5; x < c.width - 5; x += 9) {
      const q = (y * c.width + x) * 4;
      out.push({ rgb: [d[q], d[q + 1], d[q + 2]], w: [0, 1, 2].map((i) => s.origin[i] + (x + 0.5) * s.du[i] + (y + 0.5) * s.dv[i]) });
    }
    return { painted: Number(c.dataset.fusionPainted), out };
  }))()`) as Promise<{ painted: number; out: { rgb: number[]; w: V3 }[] }[]>;
  await waitFor(async () => (await read()).filter((p) => p.painted > 0).length === 3);
  const on = await read();
  await slicer.screenshot({ path: path.join(OUT, "plain-8-slicer.png") });
  await slicer.getByTestId("slicer-fusion-toggle").click();
  await waitFor(async () => (await read()).every((p) => p.painted === 0));
  const off = await read();
  check(on.length === 3 && on.every((p) => p.painted > 500) && off.every((p) => p.painted === 0), "Slicer の 3 面に出て、［表示］で消える", [on.map((p) => p.painted), off.map((p) => p.painted)]);
  on.forEach((p, i) => {
    let n = 0, bad = 0;
    p.out.forEach((s, k) => {
      if (where(s.w, [0, 0, 0]) !== "in") return;
      const g = Math.round(gray(field(s.w)));
      if (g < 2) return;
      n++;
      const under = off[i].out[k].rgb;
      // 濃さ 0.8・通常の重ね方
      const ok = [-1, 0, 1].some((d) => {
        const q = Math.max(0, Math.min(255, g + d));
        return [lut.r[q], lut.g[q], lut.b[q]].every((c, m) => Math.abs(s.rgb[m] - (c * 0.8 + under[m] * 0.2)) <= 2);
      });
      if (!ok) bad++;
    });
    check(n > 50 && bad === 0, `Slicer 面 ${i}: 色・濃さが患者座標の式の値と一致する`, { n, bad });
  });
  await slicer.close();

  // ── 2D で外す ──
  await v.bringToFront();
  await v.locator('button[title="Fusion 解除"], button[title="Remove Fusion"]').first().click();
  await mpr.bringToFront();
  check(await waitFor(async () => (await mpr.getByTestId("mpr-fusion-bar").count()) === 0 && (await painted(mpr)).every((n) => n === 0)), "2D で外すと MPR からも消える", await painted(mpr));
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
      const mpr = await openMpr(driver, main);
      mpr.on("pageerror", (e) => errors.push(`MPR: ${e.message}`));
      check(await waitFor(async () => (await painted(mpr)).filter((n) => n > 0).length === 3, 30_000), `${name}: 3 面すべてに重ね合わせが出る`, await painted(mpr));
      await mpr.waitForTimeout(1_000);
      // 十字線の層（SVG）が重ね合わせより上にある
      const under = await mpr.evaluate(() => Array.from(document.querySelectorAll('[data-testid="mpr-fusion-overlay"]'), (c) => {
        const svg = c.parentElement!.querySelector(":scope > svg");
        return !!svg && !!(c.compareDocumentPosition(svg) & Node.DOCUMENT_POSITION_FOLLOWING);
      }));
      check(under.length === 3 && under.every(Boolean), `${name}: 十字線は重ね合わせより上に描く`, under);
      if (name === "plain") {
        await plainFlow(driver, main, v, mpr, errors, c.ptSeries);
      } else {
        const panes = await checkPanes(mpr, name);
        panes.forEach((p, i) => {
          const b = boxAgrees(p);
          check(b.box === 0 || (b.bright / b.box > 0.97 && b.falseBright / b.rest < 0.005), `${name}: CT の箱が断面の式の位置にある（面 ${i}）`, b);
        });
        if (name === "tilt") check(/20\.0/.test(await mpr.locator("body").innerText()), "tilt: 背景は傾き補正されている");
        const notes = await mpr.getByTestId("mpr-fusion-unconfirmed").count();
        if (name === "frame") check(notes === 1, "frame: 座標系が違い位置合わせが無いので、注意が出る", await mpr.getByTestId("mpr-fusion-bar").innerText());
        else check(notes === 0, `${name}: 注意は出ない`);
        await mpr.screenshot({ path: path.join(OUT, `${name}-1-mpr.png`) });
      }
      await mpr.close();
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
