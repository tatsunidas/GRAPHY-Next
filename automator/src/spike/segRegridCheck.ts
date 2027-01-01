/*
 * 向き・行列数・画素間隔が表示中のシリーズと違う DICOM SEG の取り込みを、実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/segRegridCheck.ts [例の名前...]
 *   塗りは、取り込んだ labelmap の画素番号を正解と 1 画素ずつ突き合わせる。行列数の違う例では、保存 →
 *   ビューアを開き直して、塗りと「そろえ直し」の表示が残ることも見る。
 *   出力  automator/.results/seg-regrid-check/（撮影画像）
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "seg-regrid-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "segRegridSynth.py");

type Expect = "import" | "oblique" | "positionMismatch" | "otherSpace" | "outside";
interface Case {
  name: string; ct: string; seg: string; expect: Expect; notice: boolean;
  size: [number, number]; segSize: [number, number]; truth: number[][];
}

const REASON: Record<Exclude<Expect, "import">, RegExp> = {
  oblique: /斜め|oblique/i,
  positionMismatch: /格子がずれて|grid is shifted/i,
  otherSpace: /基準座標系|frame of reference/i,
  outside: /はみ出|outside the image/i,
};

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

/** 正解との差（足りない画素数・余分な画素数）。 */
async function diff(v: Page, truth: number[][]): Promise<{ missing: number; extra: number }> {
  let missing = 0;
  let extra = 0;
  for (let z = 0; z < truth.length; z++) {
    const got = new Set(((await v.evaluate(`window.__graphyDebug.getSegSlicePixels(${z}, 1)`)) as number[] | null) ?? []);
    const want = new Set(truth[z]);
    for (const i of want) if (!got.has(i)) missing++;
    for (const i of got) if (!want.has(i)) extra++;
  }
  return { missing, extra };
}

/** 開き直しても「そろえ直し」が残ることを見る例。 */
const REOPEN = ["rect-rot90", "half-size"];

async function openViewer(driver: DesktopDriver, dialogs: string[]): Promise<Page> {
  const main = driver.page;
  const v = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
  v.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.accept();
  });
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(2_500);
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

async function run(driver: DesktopDriver, c: Case): Promise<void> {
  console.log(`\n[${c.name}] SEG ${c.segSize.join("×")} → 画像 ${c.size.join("×")}（期待: ${c.expect}）`);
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
  const dialogs: string[] = [];
  let v = await openViewer(driver, dialogs);
  try {
    const seg = await importPaths(driver.ports.http, files(c.seg));
    if (seg.imported !== 1) throw new Error(`SEG を取り込めない: ${JSON.stringify(seg)}`);
    await openRoiManager(v);
    await v.getByRole("button", { name: "SEG ⬆" }).click();
    const toast = v.getByText(/SEG から \d+ 個のセグメント|Restored \d+ segments/).first();
    const result = v.getByTestId("seg-result-dialog");
    let toastText = "";
    for (let i = 0; i < 120; i++) {
      if (await result.count()) break;
      if (await toast.count()) {
        toastText = await toast.innerText().catch(() => "");
        if (toastText) break;
      }
      if (dialogs.length) break;
      await v.waitForTimeout(250);
    }
    await v.waitForTimeout(800);
    await v.screenshot({ path: path.join(OUT, `${c.name}.png`) });
    const resultText = (await result.count()) ? await result.innerText() : "";
    if (resultText) await v.getByTestId("seg-result-close").click();
    const rows = await v.locator('[data-testid="roi-row"][data-kind="painted"]').count();
    if (c.expect === "import") {
      check(rows === 1 && !resultText, `★ ${c.name}: 取り込まれる`, { rows, resultText, dialogs });
      const d = rows ? await diff(v, c.truth) : { missing: -1, extra: -1 };
      check(d.missing === 0 && d.extra === 0, `★ ${c.name}: 塗りが画素単位で正解と一致`, d);
      const note = v.getByTestId("roi-row-regrid");
      const noteText = (await note.count()) ? await note.first().innerText() : "";
      const inToast = /そろえ直し|realigned/i.test(toastText);
      check(inToast === c.notice && !!noteText === c.notice, `${c.name}: そろえ直しの通知と行の表示が ${c.notice ? "出る" : "出ない"}`, { toastText, noteText });
      if (REOPEN.includes(c.name)) {
        await v.waitForTimeout(8_000);
        await v.close();
        v = await openViewer(driver, dialogs);
        await openRoiManager(v);
        await v.getByTestId("roi-row-regrid").first().waitFor({ timeout: 20_000 }).catch(() => undefined);
        const restored = (await v.getByTestId("roi-row-regrid").count()) ? await v.getByTestId("roi-row-regrid").first().innerText() : "";
        check(!!noteText && restored === noteText, `★ ${c.name}: 保存 → 開き直しでも行に残る`, restored);
        const again = await diff(v, c.truth);
        check(again.missing === 0 && again.extra === 0, `★ ${c.name}: 開き直した塗りも正解と一致`, again);
      }
    } else {
      check(rows === 0, `★ ${c.name}: 塗りが入らない`, { rows, toastText });
      check(REASON[c.expect].test(resultText), `★ ${c.name}: 理由を出して断る`, resultText.replace(/\s+/g, " ").slice(0, 300) || { toastText, dialogs });
    }
  } finally {
    await v.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data")], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const only = process.argv.slice(2);
  const cases = (JSON.parse(r.stdout) as Case[]).filter((c) => !only.length || only.includes(c.name));

  const driver = new DesktopDriver();
  await driver.start();
  try {
    for (const c of cases) {
      try {
        await run(driver, c);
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
