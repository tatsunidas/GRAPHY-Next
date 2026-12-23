/*
 * DTI プラグインの実アプリ検査: 線維束を本体の 3D ビューアへ出す（host.showLines）と、AI ツール（MCP 経由）。
 *
 * 合成ファントム（束 A・B・C の位置と向きが既知）を取り込み、プラグインの窓で既定のまま計算・追跡してから:
 *   [H] ［本体の 3D ビューアで表示］→ 3D 窓が開き、3 断面の表示になる。線の本数が画面の本数と一致。
 *       線の点（各線の先頭・中央・末尾）がすべて真値の束から 1 画素以内。色が真値の向きと合う。
 *       負例: 点の x を鏡映すると束から外れる／色の赤と青を入れ替えた期待値では合わない。
 *       ROI で絞ってもう一度押すと、同じ窓のまま線が置き換わり、利用者が変えた表示と視点は変わらない。
 *   [M] MCP（実際の stdio 中継）: 既定（公開なし）ではツールが出ない・呼べない。公開すると 2 つのツールが出る。
 *       tractography_summary の本数・長さが画面の値と一致（窓の結果を使い回す）。条件を変えると追跡し直す。
 *       tractography_show_3d のあと、3D 窓の線の本数がツールの戻りと一致。範囲外の引数は拒否。
 *       結果・監査ログ・stderr に、検査データの患者名・ID・検査 UID が 0 件。
 *
 * 実行:  cd automator && DTI_PHANTOM=<dwi/ と truth.json を持つフォルダ> npx tsx src/spike/dtiHost3dMcpCheck.ts
 *   前提: プラグインの ui.js（ビルド済み）、backend jar、desktop/mcp/run.cjs（frontend で npm run build:mcp）。JDK を PATH に足す。
 *   DTI_PORT_BASE で専用ポート、DTI_TAG で出力フォルダ、DTI_PLUGIN_DIR でプラグインの場所。
 * 結果は 合格・失敗・未達 に分けて数える。患者情報を含まない合成データ。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-host3d-mcp", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const PH = process.env.DTI_PHANTOM;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);
const PORTS = { http: P0, scp: P0 + 1, vite: P0 + 2 };
const TOOL = `plugin__${PLUGIN_ID}__`;

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 600)}`}`);
    failures.push(label);
  }
}
function notReached(label: string, why: string): void {
  console.log(`  [未達] ${label} — ${why}`);
  unreached.push(label);
}
function note(text: string): void {
  console.log(`  [計測] ${text}`);
  measured.push(text);
}

interface Truth {
  dims: [number, number, number];
  labels: number[];
  bvals: number[];
  fiberIndex: number[];
  fiberDirLps: [number, number, number][];
  labelNames: Record<string, string>;
  spacing: number;
  iop: number[];
  ipp0: [number, number, number];
  sliceStep: [number, number, number];
}
interface TrackRef {
  aggregate: { seeds: number; lines: number; medianMm: number; maxMm: number };
  bundles: Record<string, { lines: number }>;
  roi: { linesThrough: number } | null;
}
type LinesState = {
  id: string; key: string; name: string; visible: boolean; lineCount: number; pointCount: number; bounds: number[];
  scalarVisibility: boolean; mapperPointCount: number; mapperLineCells: number;
  samples: { line: number; points: number[][]; colors: number[][] }[];
};

/** 検査用の補助プラグイン: 2D ビューアに ROI を 1 つ作る（本体の host.createRoi）。 */
const HELPER_ID = "dti-roi-helper";
const HELPER_UI = `export function activate(host) {
  const r = window.__dtiRoiReq;
  (async () => {
    const t = host.getTargets().find((x) => x.seriesUid === r.seriesUid);
    if (!t) { window.__dtiRoiRes = { ok: false, reason: "no-target" }; return; }
    let best = -1, bestD = Infinity;
    for (let z = 0; z < r.nz; z++) {
      const px = await host.getPixelData(t.tileId, { sliceIndex: z });
      const d = Math.hypot(px.ipp[0] - r.sliceIpp[0], px.ipp[1] - r.sliceIpp[1], px.ipp[2] - r.sliceIpp[2]);
      if (d < bestD) { bestD = d; best = z; }
    }
    host.goTo(t.tileId, { sliceIndex: best });
    await new Promise((f) => setTimeout(f, 1500));
    window.__dtiRoiRes = { ...host.createRoi(t.tileId, r.req), sliceIndex: best, sliceDistMm: bestD };
  })().catch((e) => { window.__dtiRoiRes = { ok: false, reason: String(e) }; });
}
export default { activate };
`;

async function main(): Promise<number> {
  if (!PH || !fs.existsSync(path.join(PH, "dwi")) || !fs.existsSync(path.join(PH, "truth.json")) || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js"))) {
    console.log("【未達】入力が足りません（DTI_PHANTOM / プラグインの ui.js）。合格ではありません。");
    return 2;
  }
  if (!fs.existsSync(path.join(AUTOMATOR_ROOT, "..", "desktop", "mcp", "run.cjs"))) {
    console.log("【未達】desktop/mcp/run.cjs がありません（frontend で npm run build:mcp）。合格ではありません。");
    return 2;
  }
  const truth = JSON.parse(fs.readFileSync(path.join(PH, "truth.json"), "utf8")) as Truth;
  const [nx, ny, nz] = truth.dims;
  const nVol = truth.bvals.length;
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [id, files] of [[PLUGIN_ID, null], [HELPER_ID, HELPER_UI]] as const) {
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    if (files === null) {
      for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));
    } else {
      fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify({
        id, name: "DTI ROI helper (test only)", version: "0.0.1", engines: { graphy: ">=0.6.1" }, description: "test helper", author: "test",
        license: "UNLICENSED", contributes: ["viewer2d.menu"], ui: "ui.js", permissions: ["read-pixels"],
      }));
      fs.writeFileSync(path.join(dst, "ui.js"), files);
    }
  }
  console.log(`  プラグインの ui.js: ${fs.statSync(path.join(PLUGIN_DIR, "ui.js")).mtime.toISOString()}`);

  // ---- 真値: 束の画素（1 画素広げた集合）と、画素ごとの向き ----
  const n3 = (v: number[]) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const row = truth.iop.slice(0, 3), col = truth.iop.slice(3, 6), nrm = n3(truth.sliceStep), dz = Math.hypot(...truth.sliceStep);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const toIndex = (p: number[]): [number, number, number] => {
    const d = [p[0] - truth.ipp0[0], p[1] - truth.ipp0[1], p[2] - truth.ipp0[2]];
    return [Math.round(dot(d, row) / truth.spacing), Math.round(dot(d, col) / truth.spacing), Math.round(dot(d, nrm) / dz)];
  };
  const dirAt = new Map<number, number[]>();
  truth.fiberIndex.forEach((v, k) => dirAt.set(v, truth.fiberDirLps[k]));
  const near = new Set<number>();
  for (const v of truth.fiberIndex) {
    const i = v % nx, j = Math.floor(v / nx) % ny, k = Math.floor(v / (nx * ny));
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const ii = i + a, jj = j + b, kk = k + c;
      if (ii >= 0 && jj >= 0 && kk >= 0 && ii < nx && jj < ny && kk < nz) near.add(ii + jj * nx + kk * nx * ny);
    }
  }
  const lin = (q: [number, number, number]) => (q[0] < 0 || q[1] < 0 || q[2] < 0 || q[0] >= nx || q[1] >= ny || q[2] >= nz ? -1 : q[0] + q[1] * nx + q[2] * nx * ny);
  /** 束から 1 画素以内にない点の数。 */
  const outside = (pts: number[][]) => pts.filter((p) => !near.has(lin(toIndex(p)))).length;
  /** 体積の中心（鏡映の負例に使う）。 */
  const center = [0, 1, 2].map((r) => truth.ipp0[r] + ((nx - 1) / 2) * truth.spacing * row[r] + ((ny - 1) / 2) * truth.spacing * col[r] + ((nz - 1) / 2) * truth.sliceStep[r]);
  /** 点の色（RGB）と、その点の画素の真値の向きとの角度（度）。束の画素でなければ null。 */
  const colorAngle = (p: number[], rgb: number[], swapRB = false): number | null => {
    const d = dirAt.get(lin(toIndex(p)));
    if (!d) return null;
    const e = swapRB ? [Math.abs(d[2]), Math.abs(d[1]), Math.abs(d[0])] : d.map(Math.abs);
    const c = Math.min(1, dot(n3(rgb), n3(e)));
    return (Math.acos(c) * 180) / Math.PI;
  };

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-h3d-ud-"));
  const prefsFile = path.join(userData, "mcp.json");
  fs.writeFileSync(prefsFile, JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(PH, "dwi")]);
    check(imp.failed === 0 && imp.imported === nVol * nz, `（前提）${nVol * nz} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientName?: string; patientId?: string }[];
    const studyUid = studies[0].studyInstanceUid;
    const series = (await (await fetch(`${base}/api/studies/${studyUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const srcUid = series[0].seriesInstanceUid;
    const phi = [studies[0].patientName, studies[0].patientId, studyUid, srcUid].filter((v): v is string => typeof v === "string" && v.trim().length >= 3);

    const mainPage = driver.page;
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await mainPage.reload({ waitUntil: "domcontentloaded" });
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(mainPage, createStepRecorder());
    await mainPage.locator(`[data-testid="series-row-${srcUid}"]`).click();
    await mainPage.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await mainPage.waitForTimeout(1500);
    const viewer: Page = await driver.waitForNewPage(() => mainPage.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });
    viewer.on("console", (m) => { if (m.type() === "error") console.log(`  [viewer error] ${m.text().slice(0, 300)}`); });

    console.log("\n[1] プラグインの窓で、既定のまま計算して追跡する");
    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    await t("add-current").click();
    await viewer.waitForFunction((n) => document.querySelectorAll('.graphy-plugin-window [data-testid="input-row"]').length === n, nVol, { timeout: 120_000 });
    await viewer.waitForFunction(() => !(document.querySelector('.graphy-plugin-window [data-testid="run"]') as HTMLButtonElement).disabled, undefined, { timeout: 20_000 });
    await t("tract-show-host").scrollIntoViewIfNeeded();
    check(await t("tract-show-host").isDisabled(), "線が無い間、［本体の 3D ビューアで表示］は無効");
    check((await t("tract-host-unavailable").count()) === 0, "この本体には線を出す口がある（「無い」の注記は出ない）");
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る", await t("status-box").innerText());
    await viewer.waitForTimeout(2500);
    await t("track").click();
    await viewer.waitForFunction(() => /追跡しました|追跡できません/.test(document.querySelector('.graphy-plugin-window [data-testid="track-status"]')?.textContent ?? ""), undefined, { timeout: 600_000 });
    const ts = (await t("track-status").textContent()) ?? "";
    const mT = /種 (\d+) 個 → 線 (\d+) 本（長さの下限未満で除いた (\d+) 本）。 長さは中央 ([\d.]+) mm、最大 ([\d.]+) mm。/.exec(ts);
    check(!!mT, "🔴 追跡が通る", ts);
    if (!mT) throw new Error("追跡できないので、続きは確かめられない");
    const screen = { seeds: +mT[1], lines: +mT[2], short: +mT[3], median: +mT[4], max: +mT[5] };
    console.log(`  画面: ${JSON.stringify(screen)}`);
    const sumText = async () => (await t("sel-summary").textContent()) ?? "";
    const matched = async () => Number(/条件に合う線 (\d+) 本/.exec(await sumText())?.[1] ?? NaN);
    check((await matched()) === screen.lines, "絞り込み前は、条件に合う線が全部", await sumText());

    // 束 B の中ほどに半径 12 mm の円の ROI（あとで「通過」に使う）。参照実装で、通る線の本数を別に求める。
    const ownB = truth.fiberIndex.filter((v) => truth.labels[v] === 3);
    const cv = ownB[Math.floor(ownB.length / 2)];
    const ci = cv % nx, cj = Math.floor(cv / nx) % ny, ck = Math.floor(cv / (nx * ny));
    const RAD = 12;
    const ref = JSON.parse(execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "dti-track-reference.py"), path.join(PH, "truth.json"), "--roi", `${ci},${cj},${ck},${RAD},${RAD}`], { encoding: "utf8", maxBuffer: 1 << 26 })) as TrackRef;
    check(Math.abs(screen.lines - ref.aggregate.lines) <= Math.max(2, 0.01 * ref.aggregate.lines), `（前提）線の本数が参照実装 ${ref.aggregate.lines} と 1% 以内`, screen.lines);

    console.log("\n[H] ［本体の 3D ビューアで表示］");
    check(!(await t("tract-show-host").isDisabled()), "追跡のあと、ボタンが押せる");
    const tH = Date.now();
    const v3d = await driver.waitForNewPage(() => t("tract-show-host").click(), (u) => u.includes("viewer3d"));
    v3d.on("console", (m) => { if (m.type() === "error") console.log(`  [3d error] ${m.text().slice(0, 200)}`); });
    await v3d.locator('[data-testid="viewer3d-mode-vr"]').waitFor({ timeout: 180_000 });
    await v3d.waitForFunction("window.__graphyDebug.getScene3dLines().length >= 1", null, { timeout: 120_000 });
    note(`ボタンから 3D 窓に線が出るまで ${Date.now() - tH} ms（窓の起動とボリュームの読み込みを含む）`);
    await v3d.waitForTimeout(3000);
    const hs = (await t("tract-host-status").textContent()) ?? "";
    const mH = /本体の 3D ビューアに表示しました（線 (\d+) 本）。/.exec(hs);
    check(!!mH && +mH[1] === screen.lines && !/間引いて/.test(hs), "窓の文: 表示した線の本数が全部の本数（間引きなし）", hs);
    const lines = (n: number) => v3d.evaluate(`window.__graphyDebug.getScene3dLines(${n})`) as Promise<LinesState[]>;
    const modeOn = async (m: string) => (await v3d.getByTestId(`viewer3d-mode-${m}`).getAttribute("aria-pressed")) === "true";
    const st = await lines(1_000_000);
    check(st.length === 1 && st[0].lineCount === screen.lines && st[0].mapperLineCells === screen.lines, `🔴 3D 窓の線の物体は 1 つで、本数が画面の ${screen.lines} 本と一致`, st.map((s) => [s.lineCount, s.mapperLineCells]));
    check(st[0].pointCount === st[0].mapperPointCount && st[0].scalarVisibility && st[0].visible, "点ごとの色で描かれている", [st[0].pointCount, st[0].mapperPointCount]);
    check(await modeOn("ortho"), "表示が 3 断面（ORTHO）に切り替わっている（利用者は操作していない）");
    const pts = st[0].samples.flatMap((s) => s.points);
    const out = outside(pts);
    check(pts.length === 3 * screen.lines && out === 0, `🔴 線の点（各線の先頭・中央・末尾の ${pts.length} 点）が、すべて真値の束から 1 画素以内`, { outside: out });
    const mirrored = outside(pts.map((p) => [2 * center[0] - p[0], p[1], p[2]]));
    check(mirrored > 0.2 * pts.length, "負例: 点の x を体積の中心で鏡映すると、束から外れる点が 2 割を超える（左右の取り違えを見分けられる）", { mirrored, of: pts.length });
    // 色: 各線の中央の点の色が、その画素の真値の向きと合う（歩幅ごとの差分の向きなので、曲がる束でも 15° 以内）。
    const ang = st[0].samples.map((s) => colorAngle(s.points[1], s.colors[1])).filter((a): a is number => a !== null);
    const angSwap = st[0].samples.map((s) => colorAngle(s.points[1], s.colors[1], true)).filter((a): a is number => a !== null);
    const within = (a: number[]) => a.filter((x) => x <= 15).length / Math.max(1, a.length);
    check(ang.length > 0.9 * screen.lines && within(ang) >= 0.99, `🔴 色が真値の向き（左右＝赤・前後＝緑・頭足＝青）と 15° 以内で合う線が 99% 以上`, { n: ang.length, within: within(ang) });
    check(within(angSwap) < 0.5, "負例: 赤と青を入れ替えた期待値では、合う線が半分に満たない（色の対応を見分けられる）", { within: within(angSwap) });
    const cam = (await v3d.evaluate("window.__graphyDebug.getViewer3dState()")) as { direction: number[] };
    const want = n3([-0.62, 0.62, -0.48]);
    check(dot(n3(cam.direction), want) > 0.99, "初回は、プラグインが指定した斜めの視点になっている", cam.direction);
    await v3d.screenshot({ path: path.join(OUT_DIR, "1-host-ortho-oblique.png") });
    const objId = st[0].id;
    if (!(await v3d.getByTestId(`scene3d-row-${objId}`).isVisible().catch(() => false))) await v3d.getByTestId("viewer3d-panel-open").click().catch(() => undefined);
    await v3d.getByTestId(`scene3d-row-${objId}`).click();
    const from = await v3d.getByTestId("scene3d-lines-from").innerText();
    check(/DTI \/ Tractography/.test(from), "物体の詳細に、出したプラグインの名前が出る", from);
    check(/診断には使えません/.test(await v3d.getByTestId("scene3d-lines-disclaimer").innerText()), "プラグインの注記（診断には使えません）がそのまま出る");
    await v3d.screenshot({ path: path.join(OUT_DIR, "2-host-ortho-panel.png") });

    // 利用者が表示と視点を変える → ROI で絞って押し直す → 同じ窓のまま線だけ置き換わる。
    await v3d.getByTestId("viewer3d-mode-surface").click();
    await v3d.waitForTimeout(800);
    await v3d.evaluate((fp) => (window as unknown as { __graphyDebug: { applyViewer3dCamera(c: unknown): unknown } }).__graphyDebug.applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: fp }), center);
    await v3d.waitForTimeout(800);
    await v3d.screenshot({ path: path.join(OUT_DIR, "3-host-objects-front.png") });
    const marker = await v3d.evaluate(() => ((window as unknown as Record<string, unknown>).__dtiMarker = Math.random()));

    const lps = [0, 1, 2].map((r) => truth.ipp0[r] + ci * truth.spacing * truth.iop[r] + cj * truth.spacing * truth.iop[3 + r] + ck * truth.sliceStep[r]);
    const sliceIpp = [0, 1, 2].map((r) => truth.ipp0[r] + ck * truth.sliceStep[r]);
    await viewer.evaluate((req) => { (window as unknown as { __dtiRoiReq: unknown }).__dtiRoiReq = req; },
      { seriesUid: srcUid, nz, sliceIpp, req: { tool: "EllipticalROI", centerLps: lps, radiiMm: [RAD, RAD], label: "bundle B" } });
    await viewer.getByTestId("viewer2d-menu-plugins").click();
    // メニューの項目は、開いているプラグインの窓の下に隠れることがある（ほかの検査用プラグインが入っていて項目が増えたとき）。位置に依らずに押す。
    await viewer.getByTestId(`plugin-item-${HELPER_ID}`).evaluate((el) => (el as HTMLElement).click());
    await viewer.waitForFunction(() => !!(window as unknown as { __dtiRoiRes?: unknown }).__dtiRoiRes, undefined, { timeout: 30_000 });
    const made = await viewer.evaluate(() => (window as unknown as { __dtiRoiRes: { ok: boolean; reason?: string } }).__dtiRoiRes);
    let inc: number | null = null;
    if (!made.ok) {
      notReached("ROI で絞った線を 3D ビューアへ出す", `検査から ROI を作れなかった: ${JSON.stringify(made)}`);
    } else {
      await t("load-regions").scrollIntoViewIfNeeded();
      await t("load-regions").click();
      await viewer.waitForFunction(() => document.querySelectorAll('.graphy-plugin-window [data-testid="region-row"]').length > 0, undefined, { timeout: 20_000 });
      await t("region-role").first().selectOption("include");
      await viewer.waitForTimeout(500);
      inc = await matched();
      check(inc > 0 && inc < screen.lines && Math.abs(inc - ref.roi!.linesThrough) <= Math.max(2, 0.02 * ref.roi!.linesThrough), `（前提）ROI を通る線 ${inc} 本が参照実装 ${ref.roi!.linesThrough} 本と 2% 以内`, inc);
      await t("tract-show-host").scrollIntoViewIfNeeded();
      await t("tract-show-host").click();
      await v3d.waitForFunction(`window.__graphyDebug.getScene3dLines()[0]?.lineCount === ${inc}`, null, { timeout: 30_000 }).catch(() => undefined);
      const st2 = await lines(1_000_000);
      check(st2.length === 1 && st2[0].lineCount === inc && st2[0].id !== objId, `🔴 絞り込みで残っている ${inc} 本だけに置き換わる（物体は 1 つのまま）`, st2.map((s) => [s.id, s.lineCount]));
      check((await v3d.evaluate(() => (window as unknown as Record<string, unknown>).__dtiMarker)) === marker, "3D 窓は再読込されない");
      check(await modeOn("surface"), "置き換えでは、利用者が選んだ表示（物体だけ）を変えない");
      const cam2 = (await v3d.evaluate("window.__graphyDebug.getViewer3dState()")) as { direction: number[] };
      check(dot(n3(cam2.direction), [0, 1, 0]) > 0.99, "2 回目は視点を指定しない（利用者が変えた正面の視点のまま）", cam2.direction);
      // 残った線は、すべて束 B の線（中央の点が、束 B の画素から 1 画素以内。線は束の縁も通るので、縁の点は隣の画素に丸まる）。
      const nearB = new Set<number>();
      for (const v of ownB) {
        const i = v % nx, j = Math.floor(v / nx) % ny, k = Math.floor(v / (nx * ny));
        for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) nearB.add(lin([i + a, j + b, k + c]));
      }
      const isB = (s: LinesState["samples"][number]) => nearB.has(lin(toIndex(s.points[1])));
      const labB = st2[0].samples.filter(isB).length;
      check(labB === inc, "残った線は、すべて束 B の線（中央の点が束 B から 1 画素以内）", { labB, inc });
      const allB = st[0].samples.filter(isB).length;
      check(allB === ref.bundles["3"].lines || Math.abs(allB - ref.bundles["3"].lines) <= 2, `対照: 絞る前の ${screen.lines} 本では、同じ判定に合うのは束 B の ${ref.bundles["3"].lines} 本だけ（判定が束を見分けている）`, { allB });
      check(new RegExp(`表示しました（線 ${inc} 本）`).test((await t("tract-host-status").textContent()) ?? ""), "窓の文の本数も同じ", await t("tract-host-status").textContent());
      await v3d.screenshot({ path: path.join(OUT_DIR, "4-host-roi-selected.png") });
      await t("region-role").first().selectOption("off");
      await viewer.waitForTimeout(500);
    }
    await win.screenshot({ path: path.join(OUT_DIR, "5-plugin-window.png") });

    console.log("\n[M] AI ツールを MCP（実際の stdio 中継）から呼ぶ");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "MCP の受け口が待ち受けている");
    await driver.app.evaluate(({ dialog }) => {
      const st = { log: [] as { title: string; message: string; detail: string }[], mode: "accept" };
      (globalThis as unknown as { __dlg: unknown }).__dlg = st;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
        const o = (a.length > 1 ? a[1] : a[0]) as { title: string; message: string; detail: string; buttons: string[]; cancelId?: number };
        st.log.push({ title: o.title, message: o.message, detail: o.detail });
        return { response: st.mode === "accept" ? 0 : (o.cancelId ?? o.buttons.length - 1), checkboxChecked: false };
      };
    });
    type Dlg = { log: { title: string; message: string; detail: string }[]; mode: string };
    const dlg = (): Promise<Dlg> => driver.app.evaluate(() => (globalThis as unknown as { __dlg: Dlg }).__dlg);
    const setMcp = (patch: Record<string, unknown>) =>
      mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean; error?: string; state?: { prefs: { pluginTools: string[] } } }> } }).graphyDesktop.setMcp(p), patch);
    mcp = McpStdio.fromRepo(endpoint, "dti-host3d-check");
    await mcp.init();
    const names = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string; description?: string }[] }).tools ?? []);
    const texts: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await mcp!.call(name, args);
      texts.push(r.text);
      return r;
    };
    type Summary = { lines: number; seeds: number; removed_too_short: number; length_median_mm: number | null; length_max_mm: number | null; reused_tensor: boolean; reused_tracts: boolean; shown_lines?: number; selected_lines?: number; thinned?: boolean; conditions: Record<string, number> };
    const dataOf = (r: { json: unknown }) => (r.json as { data?: Summary; untrusted?: boolean; source?: string } | null);

    check((await names()).every((x) => !x.name.startsWith("plugin__")), "負例: 既定（公開なし）では、プラグインのツールが一覧に出ない");
    const direct = await call(`${TOOL}tractography_summary`, {});
    check(direct.isError && /unknown-tool/.test(direct.text), "負例: 公開していない間は、名前を直接呼んでも unknown-tool", direct.text);

    const exposed = await setMcp({ pluginTools: [PLUGIN_ID] });
    check(exposed.ok && JSON.stringify(exposed.state?.prefs.pluginTools) === JSON.stringify([PLUGIN_ID]), "利用者が公開を選ぶと、公開できる", exposed);
    const exposeDlg = (await dlg()).log.filter((x) => /ツールを公開します/.test(x.message)).at(-1);
    check(!!exposeDlg && /tractography_summary（読み取り）/.test(exposeDlg.detail) && /tractography_show_3d/.test(exposeDlg.detail), "公開の確認に、2 つのツールと効果が出る", exposeDlg?.detail);
    const listed = (await names()).filter((x) => x.name.startsWith("plugin__")).map((x) => x.name).sort();
    check(JSON.stringify(listed) === JSON.stringify([`${TOOL}tractography_show_3d`, `${TOOL}tractography_summary`]), "公開すると、2 つのツールが一覧に出る", listed);

    const t1 = Date.now();
    const r1 = await call(`${TOOL}tractography_summary`, {});
    const d1 = dataOf(r1);
    check(!r1.isError && d1?.untrusted === true && d1?.source === `plugin:${PLUGIN_ID}`, "tractography_summary が通る（結果は untrusted・出所つき）", r1.text.slice(0, 300));
    const s1 = d1?.data;
    console.log(`  summary（${Date.now() - t1} ms）: ${JSON.stringify(s1)}`);
    check(!!s1 && s1.lines === screen.lines && s1.seeds === screen.seeds && s1.removed_too_short === screen.short, `🔴 ツールの本数・種・除いた本数が画面と一致（${screen.lines}・${screen.seeds}・${screen.short}）`, s1);
    check(!!s1 && s1.length_median_mm === screen.median && s1.length_max_mm === screen.max, `🔴 ツールの長さ（中央・最大）が画面と一致（${screen.median}・${screen.max} mm）`, s1);
    check(!!s1 && s1.reused_tensor && s1.reused_tracts, "窓で計算・追跡した結果を使い回している（計算し直していない）", s1);

    const t2 = Date.now();
    const r2 = await call(`${TOOL}tractography_summary`, { min_length_mm: 90 });
    const s2 = dataOf(r2)?.data;
    note(`条件を変えた追跡（テンソルは使い回し）: ツールの戻りまで ${Date.now() - t2} ms`);
    check(!r2.isError && !!s2 && s2.reused_tensor && !s2.reused_tracts && s2.conditions.min_length_mm === 90, "条件を変えると追跡し直す（テンソルは使い回す）", s2);
    check(!!s2 && s2.seeds === screen.seeds && s2.lines + s2.removed_too_short === s2.seeds && s2.lines > 0 && s2.lines < screen.lines, "長さの下限を 90 mm にすると線が減る（線 + 除いた本数 = 種）", s2);

    const r3 = await call(`${TOOL}tractography_show_3d`, {});
    const s3 = dataOf(r3)?.data;
    check(!r3.isError && !!s3 && s3.shown_lines === s2?.lines && s3.thinned === false, "tractography_show_3d が通る（直前の結果を出す）", r3.text.slice(0, 300));
    await v3d.waitForFunction(`window.__graphyDebug.getScene3dLines()[0]?.lineCount === ${s3?.shown_lines ?? -1}`, null, { timeout: 30_000 }).catch(() => undefined);
    const st3 = await lines(5);
    check(st3.length === 1 && st3[0].lineCount === s3?.shown_lines, `🔴 3D 窓の線の本数が、ツールの戻り（${s3?.shown_lines} 本）と一致（出したことと効いたことを別々に確認）`, st3.map((s) => s.lineCount));
    await v3d.screenshot({ path: path.join(OUT_DIR, "6-host-from-mcp.png") });

    for (const [args, re] of [[{ fa_min: 5 }, /bad-arg:fa_min/], [{ fa_min: "0.2" }, /bad-arg:fa_min/], [{ seed: 1 }, /unknown-arg:seed/]] as [Record<string, unknown>, RegExp][]) {
      const r = await call(`${TOOL}tractography_summary`, args);
      check(r.isError && re.test(r.text), `負例: 引数 ${JSON.stringify(args)} は ${re.source}`, r.text);
    }

    console.log("\n[P] 患者に関わる値が外へ出ていないこと");
    check(phi.length >= 3, "（前提）検査データに、患者名・ID・UID の値がある", phi.map((v) => v.length));
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("tractography_summary"), "（前提）監査ログに、ツールの呼び出しが記録されている", audit.length);
    const hay = [...texts, audit, mcp.stderr].join("\n");
    const leaked = phi.filter((v) => hay.includes(v));
    check(leaked.length === 0, `🔴 ツールの結果・監査ログ・stderr に、患者名・ID・検査 UID・シリーズ UID が 0 件（${texts.length} 回の応答）`, leaked.map((v) => v.length));

    notReached("アプリ内の AI アシスタントからの呼び出し", "この検査は外部 MCP の経路だけ");
    notReached("別の MCP クライアントの実機", "検査用の stdio クライアントで確かめた");
    notReached("Windows・macOS の実機", "この環境は Linux のみ");
  } finally {
    mcp?.close();
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
