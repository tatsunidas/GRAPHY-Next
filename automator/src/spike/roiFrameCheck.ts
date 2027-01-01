/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * backend がフレームを切り出して配る画像（核医学の断層）に描いた ROI が、描いたフレームへ戻るかの実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/roiFrameCheck.ts
 *
 * 版をまたぐ確認は、同じ AUTOMATOR_DATA_DIR を 2 つの版で順に開く。
 *   PHASE=seed    3 枚目に ROI を描いて保存する（以前の版で実行する）
 *   PHASE=verify  開き直して、3 枚目だけに戻ること、開いただけ・他のフレームを見ただけで消えないことを見る
 * PHASE が無ければ、seed と verify（アプリの再起動を挟む）を続けて行う。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { canvasUrl, gotoFrame, imageBox, makeBurnFrameData } from "./burnFrameShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "roi-frame-check");
const STATE = path.join(OUT, "state.json");
const PHASE = process.env.PHASE ?? "";
const { check, summary } = createChecker();

interface SavedRoi { roiUid: string; sopInstanceUid: string; frame?: number }

const savedRois = async (port: number): Promise<SavedRoi[]> => {
  const res = await fetch(`http://127.0.0.1:${port}/api/rois?patientKey=BURNFRAME`);
  const dto = (await res.json()) as { json: string | null };
  return dto.json ? ((JSON.parse(dto.json) as { rois: SavedRoi[] }).rois ?? []) : [];
};
const annotationCount = (v: Page) => v.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints().length`) as Promise<number>;

async function openViewer(d: DesktopDriver): Promise<{ viewer: Page; box: { x0: number; w: number } }> {
  const main = d.page;
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 90_000 });
  await openFirstSeriesInViewer(main, createStepRecorder());
  const viewer = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await viewer.waitForTimeout(3000);
  return { viewer, box: await imageBox(viewer, await canvasUrl(viewer)) };
}

async function seed(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = makeBurnFrameData(OUT, true);
  const d = new DesktopDriver();
  try {
    await d.start();
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [data.dir]);
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const { viewer, box } = await openViewer(d);
    await gotoFrame(viewer, 2, () => canvasUrl(viewer), box);
    await viewer.getByTestId("viewer2d-menu-roi").click();
    await viewer.getByRole("button", { name: /^(楕円 ROI|Ellipse ROI)$/ }).first().click();
    await viewer.waitForTimeout(300);
    const b = (await viewer.getByTestId("series-viewer-root").first().boundingBox())!;
    await viewer.mouse.move(b.x + b.width * 0.45, b.y + b.height * 0.4);
    await viewer.mouse.down();
    await viewer.mouse.move(b.x + b.width * 0.55, b.y + b.height * 0.55, { steps: 10 });
    await viewer.mouse.up();
    let rois: SavedRoi[] = [];
    for (let i = 0; i < 30 && !rois.length; i++) {
      await viewer.waitForTimeout(500);
      rois = await savedRois(d.ports.http);
    }
    check(rois.length === 1, "ROI が 1 件保存される", rois.length);
    console.log(`  保存の形: ${JSON.stringify(rois.map((r) => ({ sop: r.sopInstanceUid === data.sop ? "元のファイル" : r.sopInstanceUid.replace(data.sop, "元のファイル"), frame: r.frame })))}`);
    await viewer.screenshot({ path: path.join(OUT, "1-drawn-frame3.png") });
    fs.writeFileSync(STATE, JSON.stringify({ sop: data.sop, roiUid: rois[0]?.roiUid }));
  } finally {
    await d.stop();
  }
}

async function verify(): Promise<void> {
  const state = JSON.parse(fs.readFileSync(STATE, "utf8")) as { sop: string; roiUid: string };
  const d = new DesktopDriver();
  try {
    await d.start();
    const { viewer, box } = await openViewer(d);
    await viewer.waitForTimeout(2000);
    for (const frame of [0, 1, 2, 3]) {
      await gotoFrame(viewer, frame, () => canvasUrl(viewer), box);
      await viewer.waitForTimeout(800);
      const drawn = (await viewer.evaluate(`document.querySelector('[data-testid="series-viewer-root"] .svg-layer').querySelectorAll("ellipse").length`)) as number;
      check(frame === 2 ? drawn > 0 : drawn === 0, `フレーム ${frame + 1}: ROI は${frame === 2 ? "表示される" : "表示されない"}`, { drawn, annotations: await annotationCount(viewer) });
      await viewer.screenshot({ path: path.join(OUT, `2-reopen-frame${frame + 1}.png`) });
    }
    await viewer.waitForTimeout(3000);
    const rois = await savedRois(d.ports.http);
    check(rois.length === 1 && rois[0].roiUid === state.roiUid, "開いて全フレームを見たあとも、ROI は 1 件のまま", rois);
    console.log(`  開いたあとの保存の形: ${JSON.stringify(rois.map((r) => ({ sop: r.sopInstanceUid === state.sop ? "元のファイル" : r.sopInstanceUid.replace(state.sop, "元のファイル"), frame: r.frame })))}`);
  } finally {
    await d.stop();
  }
}

async function main(): Promise<void> {
  if (PHASE !== "verify") await seed();
  if (PHASE !== "seed") await verify();
  process.exitCode = summary() === 0 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
