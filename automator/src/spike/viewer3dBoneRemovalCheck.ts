/*
 * 3D ビューアの「骨を除く（CT）」の実アプリ検査。
 *
 * 合成の造影 CT（scripts/make-bone-cta-phantom.py。患者情報なし・UID は毎回新しい・真値は別ファイル）を開き、
 * 画面をクリックして、軟部を指定して拒否される → 血管 → 標本の色 → 骨 → 一覧・比べる・1 件戻す・すべて戻す・Ctrl+Z・
 * 色の表示・直交断面・平滑化・MIP のクリック・血管を守る、を通す。
 * 判定は描画中の配列を真値のラベル・検査内の式と突き合わせる（本体の関数は使わない）。画面の数値は文の中のその位置から読む。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19680 GRAPHY_AUTOMATOR_SCP_PORT=19681 GRAPHY_AUTOMATOR_VITE_PORT=19683 \
 *          timeout 600 npx tsx src/spike/viewer3dBoneRemovalCheck.ts
 *   前提: backend jar（backend で mvn -q -Dfrontend.skip=true -DskipTests package）。結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-bone-removal");
const PS = 42; // 平行投影の縦の半分（mm）
const failures: string[] = [];
const unreached: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}

interface Truth {
  dims: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  bg: number;
  lumen: number;
  bone: number;
  sigmaPsf: number;
  noiseSd: number;
  aortaCenter: [number, number];
}
const BIT = { vertebra: 1, aorta: 2, calc: 4, ring: 8, ringVessel: 16, thin: 32, far: 64 } as const;

/** 画面の中で配列を調べる道具。状態は名前を付けて控える。 */
const IN_PAGE = `
globalThis.__bone = {
  vol: () => window.__graphyDebug.getViewer3dVolume(),
  saved: {},
  labels: null,
  setLabels: (b64) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); __bone.labels = a; return a.length; },
  info: () => { const v = __bone.vol(); return { dims: v.dims, spacing: v.spacing, origin: v.origin, dir: v.direction, n: v.data.length }; },
  save: (name) => { __bone.saved[name] = __bone.vol().data.slice(); return true; },
  /** 控えた状態とのビット単位の違いの数。 */
  diff: (name) => { const d = __bone.vol().data, a = __bone.saved[name]; let n = 0; for (let i = 0; i < d.length; i++) if (!Object.is(d[i], a[i])) n++; return n; },
  cacheDiff: (name) => { const d = __bone.vol().cache, a = __bone.saved[name]; let n = 0; for (let i = 0; i < d.length; i++) if (d[i] !== a[i]) n++; return n; },
  /** ラベルの bit を持つ画素のうち、控え name から変わった数。require/exclude は追加の条件。 */
  inLabel: (bit, name, also) => { const d = __bone.vol().data, a = __bone.saved[name], l = __bone.labels; let total = 0, changed = 0; for (let i = 0; i < d.length; i++) { if (!(l[i] & bit) || (also && !(l[i] & also))) continue; total++; if (d[i] !== a[i]) changed++; } return { total, changed }; },
  /** 控え a と b の組み合わせ: mask(a から b で変わった画素) だけが orig と違う状態になっているか。 */
  onlyChangedWhere: (origName, aName, bName) => { const d = __bone.vol().data, o = __bone.saved[origName], a = __bone.saved[aName], b = __bone.saved[bName]; let wrong = 0, removed = 0; for (let i = 0; i < d.length; i++) { const want = b[i] !== a[i] ? b[i] : o[i]; if (d[i] !== want) wrong++; if (b[i] !== a[i]) removed++; } return { wrong, removed }; },
  /** 値が [lo, T) の 6 連結（始点は患者座標の点に最も近い画素）。控え name の値で求める。 */
  flood: (name, mm, lo, T) => {
    const v = __bone.vol(), a = __bone.saved[name], [nx, ny, nz] = v.dims, sp = v.spacing, o = v.origin;
    const ijk = mm.map((x, d) => Math.round((x - o[d]) / sp[d]));
    const seed = ijk[0] + nx * (ijk[1] + ny * ijk[2]);
    const mask = new Uint8Array(a.length);
    if (!(a[seed] >= lo && a[seed] < T)) return { count: 0 };
    const q = [seed]; mask[seed] = 1; let count = 1;
    while (q.length) {
      const p = q.pop(), i = p % nx, j = Math.floor(p / nx) % ny, k = Math.floor(p / (nx * ny));
      for (const [x, y, z] of [[i+1,j,k],[i-1,j,k],[i,j+1,k],[i,j-1,k],[i,j,k+1],[i,j,k-1]]) {
        if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
        const n = x + nx * (y + ny * z);
        if (mask[n] || !(a[n] >= lo && a[n] < T)) continue;
        mask[n] = 1; count++; q.push(n);
      }
    }
    __bone.region = mask; return { count };
  },
  /** flood の領域のうち、控え name から変わった数。 */
  regionChanged: (name) => { const d = __bone.vol().data, a = __bone.saved[name]; let n = 0; for (let i = 0; i < d.length; i++) if (__bone.region[i] && d[i] !== a[i]) n++; return n; },
  /** 値が mean ± 3sd に入る画素数（T の独立計算に使う）。 */
  countIn: (name, lo, hi) => { const a = __bone.saved[name]; let n = 0; for (let i = 0; i < a.length; i++) if (a[i] >= lo && a[i] <= hi) n++; return n; },
  /** 画面の中の緑（血管の標本の色）の画素数。 */
  green: () => {
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: 42 });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height; const g = copy.getContext("2d"); g.drawImage(best, 0, 0);
    const d = g.getImageData(0, 0, copy.width, copy.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 60 && d[i + 1] > d[i] * 1.6 && d[i + 1] > d[i + 2] * 1.3) n++; return n;
  },
  valueAt: (mm) => { const v = __bone.vol(), [nx, ny] = v.dims; const [i, j, k] = mm.map((x, d) => Math.round((x - v.origin[d]) / v.spacing[d])); return v.data[i + nx * (j + ny * k)]; },
  /** 正面（A から P を見る）の平行投影で、患者座標 (x, z) の 7×7 画素の明るさ。 */
  lit: (points, ps) => {
    let best = null; for (const c of document.querySelectorAll("canvas")) if (!best || c.width * c.height > best.width * best.height) best = c;
    window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ps });
    const copy = document.createElement("canvas"); copy.width = best.width; copy.height = best.height; const g = copy.getContext("2d"); g.drawImage(best, 0, 0);
    const k = best.height / (2 * ps);
    return points.map(([x, z]) => { const d = g.getImageData(Math.round(best.width / 2 + x * k) - 3, Math.round(best.height / 2 - z * k) - 3, 7, 7).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return Math.round(s / (d.length / 4) / 3); });
  },
};
`;
const bone = <T>(page: Page, code: string): Promise<T> => page.evaluate(`__bone.${code}`) as Promise<T>;

const pngSize = (b: Buffer): [number, number] => [b.readUInt32BE(16), b.readUInt32BE(20)];
const shots: { name: string; size: [number, number] }[] = [];
async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(700);
  const png = await page.screenshot({ path: path.join(OUT_DIR, name), scale: "css" });
  shots.push({ name, size: pngSize(png) });
}

/** 正面の平行投影にして、患者座標 (x, z) の画素を実際にクリックする。 */
async function clickAt(page: Page, x: number, z: number, opts: { shift?: boolean } = {}): Promise<void> {
  await page.evaluate(`window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ${PS} })`);
  const box = (await page.getByTestId("viewer3d-bone-click").boundingBox())!;
  const k = box.height / (2 * PS);
  if (opts.shift) await page.keyboard.down("Shift");
  await page.mouse.click(box.x + box.width / 2 + x * k, box.y + box.height / 2 - z * k);
  if (opts.shift) await page.keyboard.up("Shift");
  await page.waitForTimeout(100);
  await page.waitForFunction(() => !document.querySelector('[data-testid="viewer3d-bone-progress"]'), undefined, { timeout: 120_000 });
  await page.waitForTimeout(300);
}

const textOf = async (page: Page, id: string): Promise<string> => ((await page.getByTestId(id).count()) ? (await page.getByTestId(id).first().textContent()) ?? "" : "");
const num = (s: string, re: RegExp): number => {
  const m = s.match(re);
  return m ? Number(m[1].replace(/,/g, "")) : NaN;
};
const messageKey = async (page: Page): Promise<string | null> =>
  (await page.getByTestId("viewer3d-bone-message").count()) ? page.getByTestId("viewer3d-bone-message").getAttribute("data-key") : null;

async function items(page: Page): Promise<{ id: number; voxels: number; ml: number; filled: number; r: number }[]> {
  const out = [];
  for (const el of await page.getByTestId("viewer3d-bone-item").all()) {
    const t = (await el.getByTestId("viewer3d-bone-item-text").textContent()) ?? "";
    const m = t.match(/^#(\d+)\s+([\d.]+) mL（内部を埋めた ([\d.]+) mL）・縁 ([\d.]+) mm$/);
    out.push({ id: Number(m?.[1]), voxels: Number(await el.getAttribute("data-voxels")), ml: Number(m?.[2]), filled: Number(m?.[3]), r: Number(m?.[4]) });
  }
  return out;
}

async function readStats(page: Page) {
  const stats = await textOf(page, "viewer3d-bone-stats");
  const th = await textOf(page, "viewer3d-bone-threshold");
  return {
    n: num(stats, /^標本 ([\d,]+) 個/),
    mean: num(stats, /平均 (-?[\d.]+) HU/),
    sd: num(stats, /SD ([\d.]+) HU/),
    k: num(th, /^k = ([\d.]+)/),
    T: num(th, /T = (-?[\d.]+) HU/),
    expected: num(await textOf(page, "viewer3d-bone-expected"), /見込み ([\d.e+-]+) ボクセル/),
  };
}

/** 標準正規分布の上側確率（A&S 7.1.26）と、その逆（二分法）。本体の実装とは独立。 */
function sf(x: number): number {
  const z = x / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  return 0.5 * ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
}
function upperQuantile(p: number): number {
  let lo = 0;
  let hi = 8;
  for (let i = 0; i < 80; i++) {
    const m = (lo + hi) / 2;
    if (sf(m) > p) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** 縁の幅の解析解: 骨の値が背景へ誤差関数で落ちるとき、T を切る点から mean−3sd を切る点まで（mm）。 */
function analyticEdge(t: Truth, T: number, lo: number): number {
  const d = (v: number) => {
    const p = (v - t.bg) / (t.bone - t.bg); // Φ(−d/σ) = p
    return t.sigmaPsf * (p <= 0.5 ? upperQuantile(p) : -upperQuantile(1 - p));
  };
  return d(lo) - d(T);
}

async function openViewer3d(driver: DesktopDriver): Promise<Page> {
  const v3d = await driver.waitForNewPage(() => driver.page.locator('button[title="3D Viewer"]').click(), (url) => url.includes("viewer3d"));
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  await v3d.getByTestId("viewer3d-bone-panel").waitFor({ timeout: 300_000 });
  await v3d.waitForTimeout(3000);
  await v3d.evaluate(IN_PAGE);
  return v3d;
}

async function importAndOpen(driver: DesktopDriver, dir: string, truthDir: string): Promise<{ v3d: Page; truth: Truth }> {
  await resetDb(driver.ports.http);
  const imp = await importPaths(driver.ports.http, [dir]);
  const truth = JSON.parse(fs.readFileSync(path.join(truthDir, "truth.json"), "utf8")) as Truth;
  check(imp.imported === truth.dims[2] && imp.failed === 0, `（前提）合成 CT ${truth.dims[2]} 枚を取り込めた`, imp);
  await driver.page.reload({ waitUntil: "domcontentloaded" });
  await driver.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await openFirstSeriesInViewer(driver.page, createStepRecorder());
  const v3d = await openViewer3d(driver);
  await bone(v3d, `setLabels(${JSON.stringify(fs.readFileSync(path.join(truthDir, "labels.raw")).toString("base64"))})`);
  const info = await bone<{ dims: number[]; origin: number[]; dir: number[]; n: number }>(v3d, "info()");
  check(
    info.dims.join() === truth.dims.join() && info.origin.every((o, i) => Math.abs(o - truth.origin[i]) < 1e-3) && info.dir.join() === "1,0,0,0,1,0,0,0,1",
    "（前提）表示の格子が真値と同じ（並び・原点・向き）",
    info,
  );
  return { v3d, truth };
}

/** VR のプリセット CT-AAA を選んで、［血管を指定］→ 大動脈をクリック。 */
async function pickLumen(v3d: Page): Promise<void> {
  await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-AAA");
  await v3d.waitForTimeout(1500);
  await v3d.getByTestId("viewer3d-bone-lumen").click();
  await clickAt(v3d, 14, 8);
}

async function sharpScenario(driver: DesktopDriver, dir: string, truthDir: string): Promise<void> {
  const { v3d, truth } = await importAndOpen(driver, dir, truthDir);
  const voxelMl = (truth.spacing[0] * truth.spacing[1] * truth.spacing[2]) / 1000;
  await bone(v3d, 'save("orig")');
  await v3d.evaluate("(() => { const v = __bone.vol(); __bone.saved.cache = v.cache.slice(); })()");
  check((await v3d.getByTestId("viewer3d-bone-start").isDisabled()) && (await v3d.getByTestId("viewer3d-bone-lumen").isEnabled()), "血管を指定するまで［骨をクリックして除く］は押せない");

  console.log("\n[0] 既定の VR（プリセットなし・DICOM の窓）のまま軟部をクリックする（負例）");
  await bone(v3d, 'save("orig0")');
  await v3d.getByTestId("viewer3d-bone-lumen").click();
  await clickAt(v3d, -30, -30);
  const rejected = await textOf(v3d, "viewer3d-bone-message");
  check((await messageKey(v3d)) === "bone.msg.lumenDim", "軟部は受け付けず、理由と値が出る", rejected);
  check(
    (await v3d.getByTestId("viewer3d-bone-stats").count()) === 0 && (await v3d.getByTestId("viewer3d-bone-start").isDisabled()) && (await v3d.getByTestId("viewer3d-bone-click").count()) === 1,
    "しきい値は作らず、［骨をクリックして除く］は押せないまま。指定し直せる",
  );
  check((await v3d.locator('[data-testid^="scene3d-row-"]').count()) === 0 && (await bone<number>(v3d, 'diff("orig0")')) === 0, "標本の物体は出ず、画素も変わらない");
  await shot(v3d, "0-rejected-default-vr.png");
  await v3d.keyboard.press("Escape");

  console.log("\n[1] 血管 → しきい値");
  await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-AAA");
  await v3d.waitForTimeout(1500);
  await shot(v3d, "1-before.png");
  await v3d.getByTestId("viewer3d-bone-lumen").click();
  check((await v3d.getByTestId("viewer3d-bone-click").count()) === 1, "［血管を指定］でクリックを受ける面が出る");
  await v3d.keyboard.press("Escape");
  check((await v3d.getByTestId("viewer3d-bone-click").count()) === 0, "Esc で終わる");
  await pickLumen(v3d);
  const s = await readStats(v3d);
  check((await v3d.getByTestId("viewer3d-bone-click").count()) === 0 && s.n >= 5000, "クリックで標本 5000 個以上。指定は 1 回で終わる", s);
  const seMean = (3 * truth.noiseSd) / Math.sqrt(s.n);
  const seSd = (3 * truth.noiseSd) / Math.sqrt(2 * s.n);
  check(Math.abs(s.mean - truth.lumen) <= seMean + 0.05, "平均が真値 ± 3σ/√n（受入条件 3: 直径 25 mm 以上・縁の鋭い血管）", { mean: s.mean, truth: truth.lumen, tol: +seMean.toFixed(2) });
  check(Math.abs(s.sd - truth.noiseSd) <= seSd + 0.05, "SD が真値 ± 3σ/√(2n)（受入条件 3: 直径 25 mm 以上・縁の鋭い血管）", { sd: s.sd, truth: truth.noiseSd, tol: +seSd.toFixed(2) });
  check(Math.abs(s.mean - truth.lumen) < 5 && Math.abs(s.sd - truth.noiseSd) < 3, "標本は内腔（背景 40 HU や骨ではない）", s);
  const nv = await bone<number>(v3d, `countIn("orig", ${s.mean - 3 * s.sd}, ${s.mean + 3 * s.sd})`);
  const kRef = upperQuantile(1 / nv);
  const TRef = s.mean + kRef * s.sd;
  check(Math.abs(s.T - TRef) <= 0.05 + 0.05 + kRef * 0.05 && Math.abs(s.k - kRef) <= 0.01, "T は独立計算の μ + Φ⁻¹(1−1/N_v)·σ と表示の丸めの範囲で一致", { T: s.T, TRef: +TRef.toFixed(2), k: s.k, kRef: +kRef.toFixed(3), nv });
  check(s.expected <= 1.001, "誤って消える内腔の見込みは 1 以下", s.expected);
  check((await bone<number>(v3d, 'diff("orig")')) === 0, "血管の指定では画素が変わらない");
  check((await v3d.locator('[data-testid^="scene3d-row-"]').count()) === 1 && (await v3d.getByTestId("viewer3d-bone-sample").isChecked()), "受け付けると、血管の標本の物体が 1 つ出る");
  await v3d.getByTestId("viewer3d-mode-ortho").click();
  await v3d.waitForTimeout(1500);
  const greenOn = await bone<number>(v3d, "green()");
  await shot(v3d, "1b-sample-ortho.png");
  await v3d.getByTestId("viewer3d-bone-sample").uncheck();
  await v3d.waitForTimeout(800);
  const greenOff = await bone<number>(v3d, "green()");
  check(greenOn > 200 && greenOff < greenOn / 20, "直交断面に標本が緑で出る。外すと消える", { greenOn, greenOff });
  await v3d.getByTestId("viewer3d-bone-sample").check();
  await v3d.waitForTimeout(500);
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.waitForTimeout(1500);

  console.log("\n[2] 骨をクリックして除く");
  const AT = [[-14, 0], [14, -15], [-40, 0], [36, 0]]; // 椎体・大動脈・石灰化・輪の血管
  const litBefore = await bone<number[]>(v3d, `lit(${JSON.stringify(AT)}, ${PS})`);
  check(litBefore.every((v) => v > 10), "（前提）除く前は椎体・大動脈・石灰化・血管が写る（何も無い所は 0）", litBefore);
  await v3d.getByTestId("viewer3d-bone-start").click();
  await clickAt(v3d, -46, 36);
  check((await messageKey(v3d)) === "bone.msg.miss" && (await bone<number>(v3d, 'diff("orig")')) === 0, "何も無い所では「当たりません」で何も変わらない", await textOf(v3d, "viewer3d-bone-message"));
  await clickAt(v3d, 18, -22);
  const noSeed = await textOf(v3d, "viewer3d-bone-message");
  check((await messageKey(v3d)) === "bone.msg.noSeed" && (await bone<number>(v3d, 'diff("orig")')) === 0 && (await items(v3d)).length === 0, "骨の無い所（大動脈）では何も消えず、値と T が出る", noSeed);
  let t0 = Date.now();
  await clickAt(v3d, -14, 0);
  const secVertebra = (Date.now() - t0) / 1000;
  const l1 = await items(v3d);
  const changed1 = await bone<number>(v3d, 'diff("orig")');
  const said = num(await textOf(v3d, "viewer3d-bone-message"), /^([\d,]+) ボクセルを除きました/);
  check(l1.length === 1 && said === changed1 && l1[0].voxels === changed1, "文の件数・一覧の件数・配列を数えた件数が一致", { said, item: l1[0]?.voxels, array: changed1, sec: secVertebra });
  check(Math.abs(l1[0].ml - changed1 * voxelMl) <= 0.0051 && l1[0].filled > 1, "一覧の体積が配列の件数×ボクセル体積と一致し、内部を埋めている", { ...l1[0], expectMl: +(changed1 * voxelMl).toFixed(3) });
  const rRef = analyticEdge(truth, s.T, s.mean - 3 * s.sd);
  check(Math.abs(l1[0].r - rRef) <= Math.min(...truth.spacing), "縁の幅 r が解析解とボクセル間隔 1 つの範囲で一致", { r: l1[0].r, analytic: +rRef.toFixed(2) });
  const v = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.vertebra}, "orig")`);
  check(v.changed / v.total >= 0.995, "真値の椎体（皮質＋髄質）の 99.5% 以上が消えた", { ...v, fraction: +(v.changed / v.total).toFixed(4) });
  const farAorta = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.aorta}, "orig", ${BIT.far})`);
  const calc = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.calc}, "orig")`);
  const ring = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.ring}, "orig")`);
  const ringV = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.ringVessel}, "orig")`);
  check(farAorta.total > 10000 && farAorta.changed === 0, "骨から 4 mm より遠い大動脈内腔は 1 つも変わらない", farAorta);
  check(calc.total > 100 && calc.changed === 0 && ring.changed === 0 && ringV.changed === 0, "骨に触れない石灰化・骨の輪・輪の血管は変わらない", { calc, ring, ringV });
  check((await bone<number>(v3d, 'cacheDiff("cache")')) === 0, "元の画像（キャッシュ）は変わらない");
  await bone(v3d, 'save("one")');
  const litAfter = await bone<number[]>(v3d, `lit(${JSON.stringify(AT)}, ${PS})`);
  check(litAfter[0] < litBefore[0] * 0.4 && [1, 2, 3].every((i) => litAfter[i] > litBefore[i] * 0.8), "画面で椎体の位置は暗くなり、大動脈・石灰化・血管は残る", { before: litBefore, after: litAfter });
  const badge = await textOf(v3d, "viewer3d-bone-badge");
  check(badge.includes("骨を除いた表示") && badge.includes("元の画像は変わりません") && badge.includes("元の画像で確かめてください"), "札と注意書きが出る", badge);
  check(num(await textOf(v3d, "viewer3d-vcut-bone-note"), /^骨の除去 (\d+) 件はファイルに含まれません/) === 1 && (await v3d.getByTestId("viewer3d-vcut-export").isDisabled()), "書き出しに含まれない旨の件数が 1。投げ縄が無いので書き出しは押せない");
  await shot(v3d, "2-vertebra-removed.png");

  console.log("\n[3] 2 件目（骨の輪）と、押している間だけ戻して比べる");
  await clickAt(v3d, 43, 20);
  const l2 = await items(v3d);
  await bone(v3d, 'save("two")');
  const ring2 = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.ring}, "one")`);
  const ringV2 = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.ringVessel}, "one")`);
  check(l2.length === 2 && l2[1].voxels === (await bone<number>(v3d, 'diff("one")')), "2 件目の件数が配列の増分と一致", l2);
  check(ring2.changed / ring2.total >= 0.995 && ringV2.changed === 0, "骨の輪が消え、輪を通る血管は 1 つも変わらない", { ring2, ringV2 });
  await shot(v3d, "3-two-removed.png");
  await v3d.keyboard.press("Escape");
  check((await v3d.getByTestId("viewer3d-bone-click").count()) === 0, "Esc で骨のクリックを終える");
  const compare = v3d.getByTestId("viewer3d-bone-compare");
  await compare.scrollIntoViewIfNeeded();
  const cb = (await compare.boundingBox())!;
  await v3d.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  await v3d.mouse.down();
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("orig")')) === 0, "押している間は全ボクセルが元の値");
  await shot(v3d, "3b-holding-compare.png");
  await v3d.mouse.up();
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("two")')) === 0 && (await items(v3d)).length === 2, "離すと除いた状態にビット単位で戻る");
  await v3d.keyboard.press("Control+z");
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("one")')) === 0 && (await items(v3d)).length === 1, "比較は履歴に積まれていない（Ctrl+Z 1 回で 2 件目が戻る）");
  await v3d.keyboard.press("Control+Shift+z");
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("two")')) === 0, "やり直しで 2 件に戻る");

  console.log("\n[4] 1 件だけ戻す");
  await v3d.getByTestId("viewer3d-bone-restore").first().click();
  await v3d.waitForTimeout(500);
  const only = await bone<{ wrong: number; removed: number }>(v3d, 'onlyChangedWhere("orig", "one", "two")');
  const l3 = await items(v3d);
  check(only.wrong === 0 && only.removed > 0 && l3.length === 1 && l3[0].id === 2, "#1 を戻すと、#2 の分だけが消えた状態とビット単位で同じ", { only, l3 });
  await v3d.keyboard.press("Control+z");
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("two")')) === 0 && (await items(v3d)).length === 2, "［戻す］は 1 手で取り消せる");

  console.log("\n[5] 除いた所を色で表示");
  t0 = Date.now();
  await v3d.getByTestId("viewer3d-bone-highlight").check();
  await v3d.waitForFunction(() => document.querySelectorAll('[data-testid^="scene3d-row-"]').length === 2, undefined, { timeout: 120_000 });
  const secHighlight = (Date.now() - t0) / 1000;
  const litRed = await bone<number[]>(v3d, `lit(${JSON.stringify(AT)}, ${PS})`);
  check(litRed[0] > litAfter[0] + 15, "椎体の位置に色の物体が写る", { litRed, sec: secHighlight });
  check((await bone<number>(v3d, 'diff("two")')) === 0, "色の表示は画素を変えない");
  await shot(v3d, "5-highlight.png");
  // 既存の Ctrl+Z はチェックボックスにフォーカスがある間は効かないので、外してから押す。
  await v3d.evaluate("document.activeElement && document.activeElement.blur()");
  await v3d.keyboard.press("Control+z");
  await v3d.waitForTimeout(800);
  check((await items(v3d)).length === 1 && (await v3d.locator('[data-testid^="scene3d-row-"]').count()) === 2, "色の表示は履歴に積まれず、Ctrl+Z は除去を戻して色の表示も追従する");
  await v3d.keyboard.press("Control+y");
  await v3d.waitForTimeout(800);
  await v3d.getByTestId("viewer3d-bone-highlight").uncheck();
  await v3d.waitForTimeout(500);
  check((await v3d.locator('[data-testid^="scene3d-row-"]').count()) === 1 && (await bone<number>(v3d, 'diff("two")')) === 0, "外すと除いた所の物体が消える（残るのは血管の標本）");

  console.log("\n[6] 直交断面と平滑化");
  await v3d.getByTestId("viewer3d-mode-ortho").click();
  await v3d.waitForTimeout(1500);
  check(
    (await v3d.getByTestId("viewer3d-bone-lumen").isDisabled()) && (await v3d.getByTestId("viewer3d-bone-start").isDisabled()) && (await textOf(v3d, "viewer3d-bone-reason")).includes("VR・MIP・MinIP"),
    "直交断面では理由が出て押せない",
  );
  // 直交断面は LUT の色で描くので、除いた所は「何も無い所（値域の端と同じ色）」になる。
  const litOrtho = await bone<number[]>(v3d, `lit(${JSON.stringify([...AT, [-46, 36]])}, ${PS})`);
  check(Math.abs(litOrtho[0] - litOrtho[4]) <= 5 && litOrtho[1] > litOrtho[4] + 60 && (await bone<number>(v3d, 'diff("two")')) === 0, "直交断面で除いた所は値域の端（何も無い所と同じ色）、大動脈は写る", litOrtho);
  await shot(v3d, "6-ortho.png");
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.waitForTimeout(1500);
  check((await bone<number>(v3d, 'diff("two")')) === 0 && (await items(v3d)).length === 2, "VR に戻しても除去は残る");
  // 椎体の中の小箱で、描画の入力（平滑化したコピー）の最大値が埋め値（最小値）の近くになる。
  const centre = [-14, 0, 0].map((x, d) => Math.round((x - truth.origin[d]) / truth.spacing[d]));
  const extent = JSON.stringify([centre[0] - 3, centre[0] + 3, centre[1] - 3, centre[1] + 3, centre[2] - 3, centre[2] + 3]);
  const started = await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(1)");
  await v3d.waitForFunction("(() => { const s = window.__graphyDebug.getViewer3dSmoothing(); return s && !s.computing; })()", undefined, { timeout: 120_000 });
  const stats = (await v3d.evaluate(`window.__graphyDebug.getViewer3dMapperInput(${extent})`)) as { mean: number; std: number; smoothed: boolean } | null;
  if (!started || !stats) notReached("平滑化中の反映", `平滑化の読み出しができない（${JSON.stringify({ started, stats })}）`);
  else check(stats.smoothed && stats.mean < 0 && stats.std < 1, "平滑化の描画にも除去が反映される（椎体の中は埋め値で一様）", stats);
  await v3d.evaluate("window.__graphyDebug.setViewer3dSmoothing(0)");
  await v3d.waitForTimeout(1000);

  console.log("\n[7] すべて戻す");
  await v3d.getByTestId("viewer3d-bone-restore-all").click();
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("orig")')) === 0 && (await items(v3d)).length === 0 && (await v3d.getByTestId("viewer3d-bone-badge").count()) === 0, "元の配列に戻り、札も消える");
  await v3d.keyboard.press("Control+z");
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("two")')) === 0 && (await items(v3d)).length === 2, "Ctrl+Z で 2 件に戻る（1 手）");
  await v3d.getByTestId("viewer3d-bone-restore-all").click();
  await v3d.waitForTimeout(500);

  console.log("\n[7b] MIP のクリックで骨を除く");
  await v3d.getByTestId("viewer3d-mode-mip").click();
  await v3d.waitForTimeout(1500);
  await shot(v3d, "7b-mip-before.png");
  await v3d.getByTestId("viewer3d-bone-start").click();
  await clickAt(v3d, -14, 0);
  const lm = await items(v3d);
  const vm = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.vertebra}, "orig")`);
  check(lm.length === 1 && vm.changed / vm.total >= 0.995, "MIP で椎体をクリックすると除ける", { items: lm, fraction: +(vm.changed / vm.total).toFixed(4), message: await textOf(v3d, "viewer3d-bone-message") });
  await shot(v3d, "7b-mip-removed.png");
  await v3d.keyboard.press("Escape");
  await v3d.getByTestId("viewer3d-bone-restore-all").click();
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("orig")')) === 0, "（前提）全部戻した");
  await v3d.getByTestId("viewer3d-mode-vr").click();
  await v3d.waitForTimeout(1500);

  console.log("\n[8] 投げ縄と重なる除去を 1 件戻すと、投げ縄の分は残る");
  await v3d.evaluate(`window.__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [0, 0, 0], projection: "parallel", parallelScaleMm: ${PS} })`);
  await v3d.getByTestId("viewer3d-vcut-start").click();
  const area = (await v3d.locator('[data-testid="viewer3d-cut-done"]').count()) ? await v3d.locator("canvas").first().boundingBox() : null;
  if (!area) {
    notReached("投げ縄との重なり", "投げ縄の画面が出ない");
  } else {
    const k = area.height / (2 * PS);
    const at = (x: number, z: number): [number, number] => [area.x + area.width / 2 + x * k, area.y + area.height / 2 - z * k];
    const corners = [at(-22, 15), at(-12, 15), at(-12, -15), at(-22, -15)];
    await v3d.mouse.move(...corners[0]);
    await v3d.mouse.down();
    for (const c of [...corners.slice(1), corners[0]]) await v3d.mouse.move(...c, { steps: 6 });
    await v3d.mouse.up();
    await v3d.waitForTimeout(2000);
    await v3d.getByTestId("viewer3d-cut-done").click();
    const lasso = await bone<number>(v3d, 'diff("orig")');
    await bone(v3d, 'save("lasso")');
    check(lasso > 1000, "（前提）投げ縄で椎体の一部を切った", lasso);
    await v3d.getByTestId("viewer3d-bone-start").click();
    await clickAt(v3d, -6, 0);
    const l4 = await items(v3d);
    const more = await bone<number>(v3d, 'diff("lasso")');
    check(l4.length === 1 && more > 1000 && l4[0].voxels > more, "（前提）骨の除去の範囲が投げ縄の範囲と重なる", { voxels: l4[0]?.voxels, newly: more });
    await v3d.keyboard.press("Escape");
    await v3d.getByTestId("viewer3d-bone-restore").first().click();
    await v3d.waitForTimeout(500);
    check((await bone<number>(v3d, 'diff("lasso")')) === 0, "骨の除去を戻すと、投げ縄だけの状態にビット単位で戻る", await bone<number>(v3d, 'diff("lasso")'));
  }

  console.log("\n[9] T を手で変える");
  const input = v3d.getByTestId("viewer3d-bone-t-input");
  await input.fill("500");
  await v3d.getByTestId("viewer3d-bone-t-apply").click();
  const m = await readStats(v3d);
  check(m.T === 500 && (await textOf(v3d, "viewer3d-bone-manual")) === "手入力" && Math.abs(m.k - (500 - m.mean) / m.sd) < 0.05, "T=500 と k が出て「手入力」と表示", m);
  await shot(v3d, "9-manual-t.png");
  await v3d.close();
}

async function wideScenario(driver: DesktopDriver, dir: string, truthDir: string): Promise<void> {
  console.log("\n[10] 縁の広いファントム: 血管を守る");
  const { v3d, truth } = await importAndOpen(driver, dir, truthDir);
  await bone(v3d, 'save("orig")');
  await pickLumen(v3d);
  const s = await readStats(v3d);
  check(Math.abs(s.mean - truth.lumen) < 6 && s.n >= 5000, "（前提）内腔の標本", s);
  console.log(
    `  [参考] 縁の広い血管の偏り（合否に数えない）: 平均 ${s.mean} HU（真値との差 ${(s.mean - truth.lumen).toFixed(1)}・鋭い縁の許容 ±${((3 * truth.noiseSd) / Math.sqrt(s.n)).toFixed(2)}）` +
      `・SD ${s.sd} HU（差 ${(s.sd - truth.noiseSd).toFixed(1)}・許容 ±${((3 * truth.noiseSd) / Math.sqrt(2 * s.n)).toFixed(2)}）・T ${s.T} HU`,
  );
  // 画面の値は小数 1 桁に丸めてあるので、丸めの幅だけ内側の範囲にする（本体の領域に必ず含まれる）。
  const P = await bone<{ count: number }>(v3d, `flood("orig", [${truth.aortaCenter[0]}, ${truth.aortaCenter[1]}, 0], ${s.mean - 3 * s.sd + 0.2}, ${s.T - 0.05})`);
  check(P.count > 20000, "（前提）大動脈の内腔の範囲の連結領域（守られるはずの画素）", P);

  await v3d.getByTestId("viewer3d-bone-start").click();
  await clickAt(v3d, -14, 0);
  const unprotected = await bone<number>(v3d, 'regionChanged("orig")');
  check((await items(v3d)).length === 1 && unprotected > 100, "（前提）守らずに除くと、内腔の範囲の画素の一部が消える", { unprotected });
  await bone(v3d, 'save("removed")');
  await shot(v3d, "10a-wide-unprotected.png");
  await clickAt(v3d, 14, -12, { shift: true });
  const msg = await textOf(v3d, "viewer3d-bone-message");
  const restored = num(msg, /戻した ([\d,]+)/);
  const diff = await bone<number>(v3d, 'diff("removed")');
  check((await messageKey(v3d)) === "bone.msg.protected" && (await bone<number>(v3d, 'regionChanged("orig")')) === 0, "除いた後に Shift＋クリックで守ると、重なった分が戻る", { msg, left: await bone<number>(v3d, 'regionChanged("orig")') });
  check(restored === diff && restored > 100 && (await v3d.getByTestId("viewer3d-bone-protects").getAttribute("data-protects")) === "1", "文の「戻した」件数が配列の差と一致。守った 1 か所", { restored, diff });
  await v3d.keyboard.press("Control+z");
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("removed")')) === 0 && (await v3d.getByTestId("viewer3d-bone-protects").getAttribute("data-protects")) === "0", "Ctrl+Z 1 回で守る前に戻る");

  await v3d.getByTestId("viewer3d-bone-restore-all").click();
  await v3d.waitForTimeout(500);
  check((await bone<number>(v3d, 'diff("orig")')) === 0, "（前提）全部戻した");
  await clickAt(v3d, 14, -12, { shift: true });
  check((await messageKey(v3d)) === "bone.msg.protected" && (await bone<number>(v3d, 'diff("orig")')) === 0, "先に守る（画素は変わらない）", await textOf(v3d, "viewer3d-bone-message"));
  await clickAt(v3d, -14, 0);
  const left = await bone<number>(v3d, 'regionChanged("orig")');
  const vert = await bone<{ total: number; changed: number }>(v3d, `inLabel(${BIT.vertebra}, "orig")`);
  check((await items(v3d)).length === 1 && left === 0, "守ってから骨を除くと、守った領域は 1 つも変わらない", { left, vertebraRemoved: +(vert.changed / vert.total).toFixed(4) });
  check(vert.changed / vert.total > 0.9, "守っても椎体は消える", vert);
  await shot(v3d, "10b-wide-protected.png");
  await v3d.close();
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "v3d-bone-"));
  const userData = path.join(work, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  const started = Date.now();
  try {
    for (const variant of ["sharp", "wide"]) {
      execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-bone-cta-phantom.py"), path.join(work, variant), path.join(work, `${variant}-truth`), "--variant", variant], { stdio: "inherit" });
    }
    await driver.start();
    await driver.page.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.update.skipVersion', '0.8.1')");
    await sharpScenario(driver, path.join(work, "sharp"), path.join(work, "sharp-truth"));
    await wideScenario(driver, path.join(work, "wide"), path.join(work, "wide-truth"));

    console.log("\n[11] スクリーンショットの大きさ");
    const sizes = new Set(shots.map((s) => s.size.join("x")));
    check(shots.length >= 9 && sizes.size === 1 && shots.every((s) => s.size[0] >= 600 && s.size[1] >= 400), "全部同じ大きさで、極端に小さくない", { n: shots.length, sizes: [...sizes] });
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}（${Math.round((Date.now() - started) / 1000)} 秒）`);
  if (failures.length) process.exitCode = 1;
}

void main();
