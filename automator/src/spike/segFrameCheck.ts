/*
 * 複数フレームの画像のマスクが、描いたフレームに戻ることを実アプリで確かめる（塗る→保存→開き直し、SEG の書き出し→取り込み）。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segFrameCheck.ts
 *   塗りはフレームごとに形が違う。表示中の並びの何番目に何画素あるかと、書き出した SEG の画素で確かめる。
 *   内部の画素数が正しくても表示がずれる不具合があるので、超音波（向きの情報なし）は画面の画素でも確かめる。
 *   出力  automator/.results/seg-frame-check/（撮影画像）
 *
 * 前提: backend jar・python（numpy・pydicom）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-frame-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segFrameSynth.py");

interface Source { dir: string; study: string; series: string; sop: string; frames: number }
interface Synth {
  enh: Source; us: Source; side: number;
  seg: Record<"numbered" | "positionOnly" | "unnumbered" | "us" | "usUnnumbered", string>;
  rects: Record<string, { x: number; y: number; w: number; h: number }>;
}
interface SavedFrame { referencedSopInstanceUid: string; imagePositionPatient: number[] | null; referencedFrameNumbers?: number[]; mask: string }
interface SavedInput { rows: number; columns: number; segments: { number: number; frames: SavedFrame[] }[] }
interface SavedRow { maskUid: string; seriesUid: string; meta: string; frameCount: number; version: number }

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

/** 並びの番号 → 画素数。 */
async function sliceCounts(v: Page): Promise<Record<number, number>> {
  const c = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { index: number; counts: Record<string, number> }[] } | null;
  return Object.fromEntries((c?.slices ?? []).map((s) => [s.index, Object.values(s.counts).reduce((a, b) => a + b, 0)]));
}

async function waitCounts(v: Page, want: Record<number, number>): Promise<Record<number, number>> {
  let got: Record<number, number> = {};
  for (let i = 0; i < 40; i++) {
    got = await sliceCounts(v);
    if (JSON.stringify(got) === JSON.stringify(want)) break;
    await v.waitForTimeout(500);
  }
  return got;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data")], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const synth = JSON.parse(r.stdout) as Synth;
  const area = (f: number) => synth.rects[f].w * synth.rects[f].h;
  const nf = synth.enh.frames;
  // Enhanced CT はフレーム 1 が並びの最後。超音波はフレーム順。
  const enhWant = Object.fromEntries(Array.from({ length: nf }, (_, k) => [k, area(nf - k)]));
  const usWant = Object.fromEntries(Array.from({ length: synth.us.frames }, (_, k) => [k, area(k + 1)]));

  const plane = (f: number): Buffer => {
    const a = Buffer.alloc(synth.side * synth.side);
    const q = synth.rects[f];
    for (let y = q.y; y < q.y + q.h; y++) a.fill(1, y * synth.side + q.x, y * synth.side + q.x + q.w);
    return a;
  };

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  await driver.start();
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const json = async <T>(url: string): Promise<T> => {
    const res = await fetch(base + url);
    if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT, `${name}.png`) });
  const dialogs: string[] = [];

  async function load(src: Source): Promise<void> {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, files(src.dir));
    if (imp.imported !== 1) throw new Error(`取り込めない: ${JSON.stringify(imp)}`);
    const main = driver.page;
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await openFirstSeriesInViewer(main, createStepRecorder());
  }
  async function openViewer(): Promise<Page> {
    const main = driver.page;
    const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    v.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.accept();
    });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4_000);
    return v;
  }
  async function openRoiManager(v: Page): Promise<void> {
    if (await v.getByRole("button", { name: "SEG ⬆" }).isVisible()) return; // 開いた状態は次の窓にも引き継がれる
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByRole("button", { name: "SEG ⬆" }).waitFor({ timeout: 15_000 });
  }
  async function importSeg(v: Page, file: string): Promise<void> {
    const imp = await importPaths(driver.ports.http, [file]);
    if (imp.imported !== 1) throw new Error(`SEG を取り込めない: ${JSON.stringify(imp)}`);
    await openRoiManager(v);
    await v.getByRole("button", { name: "SEG ⬆" }).click();
    await v.waitForTimeout(5_000);
    lastResult = await closeResult(v);
  }
  /** 取り込めなかったときの結果の一覧を読んで閉じる（無ければ ""）。 */
  async function closeResult(v: Page): Promise<string> {
    const d = v.getByTestId("seg-result-dialog");
    if (!(await d.count())) return "";
    const text = await d.innerText();
    await v.getByTestId("seg-result-close").click();
    return text;
  }
  let lastResult = "";
  /**
   * 画面に塗りの色が出ている画素を、画像の画素の面積に換算して数える。
   * inRect はフレーム番号（1 始まり）の形の中にある分、total は画面全体。
   */
  async function screenPaint(v: Page): Promise<{ total: number; inRect: Record<number, number> }> {
    const rects = JSON.stringify(synth.rects);
    return (await v.evaluate(`(() => {
      const g = window.__graphyDebug.getViewportGeometry()[0];
      const c = document.querySelector('[data-testid="viewer2d-canvas-host"] canvas');
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const dpr = c.width / c.clientWidth;
      const s = (c.clientHeight / (2 * g.camera.parallelScale)) * dpr;
      const [fx, fy] = g.camera.focalPoint;
      const rects = ${rects};
      const inRect = Object.fromEntries(Object.keys(rects).map((k) => [k, 0]));
      let total = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i] - d[i + 1] <= 30) continue;
        total++;
        const px = fx + (x + 0.5 - c.width / 2) / s, py = fy + (y + 0.5 - c.height / 2) / s;
        for (const [k, q] of Object.entries(rects)) {
          if (px >= q.x - 1.5 && px <= q.x + q.w + 0.5 && py >= q.y - 1.5 && py <= q.y + q.h + 0.5) inRect[k]++;
        }
      }
      return { total: Math.round(total / (s * s)), inRect: Object.fromEntries(Object.entries(inRect).map(([k, n]) => [k, Math.round(n / (s * s))])) };
    })()`)) as { total: number; inRect: Record<number, number> };
  }
  const near = (got: number, want: number) => want === 0 ? got <= 10 : Math.abs(got - want) <= want * 0.2;
  /** 並びの番号 k を表示し、画面にフレーム f の形だけが塗られていることを確かめる。 */
  async function checkScreenFrame(v: Page, k: number, f: number, name: string, label: string): Promise<void> {
    await shotSlice(v, k, name);
    const p = await screenPaint(v);
    const ok = near(p.total, area(f)) && Object.entries(p.inRect).every(([n, a]) => near(a, Number(n) === f ? area(f) : 0));
    check(ok, `★ 画面: ${label}（フレーム ${f} の形だけが出る）`, { ...p, want: area(f) });
  }
  /** 表示中の 1 枚を、並びの番号を指定して撮る。 */
  async function shotSlice(v: Page, k: number, name: string): Promise<void> {
    const slider = v.locator('[data-testid="dim-slider-z"], [data-testid="dim-slider-t"]').first();
    if (await slider.count()) await slider.fill(String(k));
    else await v.getByTestId("cine-seek").fill(String(k)); // 動画の送り
    await v.waitForTimeout(800);
    await v.locator('[data-testid="viewer2d-canvas-host"]').first().screenshot({ path: path.join(OUT, `${name}.png`) });
  }

  // 患者の鍵は PatientID
  let patientKey = "FRAMECT";
  async function savedMasks(): Promise<{ row: SavedRow; input: SavedInput }[]> {
    const rows = await json<SavedRow[]>(`/api/roi-masks?patientKey=${encodeURIComponent(patientKey)}`);
    return Promise.all(rows.map(async (row) => {
      const res = await fetch(`${base}/api/roi-masks/${row.maskUid}/frames`);
      return { row, input: JSON.parse(inflateRawSync(Buffer.from(await res.arrayBuffer())).toString("utf8")) as SavedInput };
    }));
  }

  try {
    console.log("\n[1] 参照フレーム番号のある SEG（Enhanced CT）→ 保存 → 開き直し → 書き出し → 取り込み");
    await load(synth.enh);
    let v = await openViewer();
    await importSeg(v, synth.seg.numbered);
    let got = await waitCounts(v, enhWant);
    check(JSON.stringify(got) === JSON.stringify(enhWant), "★ 取り込み: 各フレームに自分の形が入る", { got, want: enhWant, result: lastResult });
    await shot(v, "1-imported");
    for (const k of [1, 4, 1]) await checkScreenFrame(v, k, nf - k, `1-enh-slice${k}`, `向きのある画像（対照）のスライス ${k}`);

    console.log("\n[2] 位置だけの SEG（参照元なし）→ 保存 → 開き直し");
    await load(synth.enh);
    v = await openViewer();
    await importSeg(v, synth.seg.positionOnly);
    got = await waitCounts(v, enhWant);
    check(JSON.stringify(got) === JSON.stringify(enhWant), "取り込み直後（保存の前）の形", { got, want: enhWant });
    await v.waitForTimeout(2_000);
    await v.close();
    v = await openViewer();
    got = await waitCounts(v, enhWant);
    check(JSON.stringify(got) === JSON.stringify(enhWant), "★ 保存 → 開き直し: 各フレームに自分の形が戻る", { got, want: enhWant });
    await shot(v, "2-restored");
    for (const k of [0, 2, nf - 1]) await shotSlice(v, k, `2-restored-slice${k}`);

    const saved = await savedMasks();
    const savedFrames = saved[0]?.input.segments[0]?.frames ?? [];
    check(saved.length === 1 && savedFrames.length === nf, "保存されたマスクは 1 件・フレーム数が同じ", { masks: saved.length, frames: savedFrames.length });
    check(
      savedFrames.every((f) => f.referencedFrameNumbers?.length === 1 && plane(f.referencedFrameNumbers[0]).toString("base64") === f.mask),
      "★ 保存にフレーム番号が入り、番号と形が対応する",
      savedFrames.map((f) => f.referencedFrameNumbers ?? null),
    );

    console.log("\n[3] 開き直したマスクを SEG に書き出す → 読み戻す → 取り込み直す");
    await openRoiManager(v);
    const posted = v.waitForResponse((res) => res.url().endsWith("/api/dicom/seg") && res.request().method() === "POST", { timeout: 30_000 }).catch(() => null);
    await v.getByRole("button", { name: "SEG ⬇" }).last().click();
    const res = await posted;
    check(!!res?.ok(), "書き出せる", res?.status() ?? "応答なし");
    if (res?.ok()) {
      const out = (await res.json()) as { seriesInstanceUid: string };
      const back = await json<{ segments: { frames: (SavedFrame & { referencedFrameNumbers: number[] | null })[] }[] }>(
        `/api/dicom/seg?study=${synth.enh.study}&series=${out.seriesInstanceUid}`,
      );
      const frames = back.segments[0].frames;
      check(
        frames.length === nf && frames.every((f) => f.referencedSopInstanceUid === synth.enh.sop && f.referencedFrameNumbers?.length === 1 && plane(f.referencedFrameNumbers[0]).toString("base64") === f.mask),
        "★ 書き出した SEG に参照フレーム番号があり、番号と形が対応する",
        frames.map((f) => f.referencedFrameNumbers ?? null),
      );
      // 元の SEG と保存を消して、書き出した SEG だけを取り込む
      await v.close();
      for (const m of await savedMasks()) await fetch(`${base}/api/roi-masks/${m.row.maskUid}?patientKey=${encodeURIComponent(patientKey)}`, { method: "DELETE" });
      const series = await json<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${synth.enh.study}/series`);
      for (const s of series.filter((x) => x.modality === "SEG" && x.seriesInstanceUid !== out.seriesInstanceUid)) {
        await fetch(`${base}/api/series/${synth.enh.study}/${s.seriesInstanceUid}`, { method: "DELETE" });
      }
      v = await openViewer();
      await openRoiManager(v);
      await v.getByRole("button", { name: "SEG ⬆" }).click();
      got = await waitCounts(v, enhWant);
      check(JSON.stringify(got) === JSON.stringify(enhWant), "★ 書き出した SEG の取り込み: 各フレームに自分の形", { got, want: enhWant, result: lastResult });
      await shot(v, "3-reimported");
    }

    console.log("\n[4] フレーム番号の無い古い保存（今までの形式）を開く");
    await v.waitForTimeout(2_000);
    const now = await savedMasks();
    if (now.length) {
      const { row, input } = now[0];
      await v.close();
      for (const m of now) await fetch(`${base}/api/roi-masks/${m.row.maskUid}?patientKey=${encodeURIComponent(patientKey)}`, { method: "DELETE" });
      for (const s of input.segments) for (const f of s.frames) delete f.referencedFrameNumbers;
      const form = new FormData();
      form.append("meta", new Blob([row.meta], { type: "application/json" }));
      form.append("frames", new Blob([deflateRawSync(Buffer.from(JSON.stringify(input)))], { type: "application/octet-stream" }), "frames.bin");
      const uid = crypto.randomUUID();
      const put = await fetch(`${base}/api/roi-masks/${uid}?patientKey=${encodeURIComponent(patientKey)}&seriesUid=${encodeURIComponent(row.seriesUid)}&frameCount=${row.frameCount}`, { method: "PUT", body: form });
      check(put.ok, "古い形式の保存を作れる", put.status);
      v = await openViewer();
      got = await waitCounts(v, enhWant);
      check(JSON.stringify(got) === JSON.stringify(enhWant), "★ 番号の無い保存は、位置で各フレームに戻る", { got, want: enhWant });
    } else {
      check(false, "古い形式の検査の元になる保存が無い");
    }
    await v.close();

    console.log("\n[5] 参照フレーム番号の無い SEG（位置あり・Enhanced CT）");
    await load(synth.enh);
    v = await openViewer();
    await importSeg(v, synth.seg.unnumbered);
    got = await waitCounts(v, enhWant);
    check(JSON.stringify(got) === JSON.stringify(enhWant), "★ 位置でフレームが決まる", { got, want: enhWant, result: lastResult });
    await v.close();

    console.log("\n[6] 超音波の動画（患者座標なし）: SEG は各フレームに取り込むが、塗りは保存しない");
    patientKey = "FRAMEUS";
    await load(synth.us);
    v = await openViewer();
    await importSeg(v, synth.seg.us);
    got = await waitCounts(v, usWant);
    check(JSON.stringify(got) === JSON.stringify(usWant), "★ 取り込み: 各フレームに自分の形", { got, want: usWant, result: lastResult });
    await shot(v, "6-us-imported");
    // 取り込んだ直後（送る前）→ 順に送る → 1 枚目へ戻る
    const first = await screenPaint(v);
    check(near(first.total, area(1)) && near(first.inRect[1], area(1)), "★ 画面: 取り込んだ直後の 1 枚目に、1 枚目の形だけが出る", { ...first, want: area(1) });
    for (const [n, k] of [1, 2, 3, 0, 2, 0].entries()) await checkScreenFrame(v, k, k + 1, `6-us-${n}-frame${k + 1}`, `送り ${n + 1} 回目`);
    await v.waitForTimeout(2_000);
    await v.close();
    check((await savedMasks()).length === 0, "★ 患者座標の無い画像の塗りは保存しない", (await savedMasks()).length);
    v = await openViewer();
    check(Object.keys(await sliceCounts(v)).length === 0, "開き直すと塗りは無い（直す前と同じ）", await sliceCounts(v));
    // この並びに保存が既にあっても、開くだけでは消さない
    const usUid = crypto.randomUUID();
    const whole = { rows: synth.side, columns: synth.side, segments: [{ number: 1, label: "kept", color: null, frames: [{ referencedSopInstanceUid: synth.us.sop, imagePositionPatient: null, mask: plane(1).toString("base64") }] }] };
    const form = new FormData();
    const meta = { patientKey, label: "kept", scope: { studyUid: synth.us.study, seriesUid: synth.us.series, z: "all", c: 0, t: 0 }, segments: [1] };
    form.append("meta", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    form.append("frames", new Blob([deflateRawSync(Buffer.from(JSON.stringify(whole)))], { type: "application/octet-stream" }), "frames.bin");
    await v.close();
    const put = await fetch(`${base}/api/roi-masks/${usUid}?patientKey=${encodeURIComponent(patientKey)}&seriesUid=${encodeURIComponent(synth.us.series)}&frameCount=1`, { method: "PUT", body: form });
    check(put.ok, "保存を 1 件置く", put.status);
    v = await openViewer();
    await v.waitForTimeout(3_000);
    await v.close();
    check((await savedMasks()).map((m) => m.row.maskUid).join() === usUid, "★ 開いて閉じても、既にある保存は残る", (await savedMasks()).map((m) => m.row.maskUid));

    console.log("\n[7] 超音波: フレーム番号の無い参照（どのフレームか決まらない）");
    await load(synth.us);
    v = await openViewer();
    await importSeg(v, synth.seg.usUnnumbered);
    const text = lastResult;
    check(Object.keys(await sliceCounts(v)).length === 0 && /どのフレーム|which frame/.test(text), "★ 取り込まず、理由を出す", { counts: await sliceCounts(v), text });
    await shot(v, "7-us-unnumbered");
    check(dialogs.length === 0, "通知の窓は出ない", dialogs);
    await v.close();

    console.log("\n[8] ブラシで 2 枚に塗る（Enhanced CT）→ 保存 → 開き直し");
    patientKey = "FRAMECT";
    await load(synth.enh);
    v = await openViewer();
    await openRoiManager(v);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1_500);
    for (const [k, length] of [[1, 0.05], [3, 0.12]] as const) {
      await v.getByTestId("dim-slider-z").fill(String(k));
      await v.waitForTimeout(800);
      const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
      await v.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
      await v.mouse.down();
      await v.mouse.move(box.x + box.width * (0.45 + length), box.y + box.height * 0.5, { steps: 8 });
      await v.mouse.up();
      await v.waitForTimeout(800);
    }
    const painted = await sliceCounts(v);
    check(Object.keys(painted).join() === "1,3" && painted[3] > painted[1], "塗った 2 枚にだけ画素がある", painted);
    await v.waitForTimeout(2_000);
    await v.close();
    v = await openViewer();
    got = await waitCounts(v, painted);
    check(JSON.stringify(got) === JSON.stringify(painted), "★ ブラシの塗り → 開き直し: 同じスライスに同じ画素数", { got, want: painted });
    const brushed = (await savedMasks())[0]?.input.segments[0]?.frames.map((f) => f.referencedFrameNumbers?.[0]);
    check(JSON.stringify(brushed) === JSON.stringify([nf - 1, nf - 3]), "★ 保存のフレーム番号が塗ったスライスのもの", brushed);
    await shotSlice(v, 3, "8-brush-restored-slice3");
    await v.close();

    console.log("\n[9] 超音波の動画: 筆で 1 枚目と 3 枚目に塗る");
    patientKey = "FRAMEUS";
    await load(synth.us);
    v = await openViewer();
    await openRoiManager(v);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1_500);
    for (const [k, length, dy] of [[0, 0.05, 0.5], [2, 0.12, 0.65]] as const) {
      await v.getByTestId("cine-seek").fill(String(k));
      await v.waitForTimeout(800);
      const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
      await v.mouse.move(box.x + box.width * 0.45, box.y + box.height * dy);
      await v.mouse.down();
      await v.mouse.move(box.x + box.width * (0.45 + length), box.y + box.height * dy, { steps: 8 });
      await v.mouse.up();
      await v.waitForTimeout(800);
    }
    const usPainted = await sliceCounts(v);
    check(Object.keys(usPainted).join() === "0,2" && usPainted[2] > usPainted[0], "★ 筆の塗りは、塗ったフレームに入る", usPainted);
    for (const [n, k] of [0, 1, 2, 3, 0].entries()) {
      await shotSlice(v, k, `9-us-brush-${n}-frame${k + 1}`);
      const p = await screenPaint(v);
      const want = k === 0 || k === 2 ? (usPainted[k] ?? 0) : 0;
      check(want === 0 ? p.total <= 10 : near(p.total, want), `★ 画面: フレーム ${k + 1} の塗り（送り ${n + 1} 回目）`, { shown: p.total, want });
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
