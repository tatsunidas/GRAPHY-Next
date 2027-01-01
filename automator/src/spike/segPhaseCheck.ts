/*
 * 時相のあるシリーズの塗りの範囲（全時相で共有／時相ごと）を実アプリで確かめる
 * （塗る→保存→開き直し、時相ごとに分ける、DICOM SEG の書き出し→取り込み、以前の形式の保存、時相が 1 つのシリーズ）。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segPhaseCheck.ts
 *   出力  automator/.results/seg-phase-check/（撮影画像）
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-phase-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segPhaseSynth.py");

interface Source { dir: string; patient: string; study: string; series: string; sops: string[][] }
interface SavedFrame { referencedSopInstanceUid: string; imagePositionPatient: number[] | null; temporalPositionIndex?: number | null; mask: string }
interface SavedInput { rows: number; columns: number; segments: { number: number; frames: SavedFrame[] }[] }
interface SavedRow { maskUid: string; seriesUid: string; meta: string; frameCount: number }

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

function python(args: string[]): string {
  const r = spawnSync(PY, ["-I", SYNTH, ...args], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  return r.stdout;
}

/** 表示中の時相の、塗りの画素数（全スライスの合計）。 */
async function count(v: Page): Promise<number> {
  const c = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { counts: Record<string, number> }[] } | null;
  return (c?.slices ?? []).reduce((a, s) => a + Object.values(s.counts).reduce((x, y) => x + y, 0), 0);
}

async function setPhase(v: Page, t: number): Promise<void> {
  await v.getByTestId("dim-slider-other").fill(String(t));
  await v.waitForTimeout(1_200);
}

/** 時相ごとの画素数（終わったら時相 1 に戻す）。 */
async function counts(v: Page): Promise<number[]> {
  const out: number[] = [];
  for (let t = 0; t < 3; t++) {
    await setPhase(v, t);
    out.push(await count(v));
  }
  await setPhase(v, 0);
  return out;
}

async function waitFirstPhase(v: Page, want: number): Promise<void> {
  for (let i = 0; i < 30 && (await count(v)) !== want; i++) await v.waitForTimeout(500);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const synth = JSON.parse(python([path.join(OUT, "data")])) as { d4: Source; d3: Source };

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
  const errors: string[] = [];

  async function load(src: Source): Promise<void> {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, fs.readdirSync(src.dir).map((f) => path.join(src.dir, f)));
    if (imp.imported !== fs.readdirSync(src.dir).length) throw new Error(`取り込めない: ${JSON.stringify(imp)}`);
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
    v.on("pageerror", (e) => errors.push(e.message));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4_000);
    return v;
  }
  async function openRoiManager(v: Page): Promise<void> {
    if (await v.getByRole("button", { name: "SEG ⬆" }).isVisible()) return;
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByRole("button", { name: "SEG ⬆" }).waitFor({ timeout: 15_000 });
  }
  async function selectBrush(v: Page): Promise<void> {
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(1_500);
  }
  /** 画面の (x, y)（0〜1）から横に `length` だけ筆を引く。 */
  async function stroke(v: Page, x: number, y: number, length: number): Promise<void> {
    const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.move(box.x + box.width * x, box.y + box.height * y);
    await v.mouse.down();
    await v.mouse.move(box.x + box.width * (x + length), box.y + box.height * y, { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(900);
  }
  async function saved(patient: string): Promise<{ row: SavedRow; meta: { phase?: string }; input: SavedInput }[]> {
    const rows = await json<SavedRow[]>(`/api/roi-masks?patientKey=${patient}`);
    return Promise.all(rows.map(async (row) => {
      const res = await fetch(`${base}/api/roi-masks/${row.maskUid}/frames`);
      return { row, meta: JSON.parse(row.meta) as { phase?: string }, input: JSON.parse(inflateRawSync(Buffer.from(await res.arrayBuffer())).toString("utf8")) as SavedInput };
    }));
  }
  async function clearSaved(patient: string): Promise<void> {
    for (const m of await saved(patient)) await fetch(`${base}/api/roi-masks/${m.row.maskUid}?patientKey=${patient}`, { method: "DELETE" });
  }
  async function exportSeg(v: Page): Promise<string | null> {
    const posted = v.waitForResponse((res) => res.url().endsWith("/api/dicom/seg") && res.request().method() === "POST", { timeout: 30_000 }).catch(() => null);
    await v.getByRole("button", { name: "SEG ⬇" }).last().click();
    const res = await posted;
    check(!!res?.ok(), "SEG を書き出せる", res?.status() ?? "応答なし");
    return res?.ok() ? ((await res.json()) as { seriesInstanceUid: string }).seriesInstanceUid : null;
  }
  const readSeg = async (series: string) =>
    (await json<{ segments: { frames: SavedFrame[] }[] }>(`/api/dicom/seg?study=${synth.d4.study}&series=${series}`)).segments[0]?.frames ?? [];
  const deleteOtherSegs = async (keep: string) => {
    const series = await json<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${synth.d4.study}/series`);
    for (const s of series.filter((x) => x.modality === "SEG" && x.seriesInstanceUid !== keep)) {
      await fetch(`${base}/api/series/${synth.d4.study}/${s.seriesInstanceUid}`, { method: "DELETE" });
    }
  };
  async function importSegOnly(v: Page, want: number): Promise<string> {
    await openRoiManager(v);
    await v.getByRole("button", { name: "SEG ⬆" }).click();
    await waitFirstPhase(v, want);
    await v.waitForTimeout(2_000);
    const d = v.getByTestId("seg-result-dialog");
    if (!(await d.count())) return "";
    const text = await d.innerText();
    await v.getByTestId("seg-result-close").click();
    return text;
  }
  const rowTexts = (v: Page) => v.getByTestId("mask-scope").allInnerTexts();

  try {
    console.log("\n[1] 既定（全時相で共有）: 時相 2 で塗る → 全時相に出る → 保存 → 開き直し");
    await load(synth.d4);
    let v = await openViewer();
    await openRoiManager(v);
    const select = v.getByTestId("roi-mgr-phase-mode");
    check((await select.count()) === 1 && (await select.inputValue()) === "shared", "★ 新しい塗りの範囲の選択が出て、既定は共有");
    await selectBrush(v);
    await setPhase(v, 1);
    await stroke(v, 0.45, 0.5, 0.05);
    const a = await count(v);
    const shared = await counts(v);
    check(a > 0 && shared.every((n) => n === a), "★ 3 つの時相すべてに同じ画素数", { painted: a, shared });
    check(/全時相で共有/.test((await rowTexts(v)).join()), "行の表示が「全時相で共有」", await rowTexts(v));
    for (const t of [0, 2]) {
      await setPhase(v, t);
      await v.getByTestId("mask-stats-run").first().click();
      await v.waitForTimeout(500);
      const text = await v.getByTestId("mask-stats").first().innerText();
      check(new RegExp(`(平均|Mean)[^\\n]*?${100 * (t + 1)}(\\.0+)? ±`).test(text), `★ 体積統計は表示中の時相 ${t + 1} の画素`, text);
      await shot(v, `1-shared-T${t + 1}`);
    }
    await setPhase(v, 1);
    check((await v.getByTestId("mask-stats").count()) === 0, "時相を切り替えると、前の時相の統計は消える");
    await v.waitForTimeout(2_500);
    let rows = await saved(synth.d4.patient);
    check(rows.length === 1 && rows[0].meta.phase === "shared" && rows[0].input.segments[0].frames.every((f) => synth.d4.sops[0].includes(f.referencedSopInstanceUid)), "★ 保存は 1 件・shared・時相 1 の画像を参照", { n: rows.length, meta: rows[0]?.meta });
    await v.close();
    v = await openViewer();
    await waitFirstPhase(v, a);
    const reopened = await counts(v);
    check(reopened.every((n) => n === a), "★ 開き直し: 全時相に同じ塗り", reopened);
    await openRoiManager(v);
    await setPhase(v, 2);
    await shot(v, "1-shared-reopen-T3");
    await setPhase(v, 0);

    console.log("\n[2] 共有のまま SEG に書き出す → 取り込むと共有に戻る");
    const sharedSeg = await exportSeg(v);
    if (sharedSeg) {
      const frames = await readSeg(sharedSeg);
      const byTime = [1, 2, 3].map((t) => frames.filter((f) => f.temporalPositionIndex === t));
      check(byTime.every((f) => f.length === 1) && byTime.every((f, t) => f.every((x) => synth.d4.sops[t].includes(x.referencedSopInstanceUid))), "★ 全時相の面があり、時相の番号と参照元が対応する", byTime.map((f) => f.length));
      check(new Set(byTime.map((f) => f.map((x) => x.mask).join())).size === 1, "全時相が同じ形");
      await v.close();
      await clearSaved(synth.d4.patient);
      await deleteOtherSegs(sharedSeg);
      v = await openViewer();
      const result = await importSegOnly(v, a);
      const back = await counts(v);
      check(back.every((n) => n === a), "★ 取り込み: 全時相に同じ塗り", { back, result });
      check(/全時相で共有/.test((await rowTexts(v)).join()), "取り込んだ塗りは共有", await rowTexts(v));
    }

    console.log("\n[3] 時相ごとに分ける → 時相 3 に塗り足す → 開き直し");
    await setPhase(v, 0);
    await v.getByTestId("roi-row-phase-split").first().click();
    await v.getByTestId("mask-phase-split-dialog").waitFor();
    await shot(v, "3-split-dialog");
    await v.getByTestId("mask-phase-split-apply").click();
    await v.waitForTimeout(1_000);
    let each = await counts(v);
    check(each.every((n) => n === a), "★ 分けた直後は全時相が同じ形", each);
    // 取り込んだ塗りは塗り先になっていないので、行の筆を押してから塗る
    await v.getByTestId("roi-active-brush").first().click();
    await selectBrush(v);
    await setPhase(v, 2);
    await stroke(v, 0.4, 0.62, 0.14);
    check((await v.getByTestId("roi-row").count()) === 1, "塗り ROI は 1 つのまま", await rowTexts(v));
    const b = await count(v);
    each = await counts(v);
    check(b > a && JSON.stringify(each) === JSON.stringify([a, a, b]), "★ 塗り足しは時相 3 だけ", { each, a, b });
    await setPhase(v, 2);
    check(/時相ごと（今は T3\/3）/.test((await rowTexts(v)).join()), "行の表示が「時相ごと（今は T3/3）」", await rowTexts(v));
    await shot(v, "3-each-T3");
    await setPhase(v, 0);
    await shot(v, "3-each-T1");
    await v.waitForTimeout(2_500);
    rows = await saved(synth.d4.patient);
    // 保存は塗りのある面だけを持つ。塗ったのは各時相 1 枚
    const phasesOf = (frames: SavedFrame[] = []) => frames.map((f) => synth.d4.sops.findIndex((t) => t.includes(f.referencedSopInstanceUid))).sort();
    check(rows.length === 1 && rows[0].meta.phase === "each" && phasesOf(rows[0].input.segments[0].frames).join() === "0,1,2", "★ 保存は 1 件・each・3 つの時相に 1 面ずつ", { n: rows.length, meta: rows[0]?.meta.phase, phases: phasesOf(rows[0]?.input.segments[0].frames) });
    await v.close();
    v = await openViewer();
    await waitFirstPhase(v, a);
    await v.waitForTimeout(2_000);
    each = await counts(v);
    check(JSON.stringify(each) === JSON.stringify([a, a, b]), "★ 開き直し: 時相ごとの形が戻る", each);
    rows = await saved(synth.d4.patient);
    check(phasesOf(rows[0]?.input.segments[0].frames).join() === "0,1,2", "開き直しても保存は欠けない", phasesOf(rows[0]?.input.segments[0].frames));

    console.log("\n[4] 時相ごとの塗りを SEG に書き出す → 取り込み直す");
    await openRoiManager(v);
    const eachSeg = await exportSeg(v);
    let positionOnly: string | null = null;
    if (eachSeg) {
      const frames = await readSeg(eachSeg);
      const px = [1, 2, 3].map((t) => frames.filter((f) => f.temporalPositionIndex === t).reduce((n, f) => n + Buffer.from(f.mask, "base64").reduce((x, y) => x + (y ? 1 : 0), 0), 0));
      check(JSON.stringify(px) === JSON.stringify([a, a, b]), "★ SEG の時相ごとの画素数", px);
      const inst = await json<{ sopInstanceUid: string }[]>(`/api/studies/${synth.d4.study}/series/${eachSeg}/instances`);
      const file = await fetch(`${base}/api/instances/${inst[0].sopInstanceUid}/file`);
      const full = path.join(OUT, "data", "each-seg.dcm");
      fs.writeFileSync(full, Buffer.from(await file.arrayBuffer()));
      positionOnly = path.join(OUT, "data", "position-only.dcm");
      python(["strip", full, positionOnly]);
      await v.close();
      await clearSaved(synth.d4.patient);
      await deleteOtherSegs(eachSeg);
      v = await openViewer();
      const result = await importSegOnly(v, a);
      await v.waitForTimeout(2_000);
      each = await counts(v);
      check(JSON.stringify(each) === JSON.stringify([a, a, b]), "★ 取り込み: 時相ごとの形", { each, result });
      await shot(v, "4-each-imported");

      console.log("\n[5] 番号を消す → 時相を切り替える → 元に戻す");
      const before = each;
      await setPhase(v, 1);
      await v.getByTestId("roi-row-delete").first().click();
      await v.waitForTimeout(800);
      check((await v.getByTestId("roi-row").count()) === 0, "行が消える");
      await setPhase(v, 2);
      await v.keyboard.press("Control+z");
      await v.waitForTimeout(1_200);
      each = await counts(v);
      check(JSON.stringify(each) === JSON.stringify(before), "★ 元に戻すと時相ごとの形が戻る", { each, before });
      await v.close();
    }

    console.log("\n[6] 新しい塗りの範囲「時相ごと」で塗る");
    await load(synth.d4);
    v = await openViewer();
    await openRoiManager(v);
    await v.getByTestId("roi-mgr-phase-mode").selectOption("each");
    await selectBrush(v);
    await stroke(v, 0.45, 0.45, 0.05);
    const c1 = await count(v);
    await setPhase(v, 1);
    check(c1 > 0 && (await count(v)) === 0, "★ 塗っていない時相には出ない");
    await stroke(v, 0.45, 0.55, 0.14);
    const c2 = await count(v);
    const own = await counts(v);
    check(c2 > c1 && JSON.stringify(own) === JSON.stringify([c1, c2, 0]), "★ 時相ごとに別の形（塗り ROI は 1 つ）", { own, rows: await v.getByTestId("roi-row").count() });
    check((await v.getByTestId("roi-row").count()) === 1, "行は 1 つ");
    await setPhase(v, 2);
    await shot(v, "6-each-new-T3-empty");
    await setPhase(v, 1);
    await shot(v, "6-each-new-T2");
    await v.waitForTimeout(2_500);
    await v.close();
    v = await openViewer();
    await waitFirstPhase(v, c1);
    await v.waitForTimeout(2_000);
    const back = await counts(v);
    check(JSON.stringify(back) === JSON.stringify([c1, c2, 0]), "★ 開き直し: 時相ごとの形", back);
    await v.close();

    console.log("\n[7] 以前の形式の保存（範囲の記録なし・時相 2 の画像を参照）");
    rows = await saved(synth.d4.patient);
    const source = rows[0];
    if (source) {
      const meta = JSON.parse(source.row.meta) as Record<string, unknown> & { scope?: Record<string, unknown>; origin?: Record<string, unknown> };
      delete meta.phase;
      if (meta.scope) meta.scope.t = 1;
      if (meta.origin) meta.origin.t = 1;
      const t2 = new Set(synth.d4.sops[1]);
      const input = { ...source.input, segments: source.input.segments.map((s) => ({ ...s, frames: s.frames.filter((f) => t2.has(f.referencedSopInstanceUid)) })) };
      await clearSaved(synth.d4.patient);
      const form = new FormData();
      form.append("meta", new Blob([JSON.stringify(meta)], { type: "application/json" }));
      form.append("frames", new Blob([deflateRawSync(Buffer.from(JSON.stringify(input)))], { type: "application/octet-stream" }), "frames.bin");
      const uid = crypto.randomUUID();
      const put = await fetch(`${base}/api/roi-masks/${uid}?patientKey=${synth.d4.patient}&seriesUid=${source.row.seriesUid}&frameCount=${input.segments[0].frames.length}`, { method: "PUT", body: form });
      check(put.ok, "以前の形式の保存を置く", put.status);
      v = await openViewer();
      await openRoiManager(v);
      await v.waitForTimeout(2_000);
      const old: number[] = [];
      for (let t = 0; t < 3; t++) {
        await setPhase(v, t);
        old.push(await count(v));
        await shot(v, `7-old-T${t + 1}`);
      }
      check(JSON.stringify(old) === JSON.stringify([0, c2, 0]), "★ 塗った時相にだけ出る", old);
      await v.waitForTimeout(2_000);
      await v.close();
      const after = await saved(synth.d4.patient);
      check(after.length === 1 && after[0].meta.phase === undefined && after[0].input.segments[0].frames.every((f) => t2.has(f.referencedSopInstanceUid)), "開いて時相を切り替えても、保存は変わらない", { n: after.length, meta: after[0]?.meta });
    } else {
      check(false, "以前の形式の検査の元になる保存が無い");
    }

    console.log("\n[8] 位置の情報しか無い SEG");
    if (positionOnly) {
      await load(synth.d4);
      const imp = await importPaths(driver.ports.http, [positionOnly]);
      check(imp.imported === 1, "位置だけの SEG を取り込む", imp);
      v = await openViewer();
      await openRoiManager(v);
      await setPhase(v, 1);
      await v.getByRole("button", { name: "SEG ⬆" }).click();
      const told = await v.getByText("時相の情報が無い面は、表示中の時相（T2）に載せました").waitFor({ timeout: 15_000 }).then(() => true, () => false);
      await shot(v, "8-position-only");
      check(told, "★ 表示中の時相に載せたことを知らせる");
      await v.waitForTimeout(1_500);
      const d = v.getByTestId("seg-result-dialog");
      if (await d.count()) await v.getByTestId("seg-result-close").click();
      const where: number[] = [];
      for (let t = 0; t < 3; t++) {
        await setPhase(v, t);
        where.push(await count(v));
      }
      check(where[0] === 0 && where[1] > 0 && where[2] === 0, "★ 表示中の時相にだけ載る", where);
      await v.close();
    }

    console.log("\n[9] 時相が 1 つのシリーズ（今までどおり）");
    await load(synth.d3);
    v = await openViewer();
    await openRoiManager(v);
    check((await v.getByTestId("roi-mgr-phase-mode").count()) === 0, "★ 範囲の選択は出ない");
    await selectBrush(v);
    await stroke(v, 0.45, 0.5, 0.08);
    const s = await count(v);
    check(s > 0 && (await v.getByTestId("roi-row-phase-split").count()) === 0, "★ 塗れる。分けるボタンは無い", s);
    await v.waitForTimeout(2_500);
    const three = await saved(synth.d3.patient);
    check(three.length === 1 && three[0].meta.phase === undefined, "★ 保存に時相の欄は増えない", three[0]?.meta);
    await v.close();
    v = await openViewer();
    await waitFirstPhase(v, s);
    check((await count(v)) === s, "★ 開き直し: 同じ塗り", await count(v));
    await openRoiManager(v);
    await shot(v, "9-single-phase");
    const posted = v.waitForResponse((res) => res.url().endsWith("/api/dicom/seg") && res.request().method() === "POST", { timeout: 30_000 }).catch(() => null);
    await v.getByRole("button", { name: "SEG ⬇" }).last().click();
    const res = await posted;
    const sent = res?.request().postData() ?? "";
    check(!!res?.ok() && !sent.includes("temporalPositionIndex"), "★ SEG に時相の番号を付けない", res?.status());
    await v.close();
    check(errors.length === 0, "画面の例外なし", errors);
    console.log("通知の窓:", JSON.stringify(dialogs));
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
