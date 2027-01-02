/*
 * 向き・行列数・画素間隔が体積と違う DICOM SEG を 3D 側で使う経路を、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/seg3dRegridCheck.ts [例の名前...]
 *   合成 CT 24 枚と SEG（segRegridSynth.py --volume）で、次を画素番号の真値と突き合わせる。
 *     - 3D ビューアの［サーバの SEG/RTSTRUCT］で作る ROI
 *     - 切り取りの欄で SEG を適用したときに値が変わるボクセル
 *     - 仮想内視鏡の［マスクから］で作る経路（管の中心線）
 *     - 最大断面の API（backend が画素格子へ当てる経路）の画素数
 *   出力  automator/.results/seg3d-regrid-check/（撮影画像）
 *
 * 前提: backend jar・python（numpy・pydicom）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { rows } from "./virtualEndoShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg3d-regrid-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segRegridSynth.py");

type Expect = "import" | "oblique" | "notInteger" | "shiftOtherSpace" | "otherSpace" | "outside";
interface Case { name: string; ct: string; seg: string; expect: Expect; notice: boolean; truth: number[][]; shift: [number, number] | null }

const REASON: Record<Exclude<Expect, "import">, RegExp> = {
  oblique: /斜め/,
  notInteger: /整数個/,
  shiftOtherSpace: /位置がずれていて、基準座標系/,
  otherSpace: /格子が(表示中の)?画像と違い、基準座標系/,
  outside: /はみ出/,
};
/** 経路の作成も見る例。 */
const PATH_CASES = ["identity", "rot90", "transpose", "half-size", "oblique", "other-space-rot90", "shift-whole", "shift-half"];

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

/** 画面内の関数（体積の添字 → `スライス:画素番号`。位置は体積の幾何から求め、アプリの対応づけは使わない）。 */
const IN_PAGE = `
globalThis.__s3 = {
  keys: (geom, indices) => {
    const [nx, ny] = geom.dims; const [sx, sy, sz] = geom.spacing; const d = geom.direction; const o = geom.origin;
    return indices.map((n) => {
      const i = n % nx, j = Math.floor(n / nx) % ny, k = Math.floor(n / (nx * ny));
      const w = [0, 1, 2].map((r) => o[r] + d[r * 3] * i * sx + d[r * 3 + 1] * j * sy + d[r * 3 + 2] * k * sz);
      return Math.round(w[2] / 2) + ":" + (Math.round(w[1] / sy) * nx + Math.round(w[0] / sx));
    });
  },
  rois: () => window.__graphyDebug.listRoisForTest3d().map((r) => ({ name: r.name, keys: __s3.keys(r.geom, window.__graphyDebug.roiMaskForTest3d(r.id)) })),
  snap: () => { __s3.orig = window.__graphyDebug.getViewer3dVolume().data.slice(); },
  changed: () => {
    const v = window.__graphyDebug.getViewer3dVolume(); const out = [];
    for (let i = 0; i < v.data.length; i++) if (v.data[i] !== __s3.orig[i]) out.push(i);
    return __s3.keys({ dims: v.dims, spacing: v.spacing, origin: v.origin, direction: [v.direction[0], v.direction[3], v.direction[6], v.direction[1], v.direction[4], v.direction[7], v.direction[2], v.direction[5], v.direction[8]] }, out);
  },
};
`;

function diff(got: string[], truth: number[][]): { missing: number; extra: number } {
  const want = new Set(truth.flatMap((plane, z) => plane.map((i) => `${z}:${i}`)));
  const have = new Set(got);
  return { missing: [...want].filter((k) => !have.has(k)).length, extra: [...have].filter((k) => !want.has(k)).length };
}

async function openFrom(driver: DesktopDriver, open: () => Promise<void>, hash: string): Promise<Page> {
  const v = await driver.waitForNewPage(open, (u: string) => u.includes(hash));
  v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
  return v;
}

async function check3d(driver: DesktopDriver, c: Case): Promise<void> {
  const main = driver.page;
  const v = await openFrom(driver, () => main.locator('button[title="3D Viewer"]').click(), "viewer3d");
  try {
    await v.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
    await v.locator('[data-testid="viewer3d-mode-mip"]').click();
    await v.waitForTimeout(3000);
    await v.evaluate(IN_PAGE);

    // 切り取りの適用（ROI を足す前に、値の変化を見る）
    await v.evaluate("__s3.snap()");
    await v.getByTestId("viewer3d-vcut-seg-row-0").waitFor({ timeout: 30_000 });
    await v.getByTestId("viewer3d-vcut-seg-apply-0").click();
    await v.getByTestId("viewer3d-vcut-seg-msg").waitFor({ timeout: 120_000 });
    await v.waitForTimeout(1500);
    const msg = (await v.getByTestId("viewer3d-vcut-seg-msg").innerText()).replace(/\s+/g, " ");
    await v.getByTestId("viewer3d-vcut-seg-msg").scrollIntoViewIfNeeded();
    await v.screenshot({ path: path.join(OUT, `${c.name}-cut.png`) });
    const changed = (await v.evaluate("__s3.changed()")) as string[];
    if (c.expect === "import") {
      const d = diff(changed, c.truth);
      check(d.missing === 0 && d.extra === 0, `★ ${c.name}: 切り取りのボクセルが正解と一致`, d);
      check(/そろえ直し/.test(msg) === c.notice, `${c.name}: 切り取りのそろえ直しの表示が ${c.notice ? "出る" : "出ない"}`, msg);
      await v.keyboard.press("Control+z");
      await v.waitForTimeout(800);
    } else {
      check(changed.length === 0 && REASON[c.expect].test(msg), `★ ${c.name}: 切り取りは理由を出して適用しない`, { changed: changed.length, msg });
    }

    // サーバの SEG を 3D ROI にする
    await v.getByRole("button", { name: /サーバの SEG\/RTSTRUCT/ }).click();
    await v.getByTestId("scene3d-status").waitFor({ timeout: 120_000 });
    await v.waitForTimeout(1500);
    const status = (await v.getByTestId("scene3d-status").innerText()).replace(/\s+/g, " ");
    await v.getByTestId("scene3d-status").scrollIntoViewIfNeeded();
    await v.screenshot({ path: path.join(OUT, `${c.name}-roi.png`) });
    const rois = (await v.evaluate("__s3.rois()")) as { name: string; keys: string[] }[];
    if (c.expect === "import") {
      const d = rois.length === 1 ? diff(rois[0].keys, c.truth) : { missing: -1, extra: -1 };
      check(d.missing === 0 && d.extra === 0, `★ ${c.name}: 3D ROI のボクセルが正解と一致`, { ...d, rois: rois.length });
      check(/そろえ直し/.test(status) === c.notice, `${c.name}: 取り込みのそろえ直しの表示が ${c.notice ? "出る" : "出ない"}`, status);
    } else {
      check(rois.length === 0 && REASON[c.expect].test(status), `★ ${c.name}: 3D ROI は作らず理由を出す`, { rois: rois.length, status });
    }
  } finally {
    await v.close().catch(() => undefined);
  }
}

async function checkPath(driver: DesktopDriver, c: Case): Promise<void> {
  const main = driver.page;
  const v = await openFrom(driver, async () => {
    await main.getByTestId("mainscreen-menu-image").click();
    await main.getByTestId("menu-item-virtualendo").click();
  }, "#virtualendo");
  try {
    await v.locator('[data-testid="ve-screen"][data-phase="ready"]').waitFor({ timeout: 300_000 });
    await v.waitForTimeout(2500);
    await v.getByTestId("ve-paths-mask").click();
    await v.locator('[data-testid="ve-mask-dialog"][data-state="ready"]').waitFor({ timeout: 30_000 });
    await v.getByTestId("ve-mask-row-0").click();
    await v.getByTestId("ve-mask-message").waitFor({ timeout: 60_000 });
    const kind = await v.getByTestId("ve-mask-message").getAttribute("data-kind");
    const text = (await v.getByTestId("ve-mask-message").innerText()).replace(/\s+/g, " ");
    await v.screenshot({ path: path.join(OUT, `${c.name}-path-dialog.png`) });
    if (c.expect === "import") {
      check(kind === "added", `★ ${c.name}: マスクから経路ができる`, text);
      await v.getByTestId("ve-mask-close").click();
      await v.waitForTimeout(1500);
      // 管の中心は (x, y) = (25 + z/2, 35)（z は患者座標の mm。スライス番号の 2 倍）
      const points = await rows(v);
      const off = points.map((q) => Math.hypot(q[0] - (25 + q[2] / 2), q[1] - 35));
      await v.screenshot({ path: path.join(OUT, `${c.name}-path.png`) });
      const span = points.length ? Math.abs(points[points.length - 1][2] - points[0][2]) : 0;
      check(points.length >= 2 && span > 35 && Math.max(...off) < 2.5, `★ ${c.name}: 経路の点が管の中心線に乗る`, { n: points.length, spanZ: span, maxOffMm: Math.round(Math.max(...off) * 100) / 100 });
    } else {
      check(kind === "mismatch" && REASON[c.expect].test(text), `★ ${c.name}: 経路は作らず理由を出す`, { kind, text });
    }
  } finally {
    await v.close().catch(() => undefined);
  }
}

async function checkBackend(driver: DesktopDriver, c: Case): Promise<void> {
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const get = async <T>(url: string) => (await (await fetch(base + url)).json()) as T;
  const study = (await get<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
  const series = await get<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${study}/series`);
  const uid = (m: string) => series.find((s) => s.modality === m)!.seriesInstanceUid;
  const r = await fetch(`${base}/api/radiomics/features/max-section`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ studyInstanceUid: study, sourceSeriesUid: uid("CT"), maskSeriesUid: uid("SEG"), maskChannel: 0, channel: 0, timePoint: 0, label: 1 }),
  });
  const body = await r.text();
  const j = r.ok ? (JSON.parse(body) as { best: { pixels: number }; ties: unknown[]; maskShifts: { right: number; down: number }[] }) : null;
  if (c.expect === "import") {
    const max = Math.max(...c.truth.map((t) => t.length));
    check(j?.best.pixels === max, `★ ${c.name}: 最大断面の画素数が正解と一致`, { got: j?.best.pixels, max, status: r.status, body: r.ok ? undefined : body.slice(0, 200) });
    const got = (j?.maskShifts ?? []).map((s) => [s.right, s.down]);
    check(JSON.stringify(got) === JSON.stringify(c.shift ? [c.shift] : []), `★ ${c.name}: backend のそろえ直しの記録が ${c.shift ? "残る" : "残らない"}`, j?.maskShifts);
  } else {
    check(r.status === 400 && REASON[c.expect].test(body), `★ ${c.name}: backend は理由を返して計算しない`, { status: r.status, body: body.slice(0, 200) });
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data"), "--volume"], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const only = process.argv.slice(2);
  // 参照の記録が無い例は、3D の取り込みと切り取りが対象にしない（参照で表示中のシリーズを判定する）
  const cases = (JSON.parse(r.stdout) as Case[]).filter((c) => c.name !== "rot180-position-only" && (!only.length || only.includes(c.name)));

  const driver = new DesktopDriver();
  await driver.start();
  try {
    const main = driver.page;
    for (const c of cases) {
      console.log(`\n[${c.name}]（期待: ${c.expect}）`);
      try {
        await resetDb(driver.ports.http);
        await main.evaluate("localStorage.clear(); localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
        await main.reload({ waitUntil: "domcontentloaded" });
        const ct = await importPaths(driver.ports.http, files(c.ct));
        const seg = await importPaths(driver.ports.http, files(c.seg));
        if (ct.imported !== 24 || seg.imported !== 1) throw new Error(`取り込めない: ${JSON.stringify({ ct, seg })}`);
        await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
        await selectFirstStudy(main, createStepRecorder());
        // CT の行を選ぶ（SEG のシリーズを 3D で開かないように）
        await main.locator('[data-testid^="series-row-"]').filter({ hasText: "regrid CT" }).first().click();
        await checkBackend(driver, c);
        await check3d(driver, c);
        if (PATH_CASES.includes(c.name)) await checkPath(driver, c);
      } catch (e) {
        check(false, `${c.name}: 例外`, String(e).slice(0, 300));
      }
    }
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
