/*
 * 2D で表示中の塗りが、MPR と Slicer の断面に同じ場所・同じ色で出ることを、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/mprMaskCheck.ts
 * 前提: backend jar・python（numpy・pydicom）。出力は automator/.results/mpr-mask-check/。
 *
 * 判定の根拠: 合成 CT の画素は患者座標で決めた立体だけが明るい（番号 1 = 灰、番号 2 = 白）。塗りは
 * その立体そのものを SEG で 2D に取り込むので、断面の画像（塗りとは別の経路で描かれる）の濃さと、重ねた色が
 * 一致しなければ場所が違う。画像を左右反転した対照では一致しないことも見る。さらに、画面の座標の読み取りが
 * 示す患者座標の番号が、重ねた色と一致することを見る。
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "mpr-mask-check");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ONLY = (process.env.MASK_CASES ?? "plain,tilt,uneven,phase").split(",");

interface Case {
  dir: string; study: string; series: string; frameOfReference: string; iop: number[]; zs: number[];
  frames1: unknown[]; frames2: unknown[]; otherDir?: string; otherSeries?: string;
}

const inside = (v: number, a: number, b: number) => v >= a && v <= b;
/** mprMaskSynth.py の label_of と同じ。 */
function labelOf(x: number, y: number, z: number): number {
  if (inside(x, -6, 25) && inside(y, -26, 0) && inside(z, -6, 24)) return 2;
  const bar = inside(x, -30, -18) && inside(y, -30, 20) && inside(z, -20, 20);
  const foot = inside(x, -30, 25) && inside(y, 8, 20) && inside(z, -20, 2);
  return bar || foot ? 1 : 0;
}

async function exportSeg(port: number, c: Case): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/dicom/seg`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      studyInstanceUid: c.study, seriesInstanceUid: c.series, rows: 128, columns: 128,
      imageOrientationPatient: c.iop, pixelSpacing: [1, 1], sliceThickness: 2,
      frameOfReferenceUID: c.frameOfReference, seriesDescription: "mask seg",
      segments: [
        { number: 1, label: "Lshape", color: [255, 0, 0], description: null, frames: c.frames1 },
        { number: 2, label: "Block", color: [0, 255, 0], description: null, frames: c.frames2 },
      ],
      producer: null,
    }),
  });
  if (!res.ok) throw new Error(`SEG を作れない: ${res.status} ${await res.text()}`);
}

/**
 * 濃さの基準。画素 0 の所の濃さは窓で変わる（傾き補正や間隔が不揃いのときは自動の窓になり、黒ではない）ので、
 * 画像から取る: 8〜135 の濃さで画素の 1 割以上を占める値があればそれが画素 0、無ければ黒。番号 1（500）はその値と白の間の 5/9。
 */
const GRAY_LEVELS = `(grays) => {
  const hist = new Array(256).fill(0);
  for (const g of grays) hist[g]++;
  let zero = 0, best = grays.length / 10;
  for (let v = 9; v < 135; v++) if (hist[v] > best) { best = hist[v]; zero = v; }
  return { zero, one: zero + (255 - zero) * 5 / 9 };
}`;

/**
 * MPR の 1 面: 下の画像の濃さ（塗りとは別の描画）と、重ねた色を画素ごとに突き合わせる。
 * mirror は重ねた側だけ左右反転して読む（対照）。
 */
const compareMpr = (p: Page, pane: number, mirror = false) =>
  p.evaluate(({ pane, mirror, levels }) => {
    const host = document.querySelectorAll('[data-testid="mpr-viewport"]')[pane];
    const over = host.querySelector('[data-testid="mpr-mask-overlay"]') as HTMLCanvasElement;
    const base = Array.from(host.querySelectorAll("canvas")).find((c) => c !== over) as HTMLCanvasElement;
    const w = over.width, h = over.height;
    const o = over.getContext("2d")!.getImageData(0, 0, w, h).data;
    const copy = document.createElement("canvas");
    copy.width = w;
    copy.height = h;
    const cx = copy.getContext("2d")!;
    cx.drawImage(base, 0, 0, w, h);
    const g = cx.getImageData(0, 0, w, h).data;
    const grays: number[] = [];
    for (let i = 0; i < g.length; i += 4) grays.push(g[i]);
    const level = (0, eval)(levels)(grays);
    const out = { one: 0, oneHit: 0, two: 0, twoHit: 0, bg: 0, bgPainted: 0, painted: 0 };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const gray = g[(y * w + x) * 4];
        const q = (y * w + (mirror ? w - 1 - x : x)) * 4;
        const label = o[q + 3] === 0 ? 0 : o[q] > o[q + 1] ? 1 : 2;
        if (label) out.painted++;
        if (Math.abs(gray - level.one) <= 8) { out.one++; if (label === 1) out.oneHit++; }
        else if (gray >= 250) { out.two++; if (label === 2) out.twoHit++; }
        else if (gray <= 8 || Math.abs(gray - level.zero) <= 8) { out.bg++; if (label) out.bgPainted++; }
      }
    }
    return out;
  }, { pane, mirror, levels: GRAY_LEVELS });

type Cmp = Awaited<ReturnType<typeof compareMpr>>;
const ratio = (a: number, b: number) => (b ? a / b : 0);
const agree = (m: Cmp, min = 0.97) =>
  m.painted > 500 && m.one + m.two > 500 && ratio(m.oneHit + m.twoHit, m.one + m.two) >= min && ratio(m.bgPainted, m.bg) <= 0.005;
const show = (m: Cmp) => ({ painted: m.painted, cover1: +ratio(m.oneHit, m.one).toFixed(3), cover2: +ratio(m.twoHit, m.two).toFixed(3), bg: +ratio(m.bgPainted, m.bg).toFixed(4) });

const painted = (p: Page) =>
  p.evaluate(() => Array.from(document.querySelectorAll('[data-testid="mpr-mask-overlay"]'), (c) => Number((c as HTMLElement).dataset.painted)));

async function waitFor(cond: () => Promise<boolean>, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond().catch(() => false)) return true;
    await sleep(300);
  }
  return false;
}

/** 重ねた色の画素と、塗りの無い画素を指して、座標の読み取りが示す患者座標の番号と比べる。 */
async function probeCheck(mpr: Page, pane: number): Promise<{ asked: number; wrong: unknown[] }> {
  // tsx は入れ子の関数に __name を付けるので、画面側にも同じ名前を用意する
  await mpr.evaluate("globalThis.__name = (f) => f");
  const points = await mpr.evaluate((pane) => {
    const host = document.querySelectorAll('[data-testid="mpr-viewport"]')[pane];
    const over = host.querySelector('[data-testid="mpr-mask-overlay"]') as HTMLCanvasElement;
    const o = over.getContext("2d")!.getImageData(0, 0, over.width, over.height).data;
    const labelAt = (x: number, y: number) => {
      const q = (y * over.width + x) * 4;
      return o[q + 3] === 0 ? 0 : o[q] > o[q + 1] ? 1 : 2;
    };
    const r = over.getBoundingClientRect();
    const found: Record<number, [number, number, number][]> = { 0: [], 1: [], 2: [] };
    // 縁から 4 px 以上内側の点（境目では読み取りの丸めで番号が変わる）
    for (let y = 8; y < over.height - 8; y += 7) {
      for (let x = 8; x < over.width - 8; x += 7) {
        const v = labelAt(x, y);
        if ([[-4, 0], [4, 0], [0, -4], [0, 4], [-4, -4], [4, 4]].every(([dx, dy]) => labelAt(x + dx, y + dy) === v)) found[v].push([r.left + x + 0.5, r.top + y + 0.5, v]);
      }
    }
    return Object.values(found).flatMap((l) => l.filter((_, i) => i % Math.max(1, Math.floor(l.length / 8)) === 0).slice(0, 8));
  }, pane);
  const wrong: unknown[] = [];
  let asked = 0;
  for (const [x, y, v] of points) {
    await mpr.mouse.move(x, y);
    await sleep(60);
    const text = await mpr.getByTestId("mpr-readout").innerText();
    const m = /X\s*(-?[\d.]+)\s*Y\s*(-?[\d.]+)\s*Z\s*(-?[\d.]+)/.exec(text);
    if (!m) continue;
    const [px, py, pz] = [Number(m[1]), Number(m[2]), Number(m[3])];
    // 読み取りの丸め（0.1 mm）と最近傍の半ボクセル（面内 0.5・面外 2 mm）の幅の中に、その番号があるか
    const near = [-0.6, 0, 0.6].flatMap((dx) => [-0.6, 0, 0.6].flatMap((dy) => [-2, -1, 0, 1, 2].map((dz) => labelOf(px + dx, py + dy, pz + dz))));
    asked++;
    if (!near.includes(v)) wrong.push({ world: [px, py, pz], drawn: v, truth: labelOf(px, py, pz) });
  }
  return { asked, wrong };
}

/** 画面の中身を検索して開き直す。 */
async function openStudy(main: Page): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await openFirstSeriesInViewer(main, createStepRecorder());
}

async function open2d(driver: DesktopDriver, main: Page): Promise<Page> {
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("dialog", (d) => void d.accept());
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3_000);
  return v;
}

async function importSeg(v: Page): Promise<void> {
  const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  await v.mouse.click(canvas.x + 5, canvas.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await v.getByRole("button", { name: "SEG ⬆" }).click();
  await v.locator('[data-testid="roi-row"][data-kind="painted"]').nth(1).waitFor({ timeout: 60_000 });
  await v.waitForTimeout(1_500);
}

async function openMpr(driver: DesktopDriver, main: Page): Promise<Page> {
  const mpr = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
  await mpr.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 120_000 });
  await mpr.waitForTimeout(3_000);
  return mpr;
}

/**
 * 時相: 「時相ごと」で時相 2 に塗った塗りは、MPR の時相 2 の断面にだけ出る。2D 側の時相を替えても同じ。
 */
async function phaseCase(driver: DesktopDriver, main: Page, errors: string[]): Promise<void> {
  console.log("\n=== phase ===");
  const synth = JSON.parse(execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "segPhaseSynth.py"), path.join(OUT, "data", "phase")], { encoding: "utf8" })) as { d4: { dir: string } };
  await resetDb(driver.ports.http);
  const files = fs.readdirSync(synth.d4.dir).map((f) => path.join(synth.d4.dir, f));
  check((await importPaths(driver.ports.http, files)).imported === 12, "phase: 3 時相 × 4 枚を取り込めた");
  await openStudy(main);
  const v = await open2d(driver, main);
  v.on("pageerror", (e) => errors.push(`2D: ${e.message}`));
  const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  await v.mouse.click(canvas.x + 5, canvas.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
  await v.getByTestId("roi-mgr-phase-mode").selectOption("each");
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /ROI ブラシ|ROI brush/i }).first().click();
  await v.waitForTimeout(1_500);
  const phase2d = async (t: number) => { await v.getByTestId("dim-slider-other").fill(String(t)); await v.waitForTimeout(1_500); };
  await phase2d(1);
  const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  await v.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.45);
  await v.mouse.down();
  await v.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45, { steps: 8 });
  await v.mouse.up();
  await v.waitForTimeout(1_500);
  await v.screenshot({ path: path.join(OUT, "phase-1-2d.png") });

  const mpr = await openMpr(driver, main);
  mpr.on("pageerror", (e) => errors.push(`MPR: ${e.message}`));
  await mpr.getByTestId("mpr-phase-bar").waitFor({ timeout: 60_000 });
  const pos = () => mpr.getByTestId("mpr-phase-pos").getAttribute("data-index");
  const step = async (button: "next" | "prev", want: string) => {
    await mpr.getByTestId(`mpr-phase-${button}`).click();
    await waitFor(async () => (await pos()) === want, 30_000);
    await mpr.waitForTimeout(2_500);
  };
  const seen: number[][] = [];
  for (const t of [0, 1, 2]) {
    if (t) await step("next", String(t));
    else await mpr.waitForTimeout(2_500);
    seen.push(await painted(mpr));
    await mpr.screenshot({ path: path.join(OUT, `phase-2-mpr-t${t + 1}.png`) });
  }
  check(seen[0].every((n) => n === 0) && Math.max(...seen[1]) > 100 && seen[2].every((n) => n === 0), "phase: 塗りは時相 2 の断面にだけ出る（3 面）", seen);
  await step("prev", "1");
  await phase2d(0);
  await mpr.waitForTimeout(3_000);
  const while1 = await painted(mpr);
  check(Math.max(...while1) > 100, "phase: 2D が時相 1 を出していても、MPR の時相 2 には時相 2 の塗りが出る", while1);
  await step("prev", "0");
  check((await painted(mpr)).every((n) => n === 0), "phase: MPR の時相 1 には出ない", await painted(mpr));
  await mpr.close();
  await v.close();
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const cases = JSON.parse(execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3",
    ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "mprMaskSynth.py"), path.join(OUT, "data")],
    { encoding: "utf8", maxBuffer: 1 << 28 })) as Record<string, Case>;
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  const errors: string[] = [];
  try {
    await driver.start();
    const main = driver.page;
    await waitForMainScreenReady(main, 60_000);
    for (const name of ONLY.filter((n) => n !== "phase")) {
      const c = cases[name];
      console.log(`\n=== ${name} ===`);
      await resetDb(driver.ports.http);
      check((await importPaths(driver.ports.http, [c.dir])).imported === c.zs.length, `${name}: CT を取り込めた`);
      await exportSeg(driver.ports.http, c);
      await openStudy(main);
      const v = await open2d(driver, main);
      v.on("pageerror", (e) => errors.push(`2D: ${e.message}`));
      await importSeg(v);
      const mpr = await openMpr(driver, main);
      mpr.on("pageerror", (e) => errors.push(`MPR: ${e.message}`));

      check(await waitFor(async () => (await painted(mpr)).filter((n) => n > 0).length === 3, 30_000), `${name}: 3 面すべてに塗りが出る`, await painted(mpr));
      const items = await mpr.getByTestId("mpr-mask-item").allInnerTexts();
      check(JSON.stringify(items.sort()) === JSON.stringify(["Block", "Lshape"]), `${name}: 名前の一覧が 2 件`, items);
      await mpr.waitForTimeout(1_000);
      await mpr.screenshot({ path: path.join(OUT, `${name}-1-mpr.png`) });
      // 元の画像の DICOM の窓（450/900）が使われる。傾きの補正・補間で組み直した体積でも同じ。
      const source = await mpr.locator("[data-origin]").first().getAttribute("data-origin");
      check(source === "header", `${name}: 窓の出どころは DICOM`, source);
      if (name === "tilt") check(/20\.0/.test(await mpr.locator("body").innerText()), "tilt: ボリュームは傾き補正されている");
      for (const [i, plane] of ["axial", "sagittal", "coronal"].entries()) {
        const m = await compareMpr(mpr, i);
        check(agree(m), `${name} ${plane}: 重ねた色が下の画像の立体と一致する`, show(m));
        const mm = await compareMpr(mpr, i, true);
        check(!agree(mm), `${name} ${plane}: 対照（左右反転）では一致しない`, show(mm));
        const pr = await probeCheck(mpr, i);
        check(pr.asked >= 12 && pr.wrong.length === 0, `${name} ${plane}: 患者座標の番号と一致する（${pr.asked} 点）`, pr.wrong.slice(0, 4));
      }

      // Slicer: 隠したときの画像を下地にして、出したときの色を突き合わせる
      const slicer = await driver.waitForNewPage(() => mpr.getByTestId("mpr-open-slicer").click(), (u) => u.includes("slicer")).catch(() => null);
      if (!slicer) {
        check(false, `${name}: Slicer が開く`);
      } else {
        slicer.on("pageerror", (e) => errors.push(`Slicer: ${e.message}`));
        await slicer.getByTestId("slicer-mask-toggle").waitFor({ timeout: 90_000 });
        await slicer.waitForTimeout(2_000);
        const compareSlicer = async (label: string) => {
          const widths = await slicer.evaluate(() => Array.from(document.querySelectorAll("canvas")).filter((c) => (c as HTMLElement).dataset.maskPainted !== undefined).slice(0, 3).map((c) => c.width));
          const read = () => slicer.evaluate(() => Array.from(document.querySelectorAll("canvas")).filter((c) => (c as HTMLElement).dataset.maskPainted !== undefined).slice(0, 3)
            .map((c) => { const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; const out: number[] = []; for (let i = 0; i < d.length; i += 4) out.push(d[i], d[i + 1]); return out; }));
          const withMask = await read();
          await slicer.screenshot({ path: path.join(OUT, `${name}-2-slicer-${label}.png`) });
          await slicer.getByTestId("slicer-mask-toggle").click();
          await slicer.waitForTimeout(800);
          const without = await read();
          await slicer.getByTestId("slicer-mask-toggle").click();
          await slicer.waitForTimeout(800);
          check(withMask.length === 3, `${name} Slicer ${label}: 3 面がある`, withMask.length);
          const levels = await slicer.evaluate(({ src, panes }) => panes.map((d) => (0, eval)(src)(d.filter((_, i) => i % 2 === 0))), { src: GRAY_LEVELS, panes: without });
          // 境目の位置: 緑の塗りの外接矩形と、画像の番号 2 の立体（半値超）の外接矩形が 1 画素以内
          if (name === "plain") {
            withMask.forEach((rg, pane) => {
              const w = widths[pane];
              const box = (keep: (i: number) => boolean) => {
                const b = [1e9, -1, 1e9, -1];
                for (let i = 0; i < rg.length; i += 2) if (keep(i)) {
                  const x = (i / 2) % w, y = Math.floor(i / 2 / w);
                  b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x); b[2] = Math.min(b[2], y); b[3] = Math.max(b[3], y);
                }
                return b;
              };
              const lv = levels[pane];
              const drawn = box((i) => (rg[i] !== without[pane][i] || rg[i + 1] !== without[pane][i + 1]) && rg[i] < rg[i + 1]);
              const image = box((i) => without[pane][i] > (lv.one + 255) / 2);
              check(drawn.every((v, q) => Math.abs(v - image[q]) <= 1), `${name} Slicer ${label} 面${pane}: 番号 2 の境目が画像と 1 画素以内`, { drawn, image, width: w });
            });
          }
          withMask.forEach((rg, pane) => {
            let one = 0, hit = 0, bg = 0, bad = 0, diff = 0;
            // 傾き補正・間隔の不揃いの Slicer は自動の窓で 500 も 900 も白になる。そのときは白の所に「どれかの番号」があることだけを見る
            let mid = 0, white = 0;
            for (let i = 0; i < without[pane].length; i += 2) {
              if (without[pane][i] >= 250) white++;
              else if (Math.abs(without[pane][i] - levels[pane].one) <= 8) mid++;
            }
            const saturated = mid < white / 10;
            for (let i = 0; i < rg.length; i += 2) {
              const gray = without[pane][i];
              const changed = rg[i] !== gray || rg[i + 1] !== without[pane][i + 1];
              if (changed) diff++;
              const drawn = !changed ? 0 : rg[i] > rg[i + 1] ? 1 : 2;
              const { zero, one: g1 } = levels[pane];
              const want = Math.abs(gray - g1) <= 8 ? 1 : gray >= 250 ? 2 : gray <= 8 || Math.abs(gray - zero) <= 8 ? 0 : -1;
              if (want > 0) { one++; if (saturated ? drawn > 0 : drawn === want) hit++; }
              else if (want === 0) { bg++; if (drawn) bad++; }
            }
            // 斜めの面は、画像が線形補間・塗りが最近傍なので、縁の分だけ一致が下がる
            // 自動の窓で白く飽和すると、画像の線形補間のぼけまで白になり、その分も下がる
            const min = label === "patient" && !saturated ? 0.97 : 0.9;
            check(diff > 200 && ratio(hit, one) >= min && ratio(bad, bg) <= 0.01, `${name} Slicer ${label} 面${pane}: 色が画像の立体と一致し、隠すと消える`,
              { painted: diff, cover: +ratio(hit, one).toFixed(3), bg: +ratio(bad, bg).toFixed(4), saturated });
          });
        };
        await compareSlicer("patient");
        await slicer.getByTestId("slicer-frames-follow").click();
        const angle = slicer.locator('input[type="number"]').first();
        await angle.fill("25");
        await angle.press("Enter");
        await slicer.waitForTimeout(1_500);
        await compareSlicer("oblique");
        await slicer.close();
      }

      if (name === "plain") {
        // まとめて隠すボタン
        await mpr.getByTestId("mpr-mask-toggle").click();
        check(await waitFor(async () => (await painted(mpr)).every((n) => n === 0)), "表示ボタンで 3 面とも消える", await painted(mpr));
        await mpr.screenshot({ path: path.join(OUT, `${name}-3-hidden.png`) });
        await mpr.getByTestId("mpr-mask-toggle").click();
        check(await waitFor(async () => (await painted(mpr)).every((n) => n > 0)), "もう一度押すと出る", await painted(mpr));

        // 斜めの向き: 十字線の回転つまみを引く
        const cell = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
        await mpr.mouse.move(cell.x + cell.width * 0.5 + 180, cell.y + cell.height * 0.5 + 30);
        await mpr.mouse.move(cell.x + cell.width * 0.5 + 200, cell.y + cell.height * 0.5, { steps: 6 });
        await mpr.waitForTimeout(800);
        const handle = await mpr.evaluate(() => {
          const c = Array.from(document.querySelectorAll('[data-testid="mpr-viewport"]')[0].querySelectorAll("svg circle"))
            .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.width < 24);
          // 横の線の右側のつまみ（回転）: 中心より右で、いちばん外側
          const right = c.sort((a, b) => b.x - a.x)[0];
          return right ? { x: right.x + right.width / 2, y: right.y + right.height / 2, n: c.length } : null;
        });
        await mpr.screenshot({ path: path.join(OUT, `${name}-4-handles.png`) });
        if (handle) {
          const cx = cell.x + cell.width / 2, cy = cell.y + cell.height / 2;
          const a = Math.atan2(handle.y - cy, handle.x - cx) + 0.5, r = Math.hypot(handle.x - cx, handle.y - cy);
          await mpr.mouse.move(handle.x, handle.y);
          await mpr.mouse.down();
          await mpr.mouse.move(cx + r * Math.cos(a), cy + r * Math.sin(a), { steps: 10 });
          await mpr.mouse.up();
          await mpr.waitForTimeout(2_000);
        }
        check(!!handle, "回転のつまみが見つかる", handle);
        const turned = await painted(mpr);
        check(turned[1] !== 13113 || turned[2] !== 17653, "面が回っている（塗りの画素数が変わる）", turned);
        await mpr.screenshot({ path: path.join(OUT, `${name}-4-oblique.png`) });
        for (const i of [1, 2]) {
          const m = await compareMpr(mpr, i);
          check(agree(m, 0.9), `斜めの面${i}: 重ねた色が画像の立体と一致する`, show(m));
          const pr = await probeCheck(mpr, i);
          check(pr.asked >= 12 && pr.wrong.length === 0, `斜めの面${i}: 患者座標の番号と一致する（${pr.asked} 点）`, pr.wrong.slice(0, 4));
        }

        // 2D で直す → MPR が追いかける
        const rows = v.locator('[data-testid="roi-row"][data-kind="painted"]');
        const shownItems = async () => (await mpr.getByTestId("mpr-mask-item").allInnerTexts()).sort().join();
        await rows.nth(0).getByTestId("roi-row-visible").click();
        check(await waitFor(async () => (await shownItems()) !== "Block,Lshape"), "2D で番号を隠すと、MPR の一覧からも消える", await shownItems());
        await rows.nth(0).getByTestId("roi-row-visible").click();
        check(await waitFor(async () => (await shownItems()) === "Block,Lshape"), "2D で出し直すと戻る", await shownItems());

        const total = async () => (await painted(mpr))[0];
        await mpr.bringToFront();
        const before = await total();
        // MPR の軸位の面の z に当たる 2D のスライスで、何も無い所をブラシで塗る
        const probe = (await mpr.getByTestId("mpr-viewport").nth(0).boundingBox())!;
        await mpr.mouse.move(probe.x + probe.width / 2, probe.y + probe.height / 2);
        await sleep(300);
        const z = Number(/Z\s*(-?[\d.]+)/.exec(await mpr.getByTestId("mpr-readout").innerText())?.[1] ?? "0");
        const k = c.zs.reduce((best, cur, i) => (Math.abs(cur - z) < Math.abs(c.zs[best] - z) ? i : best), 0);
        await v.bringToFront();
        await v.evaluate(({ k, max }) => {
          const el = document.querySelector(`input[type="range"][max="${max}"]`) as HTMLInputElement;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, String(k));
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }, { k, max: c.zs.length - 1 });
        await v.waitForTimeout(1_500);
        await v.getByTestId("viewer2d-menu-roiTools").click();
        await v.getByRole("button", { name: /ROI ブラシ|ROI brush/i }).first().click();
        await v.waitForTimeout(1_000);
        const brush = rows.nth(0).getByTestId("roi-active-brush");
        if ((await brush.getAttribute("data-active")) !== "1") await brush.click();
        await v.waitForTimeout(800);
        const host = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
        await v.mouse.move(host.x + host.width * 0.5, host.y + host.height * 0.82);
        await v.mouse.down();
        await v.mouse.move(host.x + host.width * 0.6, host.y + host.height * 0.82, { steps: 8 });
        await v.mouse.up();
        await v.waitForTimeout(1_000);
        await v.screenshot({ path: path.join(OUT, `${name}-5-2d-brush.png`) });
        await mpr.bringToFront();
        const grew = await waitFor(async () => (await total()) > before + 20);
        check(grew, "2D のブラシで塗り足すと、MPR の軸位にも増える", { before, after: await total(), z, k });
        await mpr.screenshot({ path: path.join(OUT, `${name}-6-after-brush.png`) });

        // 別のシリーズの MPR には出ない
        check((await importPaths(driver.ports.http, [c.otherDir!])).imported === c.zs.length, "同じ位置の別シリーズを取り込めた");
        await mpr.close();
        await openStudy(main);
        await main.getByTestId(`series-row-${c.otherSeries}`).click();
        const other = await openMpr(driver, main);
        await other.waitForTimeout(3_000);
        check((await other.getByTestId("mpr-mask-bar").count()) === 0 && (await painted(other)).every((n) => n === 0),
          "別のシリーズの MPR には出ない", await painted(other));
        // 対照: 元のシリーズなら出る。2D を閉じると消える
        await other.close();
        await main.getByTestId(`series-row-${c.series}`).click();
        const again = await openMpr(driver, main);
        check(await waitFor(async () => (await painted(again)).every((n) => n > 0)), "対照: 元のシリーズの MPR には出る", await painted(again));
        await v.close();
        check(await waitFor(async () => (await painted(again)).every((n) => n === 0)), "2D ビューアを閉じると MPR からも消える", await painted(again));
        await again.close();
      } else {
        await mpr.close();
        await v.close();
      }
    }
    if (ONLY.includes("phase")) await phaseCase(driver, main, errors);
    check(errors.length === 0, "画面の例外が無い", errors.slice(0, 5));
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`出力: ${OUT}`);
  console.log(`合格 ${passed} / 失敗 ${failures.length}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
