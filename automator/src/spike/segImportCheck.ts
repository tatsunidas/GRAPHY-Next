/*
 * DICOM SEG の取り込み（画素の並び・参照元の書き方・複数件・取り込めない SEG の理由）を、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segImportCheck.ts
 *   塗りの位置は「値で絞る…」の画素数で確かめる（CT は塗るべき場所だけ 500。400 以上の画素数が全画素数と同じ）。
 *   出力  automator/.results/seg-import-check/（撮影画像）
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
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-import-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segImportSynth.py");

interface Case {
  ct: string; seg: string; study: string; ctSeries: string; frameOfReference: string; sops: string[];
  expected: Record<string, number>; lengths: Record<string, number>;
}

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

/** 塗りの行ごとの [全画素数, 400 以上の画素数]。全画素数の順。 */
/** ROI ごとの [画素数, そのうち CT の 400 以上の所に載る数]。CT は塗りの置き場所だけを 500 にしてある。 */
async function paintCounts(v: Page, ctDir: string): Promise<number[][]> {
  // この系列の版には値の範囲の窓が無いので、3D の検査用の読み口でマスクを読み、CT の画素と突き合わせる
  const bright = fs.readdirSync(ctDir).sort().map((f) => {
    const b = fs.readFileSync(path.join(ctDir, f));
    const px = b.subarray(b.length - 206 * 206 * 2); // PixelData は末尾の要素
    return (i: number) => px.readInt16LE(i * 2) >= 400;
  });
  const buttons = v.getByTestId("roi-active-brush");
  const out: number[][] = [];
  for (let i = 0; i < (await buttons.count()); i++) {
    // 読み口はアクティブな塗りだけを数えるので、行ごとにアクティブにする
    if ((await buttons.nth(i).getAttribute("data-active")) !== "1") await buttons.nth(i).click();
    await v.waitForTimeout(1_000);
    const counts = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { index: number }[] } | null;
    let total = 0;
    let onBright = 0;
    for (const { index } of counts?.slices ?? []) {
      const pixels = (await v.evaluate(`window.__graphyDebug.getSegSlicePixels(${index}, 1)`)) as number[];
      total += pixels.length;
      onBright += pixels.filter((p) => bright[index]?.(p)).length;
    }
    out.push([total, onBright]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const wanted = (c: Record<string, number>) => Object.values(c).sort((a, b) => a - b).map((n) => [n, n]);

async function withViewer(driver: DesktopDriver, c: Case, addSeg: () => Promise<void>, body: (v: Page, dialogs: string[]) => Promise<void>): Promise<void> {
  const main = driver.page;
  await resetDb(driver.ports.http);
  const ct = await importPaths(driver.ports.http, files(c.ct));
  if (ct.imported !== 3) throw new Error(`CT を取り込めない: ${JSON.stringify(ct)}`);
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await openFirstSeriesInViewer(main, createStepRecorder());
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
  const dialogs: string[] = [];
  v.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  try {
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3_000);
    await addSeg();
    const canvas = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v.mouse.click(canvas.x + 5, canvas.y + 5);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByRole("button", { name: "SEG ⬆" }).waitFor({ timeout: 15_000 });
    await body(v, dialogs);
  } finally {
    await v.close().catch(() => undefined);
  }
}

const importSegFiles = (driver: DesktopDriver, c: Case) => async () => {
  const r = await importPaths(driver.ports.http, files(c.seg));
  if (r.imported !== files(c.seg).length) throw new Error(`SEG を取り込めない: ${JSON.stringify(r)}`);
};

const press = (v: Page) => v.getByRole("button", { name: "SEG ⬆" }).click();
const doneToast = (v: Page, n: number) => v.getByText(new RegExp(`SEG から ${n} 個のセグメント|Restored ${n} segments`)).first();

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data")], { encoding: "utf8", maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const cases = JSON.parse(r.stdout) as Record<"two" | "mixed" | "pad" | "export", Case>;
  const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT, `${name}.png`) });

  const driver = new DesktopDriver();
  await driver.start();
  try {
    console.log("\n[1] 1 シリーズに SEG 2 件（フレーム単位の詰め・共有の欄の参照元）");
    const two = cases.two;
    await withViewer(driver, two, importSegFiles(driver, two), async (v, dialogs) => {
      await press(v);
      const items = v.getByTestId("seg-pick-item");
      await items.first().waitFor({ timeout: 20_000 });
      check((await items.count()) === 2, "★ 選ぶ一覧に 2 件とも出る", await items.allInnerTexts());
      check((await items.locator("input:checked").count()) === 2, "最初は全部チェック");
      await shot(v, "1-pick");
      await v.getByTestId("seg-pick-cancel").click();
      await v.waitForTimeout(1_500);
      check((await paintCounts(v, two.ct)).length === 0 && dialogs.length === 0, "一覧を閉じたら何も入らない（通知の窓も出ない）", dialogs);

      await press(v);
      await v.getByTestId("seg-pick-ok").click();
      await doneToast(v, 2).waitFor({ timeout: 60_000 });
      check((await v.getByTestId("seg-result-dialog").count()) === 0, "全部取り込めたら結果の一覧は出ない");
      await v.waitForTimeout(2_000);
      await shot(v, "2-painted");
      const got = await paintCounts(v, two.ct);
      check(JSON.stringify(got) === JSON.stringify(wanted(two.expected)), "★ 塗りがずれずに入る（画素数と置き場所）", { got, want: wanted(two.expected) });
    });

    console.log("\n[2] 取り込めない SEG が混ざる");
    const mixed = cases.mixed;
    await withViewer(driver, mixed, importSegFiles(driver, mixed), async (v, dialogs) => {
      await press(v);
      const items = v.getByTestId("seg-pick-item");
      await items.first().waitFor({ timeout: 20_000 });
      check((await items.count()) === 5, "5 件が並ぶ", await items.allInnerTexts());
      await v.getByTestId("seg-pick-ok").click();
      const rows = v.getByTestId("seg-result-row");
      await rows.first().waitFor({ timeout: 60_000 });
      const state = Object.fromEntries(await rows.evaluateAll((els) => els.map((e) => [e.querySelector("td")!.textContent, `${(e as HTMLElement).dataset.state}: ${e.querySelectorAll("td")[2].textContent}`])));
      console.log(`  ${JSON.stringify(state, null, 1)}`);
      check(/^imported/.test(state.good ?? ""), "good は取り込み", state.good);
      check(/^notImported.*(足りません|too short)/.test(state.short ?? "") && /10,000/.test(state.short ?? ""), "★ 短い SEG は理由とバイト数を出して取り込まない", state.short);
      check(/^notImported.*(無い画像を参照|not in the displayed)/.test(state["other-series"] ?? ""), "★ 別の画像を参照する SEG は取り込まない", state["other-series"]);
      check(/^notImported.*(記録が無く|no record)/.test(state["no-record"] ?? ""), "★ 参照元も位置も無い SEG は取り込まない", state["no-record"]);
      check(/^notImported.*(格子がずれて|shifted)/.test(state.shifted ?? ""), "★ 3 mm ずれた SEG は取り込まない", state.shifted);
      check(dialogs.length === 0, "一覧のほかに通知の窓は出ない", dialogs);
      await shot(v, "3-result");
      await v.getByTestId("seg-result-close").click();
      const got = await paintCounts(v, mixed.ct);
      check(JSON.stringify(got) === JSON.stringify(wanted(mixed.expected)), "★ 取り込めた 1 件だけが、ずれずに入る", { got, want: wanted(mixed.expected) });
    });

    console.log("\n[3] 末尾に 1 バイト足した 1 件だけの SEG");
    const pad = cases.pad;
    check(pad.lengths.padded === 5306, "画素データは 5,306 バイト", pad.lengths);
    await withViewer(driver, pad, importSegFiles(driver, pad), async (v, dialogs) => {
      await press(v);
      await doneToast(v, 1).waitFor({ timeout: 60_000 });
      check((await v.getByTestId("seg-pick-dialog").count()) === 0 && dialogs.length === 0, "1 件なら一覧を出さず、短い通知だけ", dialogs);
      const got = await paintCounts(v, pad.ct);
      check(JSON.stringify(got) === JSON.stringify(wanted(pad.expected)), "塗りがずれずに入る", { got, want: wanted(pad.expected) });
    });

    console.log("\n[4] 本体が書き出した SEG");
    const own = cases.export;
    const want: Record<string, number> = {};
    const exportOwn = async () => {
      // CT は全面 0 なので、ここだけ画素数を数える（置き場所は API の読み戻しで確かめる）
      const plane = (x0: number) => {
        const a = Buffer.alloc(206 * 206);
        for (let y = 30; y < 50; y++) a.fill(1, y * 206 + x0, y * 206 + x0 + 25);
        a[206 * 206 - 1] = 1;
        return a.toString("base64");
      };
      const frames = (x0: number) => [0, 1, 2].map((z) => ({ sopInstanceUid: own.sops[z], imagePositionPatient: [0, 0, z * 2], mask: plane(x0 + z) }));
      const base = `http://127.0.0.1:${driver.ports.http}`;
      const res = await fetch(`${base}/api/dicom/seg`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studyInstanceUid: own.study, seriesInstanceUid: own.ctSeries, rows: 206, columns: 206,
          imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], sliceThickness: 2,
          frameOfReferenceUID: own.frameOfReference, seriesDescription: "own SEG",
          segments: [{ number: 1, label: "own", color: [255, 0, 0], description: null, frames: frames(30) }],
          producer: null,
        }),
      });
      if (!res.ok) throw new Error(`書き出せない: ${res.status} ${await res.text()}`);
      const series = ((await res.json()) as { seriesInstanceUid: string }).seriesInstanceUid;
      const back = (await (await fetch(`${base}/api/dicom/seg?study=${own.study}&series=${series}`)).json()) as
        { segments: { frames: { referencedSopInstanceUid: string; mask: string; sharedReference: boolean }[] }[] };
      const read = back.segments[0].frames;
      check(read.length === 3 && read.every((f, z) => f.mask === plane(30 + z) && f.referencedSopInstanceUid === own.sops[z] && !f.sharedReference),
        "★ 書き出した画素と参照元が、そのまま読み戻る");
      want.own = 3 * 501;
    };
    await withViewer(driver, own, exportOwn, async (v, dialogs) => {
      await press(v);
      await doneToast(v, 1).waitFor({ timeout: 60_000 });
      check((await v.getByTestId("seg-pick-dialog").count()) === 0 && dialogs.length === 0, "一覧も窓も出ず、今までと同じ通知", dialogs);
      const got = await paintCounts(v, cases.export.ct);
      check(got.length === 1 && got[0][0] === want.own, "画素数が書き出しと同じ", { got, want: want.own });
    });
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
