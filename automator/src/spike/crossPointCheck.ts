/*
 * 3D ポイント（指した点を同じ患者・同じ座標系の全 2D タイルに示す）の実機検証スパイク。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18741 GRAPHY_AUTOMATOR_SCP_PORT=18742 GRAPHY_AUTOMATOR_VITE_PORT=18743 \
 *     timeout 900 npx tsx src/spike/crossPointCheck.ts
 *
 * 検査用データは `crossPointGen.py` が**毎回 UID を新しく**作る（軸位・冠状・矢状を別シリーズに、同じ座標系で）。
 * 正解は 3D 形状（患者座標 LPS mm の球 2 個。manifest）。**画面から測る側は、アプリの座標計算を使わない**:
 *   - 球の画面位置は、タイルのスクリーンショットから白い塊の重心を求める（アプリの幾何と独立）。
 *   - 印の画面位置は、印の SVG が持つ座標（data-x/y）＋ SVG の画面上の位置。
 *   - 点は `getCrossPoint()`（患者座標）を球の中心と突き合わせる。
 *
 * 検査:
 *   1. AX で球 S1 を指す → 点が S1 の中心に ±1.5mm。COR・SAG はそのスライスへ移り（添字は幾何から別に求めた値）、
 *      3 タイルすべてで、印が球の画面上の重心に ±3px で重なる。
 *   2. ドラッグで点を動かすと、他タイルの印が追従する（1 操作あたりの所要時間も測る）。
 *   3. 負例: Sync OFF のタイルは動かず面外の距離（mm）が出る／冠状の一部だけのシリーズは範囲外／
 *      座標系が違うシリーズは出ない（理由つき）／W/L ツールに替えると点は変わらず W/L が効く／Esc で全タイルの印が消える。
 *
 * 前提: backend jar（今のビルド）・frontend/desktop/automator の依存・python3 + pydicom + numpy。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cross-point-check");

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
  patientId: string;
  series: Record<string, string>;
  grid: { cols: number; rows: number; nz: number; psCol: number; psRow: number; dz: number; x0: number; y0: number };
  spheres: { name: string; c: [number, number, number]; r: number; hu: number }[];
  corPartSlices: number;
}

const getPoint = (p: Page): Promise<{ p: number[]; forUid: string; patientKey: string } | null> =>
  p.evaluate(`window.__graphyDebug.getCrossPoint()`) as Promise<{ p: number[]; forUid: string; patientKey: string } | null>;

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 説明の完全一致（"CP-COR" が "CP-COR-PART" に当たらない）。 */
const descRe = (desc: string): RegExp => new RegExp(`${desc}(?![-\\w])`);

/** タイルのルート（series-viewer-root）から、見出しも含むタイル全体（Sync ボタンを持つ最も近い祖先）。 */
const wrapperOf = (root: Locator): Locator => root.locator("xpath=ancestor::*[.//button[@data-testid='tile-sync-toggle']][1]");

async function tileByDesc(v: Page, desc: string): Promise<{ root: Locator; wrap: Locator }> {
  const roots = v.locator('[data-testid="series-viewer-root"]');
  const n = await roots.count();
  for (let i = 0; i < n; i++) {
    const root = roots.nth(i);
    const wrap = wrapperOf(root);
    const text = (await wrap.innerText().catch(() => "")) ?? "";
    if (descRe(desc).test(text)) return { root, wrap };
  }
  throw new Error(`タイルが見つかりません: ${desc}`);
}

async function ensureControls(root: Locator): Promise<void> {
  const slider = root.getByTestId("dim-slider-z");
  if (await slider.isVisible().catch(() => false)) return;
  await root.getByTestId("series-controls-toggle").click().catch(() => {});
  await slider.waitFor({ state: "visible", timeout: 5_000 });
}
async function getZ(root: Locator): Promise<number> {
  await ensureControls(root);
  return Number(await root.getByTestId("dim-slider-z").inputValue());
}
async function setZ(v: Page, root: Locator, z: number): Promise<void> {
  await ensureControls(root);
  await root.getByTestId("dim-slider-z").fill(String(z));
  await v.waitForTimeout(700);
}

async function canvasBox(root: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await root.locator("canvas").first().boundingBox();
  if (!b) throw new Error("canvas が見つかりません");
  return b;
}

/**
 * タイルのスクリーンショットから、白い塊（HU 900 の球）の重心を求める（ページ座標 px）。
 * アプリの座標計算は使わない。中央寄りだけを見る（四隅の文字を避ける）。印（水色）は白ではないので混ざらない。
 */
async function blobCentroid(v: Page, root: Locator): Promise<{ x: number; y: number; n: number } | null> {
  const box = await canvasBox(root);
  const buf = await v.screenshot({ clip: box });
  const r = (await v.evaluate(
    async ({ b64, w, h }) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([arr], { type: "image/png" }));
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const g = c.getContext("2d")!;
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const sx = bmp.width / w;
      const sy = bmp.height / h;
      let sumX = 0;
      let sumY = 0;
      let n = 0;
      for (let y = Math.floor(bmp.height * 0.12); y < Math.floor(bmp.height * 0.88); y++) {
        for (let x = Math.floor(bmp.width * 0.1); x < Math.floor(bmp.width * 0.9); x++) {
          const i = (y * bmp.width + x) * 4;
          if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) {
            sumX += x;
            sumY += y;
            n++;
          }
        }
      }
      return n > 0 ? { x: sumX / n / sx, y: sumY / n / sy, n } : null;
    },
    { b64: buf.toString("base64"), w: box.width, h: box.height },
  )) as { x: number; y: number; n: number } | null;
  return r ? { x: box.x + r.x, y: box.y + r.y, n: r.n } : null;
}

/** 印（SVG）が示す画面位置（ページ座標 px）と状態。 */
async function markerOf(root: Locator): Promise<{ status: string; x: number | null; y: number | null; text: string } | null> {
  const m = root.locator('[data-testid="cross-point-marker"]');
  if ((await m.count()) === 0) return null;
  const status = (await m.first().getAttribute("data-status")) ?? "";
  const text = ((await m.first().textContent()) ?? "").trim();
  if (status !== "on") return { status, x: null, y: null, text };
  const dx = Number(await m.first().getAttribute("data-x"));
  const dy = Number(await m.first().getAttribute("data-y"));
  const rect = (await m.first().boundingBox())!;
  return { status, x: rect.x + dx, y: rect.y + dy, text };
}

async function openViewerWith(d: DesktopDriver, desc: string): Promise<Page> {
  const mainPage = d.page;
  const row = mainPage.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await row.click();
  const viewer = await d.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await viewer.waitForTimeout(2500);
  return viewer;
}

/** 左パネルの一覧から、説明に desc を含むシリーズをタイルへ足す。 */
async function addTile(v: Page, desc: string): Promise<void> {
  const before = await v.locator('[data-testid="series-viewer-root"]').count();
  const panel = v.getByTestId("left-panel");
  const row = panel.locator("div").filter({ hasText: descRe(desc) }).filter({ has: v.getByTestId("series-toggle") }).last();
  await row.getByTestId("series-toggle").click();
  await v.waitForFunction((n) => document.querySelectorAll('[data-testid="series-viewer-root"]').length > n, before, { timeout: 30_000 });
  await v.waitForTimeout(1500);
}

async function setSync(wrap: Locator, on: boolean): Promise<void> {
  const btn = wrap.getByTestId("tile-sync-toggle");
  const color = async () => await btn.evaluate((e) => getComputedStyle(e).color);
  const isOn = async () => (await color()) === "rgb(11, 92, 173)";
  if ((await isOn()) !== on) await btn.click();
  await btn.page().waitForTimeout(300);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "crossPointGen.py"), genDir, manifestPath], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  const S1 = M.spheres[0];
  const G = M.grid;

  const d = new DesktopDriver();
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());

    console.log("\n[1] 軸位で球 S1 を指す → 冠状・矢状が追従し、3 タイルとも印が球の上に重なる");
    const v = await openViewerWith(d, "CP-AX");
    await addTile(v, "CP-COR");
    await addTile(v, "CP-SAG");
    const ax = await tileByDesc(v, "CP-AX");
    const cor = await tileByDesc(v, "CP-COR");
    const sag = await tileByDesc(v, "CP-SAG");
    for (const t of [ax, cor, sag]) await setSync(t.wrap, true);
    check((await v.locator('[data-testid="series-viewer-root"]').count()) === 3, "3 タイルが開いている");

    // 軸位を球 S1 の面（z = 24 → 添字 8）へ。Sync ON なので他タイルも動くが、あとで指した点で上書きされる。
    const kAx = Math.round(S1.c[2] / G.dz);
    await setZ(v, ax.root, kAx);
    check((await getZ(ax.root)) === kAx, `軸位が球 S1 の面（添字 ${kAx}）にいる`);
    await v.waitForTimeout(800);
    const bAx = await blobCentroid(v, ax.root);
    check(!!bAx && bAx.n > 200, "軸位に球の白い塊が写っている（スクリーンショット）", bAx);
    await v.screenshot({ path: path.join(OUT_DIR, "1-before.png") });

    check(await v.getByTestId("tool-cross-point").isVisible(), "ツールバーに「3D ポイント」がある");
    await v.getByTestId("tool-cross-point").click();
    await v.mouse.click(bAx!.x, bAx!.y);
    await v.waitForTimeout(1200);
    const pt = await getPoint(v);
    check(!!pt && dist(pt.p, S1.c) <= 1.5, "点（患者 LPS）が球 S1 の中心に ±1.5 mm", { pt, expected: S1.c });
    check(!!pt && Math.abs(pt.p[2] - S1.c[2]) < 1e-6, "点の z は軸位の面（z=24）に落ちている");

    // 添字は幾何から別に求める: 冠状は法線 +y（j = (y-Y0)/psRow）、矢状は法線 -x（昇順に並べると逆順）。
    const jCor = Math.round((S1.c[1] - G.y0) / G.psRow);
    const iSag = Math.round((S1.c[0] - G.x0) / G.psCol);
    const kSag = G.cols - 1 - iSag;
    const zCor = await getZ(cor.root);
    const zSag = await getZ(sag.root);
    check(Math.abs(zCor - jCor) <= 1, `冠状のスライスが球の面（期待 ${jCor}）へ移った`, { zCor, jCor });
    check(Math.abs(zSag - kSag) <= 1, `矢状のスライスが球の面（期待 ${kSag}）へ移った`, { zSag, kSag });

    for (const [name, t] of [["軸位", ax], ["冠状", cor], ["矢状", sag]] as const) {
      const mk = await markerOf(t.root);
      const blob = await blobCentroid(v, t.root);
      check(!!mk && mk.status === "on", `${name}: 印が「面内（十字）」で出ている`, mk);
      check(!!blob && blob.n > 100, `${name}: 球の白い塊が写っている`, blob);
      if (mk && mk.x != null && blob) {
        const err = Math.hypot(mk.x - blob.x, mk.y! - blob.y);
        check(err <= 3, `${name}: 印が球の画面上の重心に ±3px で重なる（誤差 ${err.toFixed(2)}px）`, { mk, blob });
      }
    }
    await v.screenshot({ path: path.join(OUT_DIR, "1-after.png") });

    console.log("\n[1b] 指す側を全部替える（軸位・冠状・矢状の全 6 組）。球 S2 も指す");
    const all = [["軸位", ax], ["冠状", cor], ["矢状", sag]] as const;
    for (const sph of M.spheres) {
      // 球 sph の面へ 3 タイルを揃える（Sync ON なので軸位で点を指して揃える）
      await setZ(v, ax.root, Math.round(sph.c[2] / G.dz));
      const ba = await blobCentroid(v, ax.root);
      await v.mouse.click(ba!.x, ba!.y);
      await v.waitForTimeout(900);
      for (const [sn, st] of all) {
        const bs = await blobCentroid(v, st.root);
        check(!!bs && bs.n > 60, `${sph.name}: 指す側（${sn}）に球が写っている`, bs);
        if (!bs) continue;
        await v.mouse.click(bs.x, bs.y);
        await v.waitForTimeout(900);
        const q = await getPoint(v);
        check(!!q && dist(q.p, sph.c) <= 1.5, `${sph.name}: ${sn}で指す → 点が球の中心に ±1.5mm`, { q, c: sph.c });
        {
          const msrc = await markerOf(st.root);
          const bsrc = await blobCentroid(v, st.root);
          const zs = await Promise.all(all.map(([, t]) => getZ(t.root)));
          console.log(`  診断 ${sph.name} ${sn}: click=(${bs.x.toFixed(1)},${bs.y.toFixed(1)}) 指した側の印=(${msrc?.x?.toFixed(1)},${msrc?.y?.toFixed(1)}) 球=(${bsrc?.x.toFixed(1)},${bsrc?.y.toFixed(1)}) p=${JSON.stringify(q?.p.map((x) => +x.toFixed(2)))} 正解=${JSON.stringify(sph.c)} z(ax,cor,sag)=${zs}`);
        }
        for (const [tn, tt] of all) {
          if (tt === st) continue;
          const mk = await markerOf(tt.root);
          const bt = await blobCentroid(v, tt.root);
          const err = mk && mk.x != null && bt ? Math.hypot(mk.x - bt.x, mk.y! - bt.y) : NaN;
          // 別の向きのタイルで指すと、指す側の画面 1px（このタイルでは約 1mm）が精度の限界になる。
          // さらに点の x が 1 スライス分ずれた隣のスライスが選ばれることがある（診断: 冠状の click が x を 1mm 外し、矢状が隣の面へ移った）。
          // そこで許容は、実座標で 1.5mm ≒ 軸位の画面で 6px とする（同じタイルで指す [1] は 3px のまま）。
          check(!!mk && mk.status === "on" && err <= 6, `${sph.name}: ${sn}→${tn} 印が球に重なる（誤差 ${err.toFixed(2)}px。許容 6px ≒ 1.5mm）`, { mk, bt });
        }
      }
    }

    console.log("\n[2] ドラッグで点を動かすと、冠状・矢状の印が追従する（所要時間も測る）");
    const m0 = await markerOf(cor.root);
    const steps = 20;
    const t0 = Date.now();
    await v.mouse.move(bAx!.x, bAx!.y);
    await v.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await v.mouse.move(bAx!.x + i * 2, bAx!.y + i);
      await v.evaluate("new Promise((r) => requestAnimationFrame(() => r(null)))");
    }
    await v.mouse.up();
    const per = (Date.now() - t0) / steps;
    await v.waitForTimeout(600);
    const m1 = await markerOf(cor.root);
    const pt2 = await getPoint(v);
    check(!!pt2 && !!pt && dist(pt2.p, pt.p) > 3, "ドラッグで点が動いた（患者座標）", { pt, pt2 });
    check(!!m0 && !!m1 && m0.x != null && m1.x != null && Math.abs(m1.x - m0.x) > 5, "冠状の印の画面位置が追従して動いた", { m0, m1 });
    check(per <= 100, `ドラッグ 1 操作あたりの所要時間が 100ms 以内（平均 ${per.toFixed(1)}ms。フレーム待ちを含む）`);
    // 点を球 S1 へ戻す
    await v.mouse.click(bAx!.x, bAx!.y);
    await v.waitForTimeout(800);

    console.log("\n[3] 負例");
    // 3a. Sync OFF のタイル: 印の状態は出るがスライスは動かない。
    await setSync(cor.wrap, false);
    await setZ(v, cor.root, 5);
    const zBefore = await getZ(cor.root);
    await v.mouse.click(bAx!.x + 30, bAx!.y + 20);
    await v.waitForTimeout(900);
    const zAfter = await getZ(cor.root);
    check(zAfter === zBefore, "Sync OFF の冠状タイルは、点を指してもスライスが動かない", { zBefore, zAfter });
    const mOff = await markerOf(cor.root);
    check(!!mOff && mOff.status === "off" && /mm/.test(mOff.text), "Sync OFF のタイルには面外の距離（mm）が出る", mOff);
    await setSync(cor.wrap, true);

    // 3b. 範囲外 / 座標系違い
    await addTile(v, "CP-COR-PART");
    await addTile(v, "CP-AX-OFOR");
    const part = await tileByDesc(v, "CP-COR-PART");
    const ofor = await tileByDesc(v, "CP-AX-OFOR");
    await setSync(part.wrap, true);
    await setSync(ofor.wrap, true);
    // 球 S1 を再び指す（軸位を S1 の面へ戻す。既存の Sync がほかのタイルを動かすので、基準はそのあとに読む）
    await setZ(v, ax.root, kAx);
    await v.waitForTimeout(800);
    const bAx2 = await blobCentroid(v, ax.root);
    const zPart0 = await getZ(part.root);
    const zOfor0 = await getZ(ofor.root);
    await v.mouse.click(bAx2!.x, bAx2!.y);
    await v.waitForTimeout(1200);
    check(!!(await getPoint(v)) && dist((await getPoint(v))!.p, S1.c) <= 1.5, "S1 を再び指せた");
    const zPart1 = await getZ(part.root);
    const zOfor1 = await getZ(ofor.root);
    const mPart = await markerOf(part.root);
    const mOfor = await markerOf(ofor.root);
    check(zPart1 === zPart0, "冠状の一部のタイルは、範囲外の点では動かない", { zPart0, zPart1 });
    check(!!mPart && mPart.status === "out" && /範囲外/.test(mPart.text), "範囲外のタイルには「範囲外」が出る", mPart);
    check(zOfor1 === zOfor0, "座標系が違う軸位タイルは動かない", { zOfor0, zOfor1 });
    check(!!mOfor && mOfor.status === "foreign" && /座標系/.test(mOfor.text), "座標系違いのタイルには理由が出る（印は出ない）", mOfor);
    await v.screenshot({ path: path.join(OUT_DIR, "3-negatives.png") });

    // 3c. W/L ツールに替えると、W/L が効き、点は変わらない。
    const ptKeep = await getPoint(v);
    const wlBefore = (await v.evaluate(`window.__graphyDebug.getViewportProperties()`)) as Array<{ windowLevel: { center: number; width: number } | null }>;
    await v.getByTestId("toolbar-tool-wl").click();
    await v.mouse.move(bAx2!.x - 40, bAx2!.y - 40);
    await v.mouse.down();
    await v.mouse.move(bAx2!.x + 30, bAx2!.y + 10, { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(600);
    const wlAfter = (await v.evaluate(`window.__graphyDebug.getViewportProperties()`)) as Array<{ windowLevel: { center: number; width: number } | null }>;
    const ptAfterWl = await getPoint(v);
    check(JSON.stringify(wlBefore.map((x) => x.windowLevel)) !== JSON.stringify(wlAfter.map((x) => x.windowLevel)), "W/L ツールに替えると W/L が変わる（従来どおり）");
    check(!!ptKeep && !!ptAfterWl && dist(ptKeep.p, ptAfterWl.p) < 1e-9, "W/L の操作では点は変わらない");

    // 3d. Esc で全タイルの印が消える。
    await v.keyboard.press("Escape");
    await v.waitForTimeout(500);
    check((await getPoint(v)) === null, "Esc で点が消える（患者座標）");
    check((await v.locator('[data-testid="cross-point-marker"]').count()) === 0, "Esc で全タイルの印が消える（画面）");
    await v.screenshot({ path: path.join(OUT_DIR, "4-cleared.png") });
  } finally {
    await d.stop();
  }

  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`スクリーンショット: ${OUT_DIR}`);
  process.exit(failures.length ? 1 : 0);
}

void main();
