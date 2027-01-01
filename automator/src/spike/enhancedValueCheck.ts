/*
 * 値の変換（Rescale）と窓が機能グループにある Enhanced 画像の確認（実アプリ＋合成 DICOM）。
 *   - 2D: 各フレームの画素値・カーソルの値・単位・DICOM の窓が真値と一致する。根にもある画像は根を使う。
 *   - 一覧情報（series layout の pixelFormat）と MPR の値。
 *   - 窓が機能グループにある画像は、送ったフレームの W/L になる。手で変えた窓は保ち、リセットで追従に戻る。
 *     スライスごとに根の窓が違う普通の CT は、開いたときの窓のまま。
 *   - 対照の普通の CT は、NIfTI（npz と同じ組み立て）の画素と画面が変更前の版と同じ。
 *   - 幾何が機能グループにある画像（斜め・0.5×0.8 mm・番号と位置の順が逆）: 一覧情報の幾何、ROI の mm²、向きの文字、
 *     目盛り、MPR、NIfTI の間隔と向きが真値と一致し、同じ幾何を根に持つ普通の CT と画面が同じ。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=python npx tsx src/spike/enhancedValueCheck.ts
 *   変更前の版の記録: EV_RECORD=/path/baseline.json
 *   比較:             EV_BASELINE=/path/baseline.json
 *   一部だけ:         ONLY=shared,mr
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", process.env.EV_OUT ?? "enhanced-value");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const RECORD = process.env.EV_RECORD;
const BASELINE = process.env.EV_BASELINE;
const { check, summary } = createChecker();

interface Truth {
  series: string;
  study: string;
  frames: { center: number; background: number; window: [number, number]; unit: string }[];
  sops: string[];
  /** 複数フレームの、フレーム番号（0 始まり）→ 位置の順の番号。 */
  frameZ?: number[] | null;
  geometry?: { origin: number[]; row: number[]; col: number[]; normal: number[]; rowMm: number; colMm: number; step: number; size: number };
}

type Geometry = NonNullable<Truth["geometry"]>;

const add = (a: number[], b: number[], s = 1) => a.map((x, i) => x + s * b[i]);
const dotv = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const near = (a: number[] | undefined | null, b: number[], tol: number) => !!a && a.length >= b.length && b.every((x, i) => Math.abs(a[i] - x) <= tol);
/** 位置の順で k 枚目の左上画素の中心と、画像の中央（LPS・mm）。 */
const originOf = (g: Geometry, k: number) => add(g.origin, g.normal, k * g.step);
const centerOf = (g: Geometry, k: number) => add(add(originOf(g, k), g.row, ((g.size - 1) / 2) * g.colMm), g.col, ((g.size - 1) / 2) * g.rowMm);

/** 2D の画面の向きの文字・目盛りと、描いた矩形 ROI の患者座標から出した面積・画面上の倍率。 */
async function geometryOnScreen(v: Page, g: Geometry) {
  const markers: Record<string, string> = {};
  for (const side of ["top", "bottom", "left", "right"]) {
    const m = v.getByTestId(`orientation-marker-${side}`);
    markers[side] = (await m.count()) ? ((await m.first().textContent()) ?? "").trim() : "";
  }
  const bar = v.getByTestId("scale-bar");
  const scale = (await bar.count()) ? { label: ((await bar.first().textContent()) ?? "").trim(), px: (await bar.first().boundingBox())!.width } : null;
  const world = ((await v.evaluate("window.__graphyDebug.getAnnotationWorldPoints()")) as { tool: string; points: number[][] }[]).find((a) => a.tool === "RectangleROI")?.points;
  const canvas = ((await v.evaluate("window.__graphyDebug.getAnnotationCanvasPoints()")) as { tool?: string; points: number[][] }[])[0]?.points;
  if (!world) return { markers, scale, area: null, offPlane: null, pxPerMm: null };
  const uv = world.map((p) => {
    const d = add(p, originOf(g, 0), -1);
    return [dotv(d, g.row), dotv(d, g.col), dotv(d, g.normal)];
  });
  const span = (i: number) => Math.max(...uv.map((p) => p[i])) - Math.min(...uv.map((p) => p[i]));
  const pxPerMm = canvas ? Math.hypot(canvas[1][0] - canvas[0][0], canvas[1][1] - canvas[0][1]) / Math.hypot(...add(world[1], world[0], -1)) : null;
  return { markers, scale, area: span(0) * span(1), offPlane: Math.max(...uv.map((p) => Math.abs(p[2]))), pxPerMm };
}

/** NIfTI の sform から、列の向き（LPS・mm）と、患者座標の点の値を引く。 */
function niftiGeometry(gz: Buffer) {
  const raw = gunzipSync(gz);
  const f = (o: number) => raw.readFloatLE(o);
  const rows = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => f(280 + r * 16 + c * 4)));
  // RAS → LPS は x・y の符号を反転
  const col = (c: number) => [-rows[0][c], -rows[1][c], rows[2][c]];
  const [i, j, k, o] = [col(0), col(1), col(2), col(3)];
  const dims = [raw.readInt16LE(42), raw.readInt16LE(44), raw.readInt16LE(46)];
  const off = Math.round(f(108));
  const valueAt = (p: number[]) => {
    // 3 つの軸は直交する
    const d = add(p, o, -1);
    const [a, b, c] = [i, j, k].map((axis) => Math.round(dotv(d, axis) / dotv(axis, axis)));
    if (a < 0 || b < 0 || c < 0 || a >= dims[0] || b >= dims[1] || c >= dims[2]) return NaN;
    return raw.readFloatLE(off + 4 * (a + dims[0] * (b + dims[1] * c)));
  };
  return { axes: [i, j, k], valueAt };
}

interface FrameState {
  z: number;
  value: string;
  wl: string;
  min: number;
  max: number;
  voiWindow: [number, number] | null;
}

async function canvasBox(v: Page) {
  return (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
}

/** 表示中の画像が、並びの何番目か（真値の添字）。 */
function zOf(imageId: string, t: Truth): number {
  const frame = /[?&]frame=(\d+)/.exec(imageId);
  if (frame) return t.frameZ ? t.frameZ[Number(frame[1]) - 1] : Number(frame[1]) - 1;
  const sop = t.sops.findIndex((s) => imageId.includes(s));
  return sop;
}

async function frameState(v: Page, t: Truth): Promise<FrameState> {
  const b = await canvasBox(v);
  await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await v.waitForTimeout(500);
  const value = ((await v.getByTestId("status-value").first().textContent()) ?? "").trim().replace(/^(値|Value)\s*/, "");
  const wl = ((await v.getByTestId("status-wl").first().textContent()) ?? "").replace(/^W\/L\s*/, "").trim();
  const info = (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0]`)) as {
    imageId: string;
    min: number;
    max: number;
    voiLutModule: { windowCenter?: number[]; windowWidth?: number[] } | null;
  };
  const c = info.voiLutModule?.windowCenter?.[0];
  const w = info.voiLutModule?.windowWidth?.[0];
  // 対照（普通の CT）は URL から番号が引けないので -1（呼び出し側は送った順で読む）
  return { z: zOf(info.imageId, t), value, wl, min: info.min, max: info.max, voiWindow: c === undefined || w === undefined ? null : [c, w] };
}

const num = (s: string) => Number(s.split(" ")[0].replace(/,/g, ""));
const unitOf = (s: string) => s.split(" ").slice(1).join(" ");

/** NIfTI（.nii.gz・float32）の画素の SHA-256 と、最小・最大。ヘッダの UID などの説明は含めない。 */
function niftiDigest(gz: Buffer): { sha: string; min: number; max: number; voxels: number } {
  const raw = gunzipSync(gz);
  const off = Math.round(raw.readFloatLE(108));
  const data = raw.subarray(off);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i + 4 <= data.length; i += 4) {
    const x = data.readFloatLE(i);
    if (x < min) min = x;
    if (x > max) max = x;
  }
  return { sha: crypto.createHash("sha256").update(data).digest("hex"), min, max, voxels: data.length / 4 };
}

/** 手で変えた窓は送っても残り、リセットで DICOM の窓に戻すと追従が戻る。 */
async function checkManualWindow(v: Page, t: Truth, name: string): Promise<void> {
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
  await v.waitForTimeout(3_500);
  const b = await canvasBox(v);
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  const wl = async () => ((await v.getByTestId("status-wl").first().textContent()) ?? "").replace(/^W\/L\s*/, "").trim();
  const origin = async () => ((await v.getByTestId("status-wl-origin").first().textContent()) ?? "").trim();
  const scroll = async (dy: number) => {
    await v.mouse.move(cx, cy);
    await v.mouse.wheel(0, dy);
    await v.waitForTimeout(900);
  };
  const windowNow = async () => {
    const s = await frameState(v, t);
    return { wl: s.wl, want: t.frames[s.z].window.join("/") };
  };
  for (let i = 0; i < 6; i++) await scroll(-120);
  const before = await wl();
  await v.mouse.move(cx, cy);
  await v.mouse.down();
  await v.mouse.move(cx + 40, cy + 25, { steps: 5 });
  await v.mouse.up();
  await v.waitForTimeout(700);
  const dragged = await wl();
  check(dragged !== before, `${name}: ドラッグで窓が変わる`, [before, dragged]);
  const kept: string[] = [];
  for (const dy of [120, 120, 120, -120]) {
    await scroll(dy);
    kept.push(await wl());
  }
  check(kept.every((x) => x === dragged), `${name}: 手で変えた窓は送っても残る`, [dragged, kept, await origin()]);
  await v.screenshot({ path: path.join(OUT_DIR, `${name}-manual.png`) });
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-wl-adjust").click();
  const dialog = v.getByTestId("wl-adjust-dialog");
  await dialog.getByRole("button", { name: "リセット" }).click();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await v.waitForTimeout(500);
  const resumed = [await windowNow()];
  for (const dy of [120, -120, -120]) {
    await scroll(dy);
    resumed.push(await windowNow());
  }
  check(
    resumed.every((x) => x.wl === x.want) && new Set(resumed.map((x) => x.wl)).size === (name === "perframe" ? resumed.length - 1 : 1),
    `${name}: リセットの後は、送ったフレームの窓に戻って追従する`,
    resumed,
  );
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "enhancedValueSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "truth.json"), "utf8")) as Record<string, Truth>;
  const baseline = BASELINE ? (JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, unknown>) : null;
  const recorded: Record<string, unknown> = {};

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 5 + 4 + 4 + 4 + 4 + 4 + 1 + 1 && imp.failed === 0, "合成データ 27 ファイルを取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    const openList = async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await dismissStartupDialogs(page);
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await page.locator('[data-testid^="study-row-"]').first().click();
    };
    await openList();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `EV-${name.toUpperCase()}-END` }).first();
    const select = async (name: string) => {
      await row(name === "plain" ? "shared" : "plain").click();
      await row(name).click();
      await page.waitForTimeout(800);
    };
    const only = process.env.ONLY?.split(",");

    for (const name of ["shared", "perframe", "both", "single", "mr", "mixed", "plain", "plainwin", "plainob", "oblique1", "obliquem"]) {
      if (only && !only.includes(name)) continue;
      console.log(`\n[${name}]`);
      const t = truth[name];
      let v: Page | null = null;
      try {
        const layout = (await (await fetch(`http://127.0.0.1:${driver.ports.http}/api/studies/${t.study}/series/${t.series}/layout`)).json()) as {
          pixelFormat: { rescaleSlope: number; rescaleIntercept: number } | null;
        };
        console.log("  一覧情報 pixelFormat:", JSON.stringify(layout.pixelFormat));
        const want = { shared: [1, -1024], perframe: [0.5, -500], both: [1, -1000], single: [1, -1024], mr: [2.5, 0.25], mixed: [1, 0], plain: [1, -1024] }[name] ?? [1, -1024];
        check(
          layout.pixelFormat?.rescaleSlope === want[0] && layout.pixelFormat?.rescaleIntercept === want[1],
          `${name}: 一覧情報の傾き・切片 = ${want.join(" / ")}`,
          layout.pixelFormat,
        );

        const g = t.geometry;
        if (g) {
          const s = layout as unknown as {
            imageOrientationPatient: number[] | null;
            pixelSpacingRow: number;
            pixelSpacingCol: number;
            zSpatial: { z: number; imagePositionPatient: number[] }[] | null;
          };
          check(near(s.imageOrientationPatient, [...g.row, ...g.col], 1e-6), `${name}: 一覧情報の向き`, s.imageOrientationPatient);
          check(s.pixelSpacingRow === g.rowMm && s.pixelSpacingCol === g.colMm, `${name}: 一覧情報の画素間隔 = ${g.rowMm} × ${g.colMm}`, [s.pixelSpacingRow, s.pixelSpacingCol]);
          check(s.zSpatial?.length === t.frames.length && s.zSpatial.every((z) => near(z.imagePositionPatient, originOf(g, z.z), 1e-6)), `${name}: 一覧情報の位置（位置の順）`, s.zSpatial);
        }

        await openList();
        await select(name);
        v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
        await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
        await v.waitForTimeout(3_500);
        const b = await canvasBox(v);
        await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        for (let i = 0; i < 6; i++) {
          await v.mouse.wheel(0, -120);
          await v.waitForTimeout(250);
        }
        await v.waitForTimeout(800);
        // 統計: 1 枚目の中央の四角の中に矩形 ROI を描き、平均と単位を読む
        await v.keyboard.press("r");
        await v.mouse.move(b.x + b.width / 2 - 30, b.y + b.height / 2 - 30);
        await v.mouse.down();
        await v.mouse.move(b.x + b.width / 2 + 30, b.y + b.height / 2 + 30, { steps: 6 });
        await v.mouse.up();
        await v.waitForTimeout(1_500);
        const roiText = ((await v.evaluate(`[...document.querySelectorAll('[data-testid="series-viewer-root"] svg text')].flatMap((t) => { const s = [...t.querySelectorAll("tspan")]; return (s.length ? s : [t]).map((x) => x.textContent.trim()); }).filter(Boolean)`)) as string[]).join(" | ").replace(/,/g, "");
        await v.screenshot({ path: path.join(OUT_DIR, `${name}-roi.png`) });
        const mean = /平均: (-?[\d.]+)/.exec(roiText)?.[1];
        console.log("  ROI:", roiText);
        recorded[`${name}-roi`] = mean;
        if (g) {
          const s = await geometryOnScreen(v, g);
          console.log("  幾何:", JSON.stringify(s));
          const shown = Number(/面積: ([\d.]+) mm²/.exec(roiText)?.[1]);
          check(s.area !== null && s.offPlane! < 0.01, `${name}: ROI の点が 1 枚目の面の上にある`, s.offPlane);
          check(s.area !== null && Math.abs(shown - s.area) <= 0.01 * s.area, `${name}: ROI の面積 = ${s.area?.toFixed(2)} mm²`, roiText);
          check(s.markers.right.startsWith("L") && s.markers.left.startsWith("R") && s.markers.top.startsWith("A") && s.markers.bottom.startsWith("P"), `${name}: 向きの文字`, s.markers);
          const bar = /([\d.]+) (mm|cm)/.exec(s.scale?.label ?? "");
          const barMm = bar ? Number(bar[1]) * (bar[2] === "cm" ? 10 : 1) : NaN;
          check(!!s.pxPerMm && Math.abs(s.scale!.px / barMm - s.pxPerMm) <= 0.03 * s.pxPerMm, `${name}: 目盛りの長さが mm と合う`, [s.scale, s.pxPerMm]);
          const same = { roi: roiText, markers: s.markers, scale: s.scale?.label };
          recorded[`${name}-geometry`] = same;
          if (name !== "plainob" && recorded["plainob-geometry"]) {
            check(JSON.stringify(same) === JSON.stringify(recorded["plainob-geometry"]), `${name}: ROI・向き・目盛りが普通の CT と同じ`, [same, recorded["plainob-geometry"]]);
          }
        }
        const states: FrameState[] = [];
        for (let i = 0; i < t.frames.length; i++) {
          const s = await frameState(v, t);
          states.push(s);
          await v.screenshot({ path: path.join(OUT_DIR, `${name}-${i + 1}.png`) });
          await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
          await v.mouse.wheel(0, 120);
          await v.waitForTimeout(1_200);
        }
        for (const s of states) console.log("  画面:", JSON.stringify(s));
        recorded[`${name}-2d`] = states.map((s) => ({ value: s.value, wl: s.wl, min: s.min, max: s.max }));
        check(new Set(states.map((s) => s.value)).size === t.frames.length, `${name}: 全部のフレームを送れた`, states.map((s) => s.z));
        // 中央の値からフレームを引く（対照は画像の番号を URL から引けないため）
        states.forEach((s, i) => {
          const f = t.frames[name === "plain" || s.z < 0 ? i : s.z];
          const tag = `${name} ${i + 1} 枚目`;
          check(Math.abs(num(s.value) - f.center) < 0.51, `${tag}: カーソルの値 = ${f.center}`, s.value);
          check(unitOf(s.value) === f.unit, `${tag}: 単位 = "${f.unit}"`, s.value);
          check(Math.abs(s.min - f.background) < 1e-6 && Math.abs(s.max - f.center) < 1e-6, `${tag}: 画素の最小・最大 = ${f.background} / ${f.center}`, [s.min, s.max]);
          check(s.voiWindow?.[0] === f.window[0] && s.voiWindow?.[1] === f.window[1], `${tag}: DICOM の窓 = ${f.window.join(" / ")}`, s.voiWindow);
        });
        // 普通の CT は URL から番号が引けないので、送った順で読む
        const truthAt = (s: FrameState, i: number) => t.frames[name.startsWith("plain") && s.z < 0 ? i : Math.max(s.z, 0)];
        const opened = truthAt(states[0], 0).window;
        states.forEach((s, i) => {
          const w = name === "plainwin" ? opened : truthAt(s, i).window;
          const label = name === "plainwin" ? "開いたときのまま" : "そのフレームの DICOM の窓";
          check(s.wl === `${w[0]}/${w[1]}`, `${name} ${i + 1} 枚目: W/L 表示が${label} ${w.join("/")}`, s.wl);
        });
        const m0 = t.frames[0];
        check(Math.abs(Number(mean) - m0.center) < 0.51 && (!m0.unit || roiText.includes(m0.unit)), `${name}: ROI の平均 = ${m0.center} ${m0.unit}`, roiText);
        const first = t.frames[name === "plain" || states[0].z < 0 ? 0 : states[0].z];
        check(states[0].wl === `${first.window[0]}/${first.window[1]}`, `${name}: 開いたときの W/L 表示が DICOM の窓`, states[0].wl);
        await v.close();
        v = null;

        if (name === "perframe" || name === "obliquem") {
          await select(name);
          v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
          await checkManualWindow(v, t, name);
          await v.close();
          v = null;
        }

        if (name === "shared" || name === "perframe" || name === "mr" || name === "plain" || name === "single" || g) {
          await select(name);
          v = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
          await v.getByTestId("mpr-3d-toggle").waitFor({ state: "visible", timeout: 60_000 });
          await v.waitForTimeout(4_000);
          const values: string[] = [];
          for (let z = 0; z < t.frames.length; z++) {
            let world = [64, 64, z * 5];
            if (g) {
              // 冠状断の今の面（y 一定）と z 枚目の面が交わる線の上で、画像の中央に近い点
              const focal = ((await v.evaluate("window.__graphyDebug.getMprCamerasForTest()")) as { id: string; focalPoint: number[] }[]).find((c) => c.id === "mpr-coronal")!.focalPoint;
              const o = originOf(g, z);
              const x = centerOf(g, z)[0];
              world = [x, focal[1], o[2] - (g.normal[0] * (x - o[0]) + g.normal[1] * (focal[1] - o[1])) / g.normal[2]];
              const d = add(world, o, -1);
              const [u, w] = [dotv(d, g.row) / (g.size * g.colMm), dotv(d, g.col) / (g.size * g.rowMm)];
              check(u > 0.27 && u < 0.73 && w > 0.27 && w < 0.73, `${name}: MPR の読み取り点 ${z + 1} が中央の四角の中`, [u, w]);
            }
            const at = ((await v.evaluate(`window.__graphyDebug.mprWorldToCanvasForTest(${JSON.stringify(world)})`)) as Record<string, number[]>)["mpr-coronal"];
            const box = (await v.getByTestId("mpr-viewport").nth(2).boundingBox())!;
            await v.mouse.move(box.x + at[0], box.y + at[1]);
            await v.waitForTimeout(500);
            values.push((await v.evaluate(`(() => { const k = [...document.querySelectorAll("b")].find((b) => b.textContent === "値"); return k ? k.parentElement.textContent.replace(/^値\\s*/, "").replace(/,/g, "") : ""; })()`)) as string);
          }
          await v.screenshot({ path: path.join(OUT_DIR, `${name}-mpr.png`) });
          console.log("  MPR:", JSON.stringify(values));
          recorded[`${name}-mpr`] = values;
          check(values.every((x, z) => Math.abs(Number.parseFloat(x) - t.frames[z].center) < 0.51), `${name}: MPR の値が各スライスの真値`, values);
          await v.close();
          v = null;
        }
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String(e));
        await v?.screenshot({ path: path.join(OUT_DIR, `${name}-failed.png`) }).catch(() => undefined);
      } finally {
        await v?.close().catch(() => undefined);
      }
    }

    const exportNifti = (name: string) =>
      fetch(`http://127.0.0.1:${driver.ports.http}/api/nifti/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studyUid: truth[name].study, seriesUid: truth[name].series }),
      });
    for (const name of ["plainob", "oblique1", "obliquem", "single", "shared"]) {
      if (only && !only.includes(name)) continue;
      const r = await exportNifti(name);
      check(r.ok, `${name}: NIfTI を書き出せる`, r.status);
      if (!r.ok) continue;
      const gz = Buffer.from(await r.arrayBuffer());
      const g = truth[name].geometry ?? { origin: [0, 0, 0], row: [1, 0, 0], col: [0, 1, 0], normal: [0, 0, 1], rowMm: 1, colMm: 1, step: 5, size: 128 };
      const n = niftiGeometry(gz);
      const want = [[g.row, g.colMm], [g.col, g.rowMm], [g.normal, g.step]] as const;
      check(n.axes.every((a, i) => near(a, want[i][0].map((x) => x * want[i][1]), 1e-4)), `${name}: NIfTI の間隔と向き`, n.axes);
      const values = truth[name].frames.map((_, k) => n.valueAt(centerOf(g, k)));
      check(values.every((x, k) => x === truth[name].frames[k].center), `${name}: NIfTI の各位置の値`, values);
      if (name === "plainob") {
        recorded["plainob-nifti"] = niftiDigest(gz);
        if (baseline) check(JSON.stringify(recorded["plainob-nifti"]) === JSON.stringify(baseline["plainob-nifti"]), "plainob: NIfTI の画素が変更前の版と同じ", recorded["plainob-nifti"]);
      }
    }
    if (!only || only.includes("mixori")) {
      const r = await exportNifti("mixori");
      const body = await r.text();
      check(r.status === 422 && body.includes("npz-mixed-geometry"), "mixori: 向きが混ざる複数フレームは理由を出して断る", [r.status, body.slice(0, 200)]);
    }

    // 対照: npz と同じ組み立てを通る NIfTI の画素
    const res = await fetch(`http://127.0.0.1:${driver.ports.http}/api/nifti/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ studyUid: truth.plain.study, seriesUid: truth.plain.series }),
    });
    check(res.ok, "plain: NIfTI を書き出せる", res.status);
    const digest = niftiDigest(Buffer.from(await res.arrayBuffer()));
    console.log("  plain NIfTI:", JSON.stringify(digest));
    recorded.nifti = digest;
    if (baseline) {
      check(JSON.stringify(recorded.nifti) === JSON.stringify(baseline.nifti), "plain: NIfTI の画素が変更前の版と同じ", [recorded.nifti, baseline.nifti]);
      for (const key of ["plain-2d", "plain-mpr", "plain-roi", "plainob-2d", "plainob-mpr", "plainob-roi", "plainob-geometry"]) {
        if (recorded[key]) check(JSON.stringify(recorded[key]) === JSON.stringify(baseline[key]), `${key}: 変更前の版と同じ`, [recorded[key], baseline[key]]);
      }
    }
  } finally {
    await driver.stop();
  }
  if (RECORD) fs.writeFileSync(RECORD, JSON.stringify(recorded, null, 1));
  process.exitCode = summary() ? 1 : 0;
}

void main();
