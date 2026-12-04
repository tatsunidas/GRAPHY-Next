/*
 * 3D ポイント段 2（位置合わせをまたいで点を示す）の実機検証スパイク。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18741 GRAPHY_AUTOMATOR_SCP_PORT=18742 GRAPHY_AUTOMATOR_VITE_PORT=18743 \
 *     timeout 1200 npx tsx src/spike/crossPointRegistrationCheck.ts
 *
 * データは `crossPointGen.py`（毎回 UID 新規）。CP-AX（固定側）と CP-REG（動く側・別の座標系）は、
 * 固定側の座標 p を R(z 軸まわり 10°)·p+(6,-4,9) で写した先に動く側を置いてあり、変換の正解は厳密
 * （画素は同じで、動く側の IOP/IPP を変えて作った。生成側で独立に検算済み）。
 * 画面から測る側はアプリの座標計算を使わない（球の画面位置はスクリーンショットの白い塊の重心）。
 *
 * 場面（それぞれ位置合わせの記録を保存してからビューアを開き直す）:
 *   0. 記録なし・SRO なし        → 動く側は動かず、理由「位置合わせの記録もない」
 *   1. 記録あり（指紋一致）      → 固定側で指す→動く側が正しい添字（6）へ移り、印が球に重なる（破線）／動く側で指す→固定側（逆変換）
 *                                   範囲外・Sync OFF の負例。同じ座標系の冠状は従来どおり（実線）
 *   2. 指紋が違う記録            → 動かず、理由「記録が古い」（stale）
 *   3. SRO だけ                  → SRO で同じ位置に出る（注記が SRO）
 *   4. 変位場を含む記録          → 順方向は出る。逆向き（動く側で指す）は出ず、理由「逆向きに写せない」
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
import {
  addTile, blobCentroid, dist, getPoint, getZ, markerOf, openViewerWith, setSync, setZ, tileByDesc,
} from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cross-point-registration-check");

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
  studyUid: string;
  series: Record<string, string>;
  grid: { cols: number; rows: number; nz: number; psCol: number; psRow: number; dz: number; x0: number; y0: number };
  spheres: { name: string; c: [number, number, number]; r: number; hu: number }[];
  reg: { fixedFor: string; movingFor: string; rotDeg: number; t: number[]; matrix: number[]; firstSlice: number; count: number };
}

// ── 指紋（frontend/src/viewer/registrationRecord.ts の写し。ここが食い違えば「記録あり」の正例が落ちる＝検出できる）──
const q = (v: number | null | undefined, digits = 4): string => (v == null || !Number.isFinite(v) ? "-" : v.toFixed(digits));
function hash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
interface LayoutDto {
  nZ: number; imageWidth: number; imageHeight: number; pixelSpacingCol: number; pixelSpacingRow: number;
  imageOrientationPatient: number[] | null; zSpatial: { imagePositionPatient: number[] }[] | null;
}
function fingerprint(seriesUid: string, d: LayoutDto): string {
  const z = d.zSpatial ?? [];
  const parts = [
    seriesUid,
    `n=${d.nZ}`,
    `wh=${d.imageWidth}x${d.imageHeight}`,
    `ps=${q(d.pixelSpacingCol)},${q(d.pixelSpacingRow)}`,
    `iop=${(d.imageOrientationPatient ?? []).map((v) => q(v, 6)).join(",")}`,
    `ipp0=${(z.length > 0 ? z[0].imagePositionPatient : []).map((v) => q(v, 3)).join(",")}`,
    `ippN=${(z.length > 0 ? z[z.length - 1].imagePositionPatient : []).map((v) => q(v, 3)).join(",")}`,
  ];
  return hash(parts.join("|"));
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "crossPointGen.py"), genDir, manifestPath], { stdio: "inherit" });
  fs.rmSync(path.join(OUT_DIR, "manifest.cor-s1.npy"), { force: true });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  const S1 = M.spheres[0];
  const S2 = M.spheres[1];
  const G = M.grid;
  const Rm = M.reg.matrix;
  /** 固定側の座標を、動く側の座標へ（正解。変換の行列を素直に掛ける）。 */
  const toMoving = (p: number[]): number[] => [
    Rm[0] * p[0] + Rm[1] * p[1] + Rm[2] * p[2] + Rm[3],
    Rm[4] * p[0] + Rm[5] * p[1] + Rm[6] * p[2] + Rm[7],
    Rm[8] * p[0] + Rm[9] * p[1] + Rm[10] * p[2] + Rm[11],
  ];
  const sliceOfS1InReg = Math.round(S1.c[2] / G.dz) - M.reg.firstSlice; // 8 − 2 = 6（IPP の z 並進 9mm＝3 枚は IPP に含まれ、添字は変わらない）
  const sliceOfS2InReg = Math.round(S2.c[2] / G.dz) - M.reg.firstSlice;

  const d = new DesktopDriver();
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  const getJson = async (url: string): Promise<unknown> => {
    const r = await fetch(base + url);
    if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
    return r.json();
  };
  const layoutOf = (series: string) => getJson(`/api/studies/${encodeURIComponent(M.studyUid)}/series/${encodeURIComponent(M.series[series])}/layout`) as Promise<LayoutDto>;

  const ZERO = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };
  const registration = (dvf: unknown) => ({
    matrix: Rm, center: [0, 0, 0], translationMm: M.reg.t, eulerDeg: [0, 0, M.reg.rotDeg], metric: "mi", metricValue: 0,
    elapsedMs: 0, sameFrameOfReference: false, initialization: "centers", dvf,
  });
  async function saveRecords(records: unknown[]): Promise<void> {
    const cur = (await getJson(`/api/registrations?patientKey=${encodeURIComponent(M.patientId)}`)) as { version: number | null };
    const r = await fetch(`${base}/api/registrations?patientKey=${encodeURIComponent(M.patientId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ json: JSON.stringify({ version: 1, records }), recordCount: records.length, version: cur.version }),
    });
    if (!r.ok) throw new Error(`記録の保存に失敗: HTTP ${r.status}`);
  }
  async function recordFor(opts: { staleMoving?: boolean; dvf?: boolean }): Promise<unknown> {
    const fa = fingerprint(M.series["CP-AX"], await layoutOf("CP-AX"));
    const fm = opts.staleMoving ? "deadbeefdeadbeef" : fingerprint(M.series["CP-REG"], await layoutOf("CP-REG"));
    // 変位場は 2×2×2 の制御格子で、変位はすべて 0（順方向は剛体と同じ。逆は無い）。
    const dvf = opts.dvf
      ? {
          displacementsBase64: Buffer.from(new Float32Array(24).buffer).toString("base64"),
          dims: [2, 2, 2], origin: [-1000, -1000, -1000], spacing: [2000, 2000, 2000],
          jacobian: { min: 1, max: 1, negativeFraction: 0 }, maxDisplacementMm: 0,
        }
      : null;
    return {
      version: 1,
      savedAt: new Date().toISOString(),
      fixed: { studyInstanceUid: M.studyUid, seriesInstanceUid: M.series["CP-AX"], c: 0, t: 0, fingerprint: fa },
      moving: { studyInstanceUid: M.studyUid, seriesInstanceUid: M.series["CP-REG"], c: 0, t: 0, fingerprint: fm },
      registration: registration(dvf),
      adjust: ZERO,
    };
  }

  const viaOf = async (root: ReturnType<Page["locator"]>) =>
    (await root.locator('[data-testid="cross-point-marker"]').first().getAttribute("data-via").catch(() => null)) ?? "";

  /** 固定側（CP-AX）と動く側（CP-REG）と、同じ座標系の CP-COR を並べて開く。 */
  let opened = 0;
  async function openPair(): Promise<{ v: Page; ax: Awaited<ReturnType<typeof tileByDesc>>; reg: Awaited<ReturnType<typeof tileByDesc>>; cor: Awaited<ReturnType<typeof tileByDesc>> }> {
    if (opened++ > 0) {
      // 一覧のシリーズ行は選択済みのままで、もう一度押すと選択が外れる。画面を読み直して選択を初期化する。
      await d.page.reload();
      await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await selectFirstStudy(d.page, createStepRecorder());
    }
    const v = await openViewerWith(d, "CP-AX");
    await addTile(v, "CP-REG");
    await addTile(v, "CP-COR");
    const ax = await tileByDesc(v, "CP-AX");
    const reg = await tileByDesc(v, "CP-REG");
    const cor = await tileByDesc(v, "CP-COR");
    for (const t of [ax, reg, cor]) await setSync(t.wrap, true);
    await v.waitForTimeout(2500); // 位置合わせの表（記録・SRO）の読み込み待ち
    return { v, ax, reg, cor };
  }
  const pickBlob = async (v: Page, t: { root: ReturnType<Page["locator"]> }): Promise<{ x: number; y: number } | null> => {
    const b = await blobCentroid(v, t.root);
    if (!b || b.n < 60) return null;
    await v.mouse.click(b.x, b.y);
    await v.waitForTimeout(1200);
    return b;
  };

  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());

    // ───────── 0. 記録なし ─────────
    console.log("\n[0] 記録なし・SRO なし: 動かず、理由が出る");
    {
      const { v, ax, reg } = await openPair();
      await setZ(v, ax.root, Math.round(S1.c[2] / G.dz));
      await v.waitForTimeout(800);
      const z0 = await getZ(reg.root);
      await v.getByTestId("tool-cross-point").click();
      await pickBlob(v, ax);
      const mk = await markerOf(reg.root);
      check((await getZ(reg.root)) === z0, "動く側（別の座標系）はスライスが動かない", { z0 });
      check(!!mk && mk.status === "foreign" && /位置合わせの記録もない/.test(mk.text), "理由「位置合わせの記録もない」が出る", mk);
      await v.close();
    }

    // ───────── 1. 記録あり ─────────
    console.log("\n[1] 記録あり（指紋一致）");
    await saveRecords([await recordFor({})]);
    {
      const { v, ax, reg, cor } = await openPair();
      await v.getByTestId("tool-cross-point").click();
      for (const sph of [S1, S2]) {
        const sliceReg = sph === S1 ? sliceOfS1InReg : sliceOfS2InReg;
        await setZ(v, ax.root, Math.round(sph.c[2] / G.dz));
        await v.waitForTimeout(600);
        const bAx = await pickBlob(v, ax);
        check(!!bAx, `${sph.name}: 固定側（軸位）に球が写っている`);
        if (!bAx) continue;
        const pt = await getPoint(v);
        check(!!pt && dist(pt.p, sph.c) <= 1.5, `${sph.name}: 点は指したタイルの座標系のまま（球の中心に ±1.5mm）`, pt);
        const zReg = await getZ(reg.root);
        check(zReg === sliceReg, `${sph.name}: 動く側のスライスが正しい添字（期待 ${sliceReg}）へ移った`, { zReg, sliceReg });
        const mk = await markerOf(reg.root);
        const bReg = await blobCentroid(v, reg.root);
        const err = mk && mk.x != null && bReg ? Math.hypot(mk.x - bReg.x, mk.y! - bReg.y) : NaN;
        check(!!mk && mk.status === "on" && (await viaOf(reg.root)) === "record" && err <= 5, `${sph.name}: 動く側の印が球に重なる（破線・誤差 ${err.toFixed(2)}px）`, { mk, bReg });
        check(/位置合わせに基づく/.test(mk?.text ?? ""), `${sph.name}: 「位置合わせに基づく」の注記が出る`, mk?.text);
        const mc = await markerOf(cor.root);
        check(!!mc && mc.status === "on" && (await viaOf(cor.root)) === "", `${sph.name}: 同じ座標系の冠状は従来どおり（実線・注記なし）`, mc);
        if (sph === S1) await v.screenshot({ path: path.join(OUT_DIR, "1-fixed-to-moving.png") });

        // 動く側で指す → 固定側（逆変換）
        const bR = await pickBlob(v, reg);
        check(!!bR, `${sph.name}: 動く側に球が写っている`);
        if (!bR) continue;
        const pm = await getPoint(v);
        check(!!pm && dist(pm.p, toMoving(sph.c)) <= 1.5, `${sph.name}: 動く側で指した点は T(球の中心) に ±1.5mm`, { pm, expect: toMoving(sph.c) });
        const zAx = await getZ(ax.root);
        check(zAx === Math.round(sph.c[2] / G.dz), `${sph.name}: 固定側（逆変換）が正しい添字へ移る`, { zAx });
        const mkA = await markerOf(ax.root);
        const bA = await blobCentroid(v, ax.root);
        const errA = mkA && mkA.x != null && bA ? Math.hypot(mkA.x - bA.x, mkA.y! - bA.y) : NaN;
        check(!!mkA && mkA.status === "on" && (await viaOf(ax.root)) === "record" && errA <= 5, `${sph.name}: 固定側の印が球に重なる（逆向き・誤差 ${errA.toFixed(2)}px）`, { mkA, bA });
        if (sph === S1) await v.screenshot({ path: path.join(OUT_DIR, "2-moving-to-fixed.png") });
      }

      // 負例: 動く側の範囲外（固定側の先頭スライス z=0 → 動く側では z'=9 で、動く側の最小 15 より外）
      await setZ(v, ax.root, 0);
      await v.waitForTimeout(500);
      const zRegBefore = await getZ(reg.root);
      const box = await ax.root.locator("canvas").first().boundingBox();
      await v.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await v.waitForTimeout(1000);
      const mOut = await markerOf(reg.root);
      check((await getZ(reg.root)) === zRegBefore && !!mOut && mOut.status === "out", "範囲外: 動く側は動かず、印は「範囲外」", { mOut });
      check(/位置合わせに基づく/.test(mOut?.text ?? ""), "範囲外にも「位置合わせに基づく」の注記が付く", mOut?.text);

      // 負例: Sync OFF
      await setZ(v, ax.root, Math.round(S1.c[2] / G.dz));
      await setSync(reg.wrap, false);
      await v.waitForTimeout(500);
      await setZ(v, reg.root, 0);
      const zOffBefore = await getZ(reg.root);
      await pickBlob(v, ax);
      const mOff = await markerOf(reg.root);
      check((await getZ(reg.root)) === zOffBefore, "Sync OFF の動く側は、位置合わせを通しても動かない");
      check(!!mOff && mOff.status === "off" && /mm/.test(mOff.text), "Sync OFF: 面外の距離（mm）が出る", mOff);
      await v.close();
    }

    // ───────── 2. 指紋が違う記録 ─────────
    console.log("\n[2] 指紋が違う記録（stale）");
    await saveRecords([await recordFor({ staleMoving: true })]);
    {
      const { v, ax, reg } = await openPair();
      await v.getByTestId("tool-cross-point").click();
      await setZ(v, ax.root, Math.round(S1.c[2] / G.dz));
      await v.waitForTimeout(600);
      const z0 = await getZ(reg.root);
      await pickBlob(v, ax);
      const mk = await markerOf(reg.root);
      check((await getZ(reg.root)) === z0, "古い記録では、動く側は動かない");
      check(!!mk && mk.status === "foreign" && /記録が古い/.test(mk.text), "理由「記録が古い」が出る", mk);
      await v.screenshot({ path: path.join(OUT_DIR, "3-stale.png") });
      await v.close();
    }

    // ───────── 3. SRO だけ ─────────
    console.log("\n[3] 記録なし・SRO だけ");
    await saveRecords([]);
    {
      const r = await fetch(`${base}/api/sro`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studyInstanceUid: M.studyUid, fixedSeriesInstanceUid: M.series["CP-AX"],
          fixedFrameOfReferenceUid: M.reg.fixedFor, movingFrameOfReferenceUid: M.reg.movingFor,
          fixedToMoving: Rm, dvf: null, contentLabel: "CPREG", contentDescription: "cross point check",
        }),
      });
      check(r.ok, "SRO を作れた（POST /api/sro）", r.status);
      const { v, ax, reg } = await openPair();
      await v.getByTestId("tool-cross-point").click();
      await setZ(v, ax.root, Math.round(S1.c[2] / G.dz));
      await v.waitForTimeout(600);
      await pickBlob(v, ax);
      const zReg = await getZ(reg.root);
      const mk = await markerOf(reg.root);
      const bReg = await blobCentroid(v, reg.root);
      const err = mk && mk.x != null && bReg ? Math.hypot(mk.x - bReg.x, mk.y! - bReg.y) : NaN;
      check(zReg === sliceOfS1InReg, `SRO: 動く側が正しい添字（期待 ${sliceOfS1InReg}）へ移る`, { zReg });
      check(!!mk && mk.status === "on" && (await viaOf(reg.root)) === "sro" && err <= 5, `SRO: 印が球に重なる（誤差 ${err.toFixed(2)}px・via=sro）`, { mk, bReg });
      check(/SRO/.test(mk?.text ?? ""), "SRO: 注記に「SRO」が出る", mk?.text);
      await v.screenshot({ path: path.join(OUT_DIR, "4-sro.png") });
      await v.close();
    }

    // ───────── 4. 変位場を含む記録 ─────────
    console.log("\n[4] 変位場を含む記録（逆向きは写せない）");
    await saveRecords([await recordFor({ dvf: true })]);
    {
      const { v, ax, reg } = await openPair();
      await v.getByTestId("tool-cross-point").click();
      await setZ(v, ax.root, Math.round(S1.c[2] / G.dz));
      await v.waitForTimeout(600);
      await pickBlob(v, ax);
      const mk = await markerOf(reg.root);
      check((await getZ(reg.root)) === sliceOfS1InReg && !!mk && mk.status === "on", "順方向（固定側で指す）は写せる", { mk });
      await pickBlob(v, reg);
      const zAxBefore = await getZ(ax.root);
      const mkA = await markerOf(ax.root);
      check(!!mkA && mkA.status === "foreign" && /逆向きに写せない/.test(mkA.text), "逆向き（動く側で指す）は出ず、理由「逆向きに写せない」", mkA);
      check(zAxBefore === Math.round(S1.c[2] / G.dz), "逆向きでは固定側は動かない（元の位置のまま）", { zAxBefore });
      await v.screenshot({ path: path.join(OUT_DIR, "5-deformable.png") });
      await v.close();
    }
  } finally {
    await d.stop();
  }

  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`スクリーンショット: ${OUT_DIR}`);
  process.exit(failures.length ? 1 : 0);
}

void main();
