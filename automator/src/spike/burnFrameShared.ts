/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 複数フレームの画像（核医学の断層。backend がフレームを切り出して配る形）に匿名化の焼き込みマスクが
 * 塗られるかを、取り込まれる画像の画素で確かめる区間。aiEgressCheck・assistantCaptureCheck・mcpCaptureCheck が使う。
 *
 * 合成画像の白い矩形（焼き込まれた文字に見立てたもの）が、写しに残るか黒く塗られるかを数える。
 * 前提: python（GRAPHY_TEST_PYTHON。numpy・pydicom）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import type { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

type Check = (cond: boolean, label: string, detail?: unknown) => void;

export interface Captured {
  dataUrl: string;
  /** 塗りの状態（取れる経路だけ）。 */
  mask?: string;
  /** 添付に付く出どころ（取れる経路だけ）。 */
  source?: { sopUid?: string; frame?: number };
}

export interface BurnFrameViewer {
  viewer: Page;
  sop: string;
  seriesUid: string;
  api: string;
}

interface Analysis {
  /** 白い画素（焼き込みの矩形が見えている画素）の数。 */
  white: number;
  minX: number;
  maxX: number;
  /** 目印（画像の下半分の中間の明るさ）の横位置。無ければ -1。 */
  mx: number;
}

export function makeBurnFrameData(outDir: string, short = false): { dir: string; sop: string; series: string } {
  const dir = path.join(outDir, "burn-frames");
  fs.rmSync(dir, { recursive: true, force: true });
  const out = execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "burnFrameSynth.py"), dir, ...(short ? ["short"] : [])], { encoding: "utf8" });
  const info = JSON.parse(out) as { sop: string; series: string };
  return { dir, ...info };
}

/** DB を空にして合成の画像だけを取り込み、2D ビューアで開く。 */
export async function openBurnFrameViewer(d: DesktopDriver, outDir: string): Promise<BurnFrameViewer> {
  const data = makeBurnFrameData(outDir);
  for (const w of d.app.windows()) if (w.url().includes("2dviewer")) await w.close().catch(() => undefined);
  await resetDb(d.ports.http);
  await importPaths(d.ports.http, [data.dir]);
  const main = d.page;
  await main.reload({ waitUntil: "domcontentloaded" });
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
  await main.waitForTimeout(1500);
  const later = main.getByRole("button", { name: /^(後で|Later)$/ });
  if (await later.isVisible().catch(() => false)) await later.click();
  await openFirstSeriesInViewer(main, createStepRecorder());
  const viewer = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
  await viewer.waitForTimeout(3000);
  return { viewer, sop: data.sop, seriesUid: data.series, api: `http://127.0.0.1:${d.ports.http}` };
}

/** 画像の画素から、白い画素の数とフレームの目印を読む。 */
export function analyze(page: Page, dataUrl: string): Promise<Analysis> {
  // tsx は名前つきの関数に __name を足すので、ページで動かすコードは文字列で渡す
  return page.evaluate(`(async function () {
    var im = new Image(); im.src = ${JSON.stringify(dataUrl)}; await im.decode();
    var c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
    var g = c.getContext("2d"); g.drawImage(im, 0, 0);
    var p = g.getImageData(0, 0, c.width, c.height).data;
    var white = 0, minX = 1e9, maxX = -1, maxY = -1, minY = 1e9, mids = [], bright = [];
    for (var y = 0; y < c.height; y++) for (var x = 0; x < c.width; x++) {
      var v = p[(y * c.width + x) * 4];
      if (v >= 245) { white++; bright.push([x, y]); }
      else if (v >= 100 && v <= 220) mids.push([x, y]);
    }
    for (var i = 0; i < bright.length; i++) { minX = Math.min(minX, bright[i][0]); maxX = Math.max(maxX, bright[i][0]); minY = Math.min(minY, bright[i][1]); maxY = Math.max(maxY, bright[i][1]); }
    return { white: white, minX: minX, maxX: maxX, mx: (function () {
      // 目印は画像の下半分にある（白い矩形の縁の中間色は含めない）
      var s = 0, n = 0;
      for (var i = 0; i < mids.length; i++) if (mids[i][1] > c.height * 0.5) { s += mids[i][0]; n++; }
      return n ? s / n : -1;
    })() };
  })()`) as Promise<Analysis>;
}

/** 表示中のフレーム（0 始まり）。目印の中心は画像の x = 24 + 28 f。 */
function frameOfMarker(a: Analysis, box: { x0: number; w: number }): number {
  if (a.mx < 0) return -1;
  return Math.round((((a.mx - box.x0) / box.w) * 128 - 24) / 28);
}

/** 写しの中の画像の横の範囲。マスクの無い状態の白い矩形（画像の x = 8、幅 48。画像の幅 128）から出す。 */
export async function imageBox(page: Page, dataUrl: string): Promise<{ x0: number; w: number }> {
  const a = await analyze(page, dataUrl);
  const k = (a.maxX - a.minX + 1) / 48;
  return { x0: a.minX - 8 * k, w: 128 * k };
}

/** タイルの canvas の画像（dataURL）。 */
export const canvasUrl = (viewer: Page): Promise<string> =>
  viewer.evaluate(`document.querySelector('[data-testid="series-viewer-root"] canvas').toDataURL("image/png")`) as Promise<string>;

/** ホイールで送って、目印がそのフレーム（0 始まり）になる所で止める。`shot` は今の表示の画像。 */
export async function gotoFrame(viewer: Page, frame: number, shot: () => Promise<string>, box: { x0: number; w: number }): Promise<void> {
  const b = await viewer.getByTestId("series-viewer-root").first().boundingBox();
  if (!b) throw new Error("viewer box");
  await viewer.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  for (const dy of [-100, 100]) {
    for (let i = 0; i < 6; i++) {
      if (frameOfMarker(await analyze(viewer, await shot()), box) === frame) return;
      await viewer.mouse.wheel(0, dy);
      await viewer.waitForTimeout(700);
    }
  }
  throw new Error(`フレーム ${frame} を表示できない`);
}

export async function burnFrameMaskSection(
  ctx: BurnFrameViewer,
  capture: () => Promise<Captured>,
  check: Check,
  outDir: string,
): Promise<void> {
  const { viewer, sop, seriesUid, api } = ctx;
  const save = (name: string, c: Captured) => fs.writeFileSync(path.join(outDir, `burn-${name}.png`), Buffer.from(c.dataUrl.slice(c.dataUrl.indexOf(",") + 1), "base64"));
  const masks = `${api}/api/anonymizer/masks`;
  const clearMask = () => fetch(`${masks}?seriesUid=${encodeURIComponent(seriesUid)}`, { method: "DELETE" });
  const setMask = async (sopUid: string, frames: number[]) => {
    await clearMask();
    const t = { x: 8, y: 8, w: 48, h: 16 };
    const polygons = [{ xs: [t.x, t.x + t.w, t.x + t.w, t.x], ys: [t.y, t.y, t.y + t.h, t.y + t.h], sopInstanceUids: [sopUid], frames }];
    const r = await fetch(masks, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesUid, frames: [], rects: [], polygons }) });
    if (!r.ok) throw new Error(`mask ${r.status}`);
  };

  await clearMask();
  const first = await capture();
  const box = await imageBox(viewer, first.dataUrl);
  const look = async (c: Captured) => {
    const a = await analyze(viewer, c.dataUrl);
    return { white: a.white, frame: frameOfMarker(a, box) };
  };
  const goto = (frame: number) => gotoFrame(viewer, frame, async () => (await capture()).dataUrl, box);

  for (const frame of [0, 2]) {
    await clearMask();
    await goto(frame);
    const plain = await capture();
    const p = await look(plain);
    save(`f${frame + 1}-plain`, plain);
    check(p.white > 200 && p.frame === frame, `フレーム ${frame + 1}: マスクが無ければ白い矩形が写る`, p);

    // 1 枚に描いて全フレーム対象にしたマスク（元のファイルの SOP で指す）
    await setMask(sop, []);
    const all = await capture();
    const a = await look(all);
    save(`f${frame + 1}-mask-all`, all);
    check(a.white === 0 && (all.mask === undefined || all.mask === "masked"), `フレーム ${frame + 1}: 全フレーム対象のマスクが塗られる`, { ...a, mask: all.mask });
    if (all.source) check(all.source.sopUid === sop && all.source.frame === frame + 1, `フレーム ${frame + 1}: 添付の出どころが元のファイルとフレーム番号`, all.source);
  }

  // 3 枚目だけのマスク
  await setMask(sop, [2]);
  await goto(2);
  const only = await capture();
  const o = await look(only);
  save("f3-mask-f3", only);
  check(o.white === 0 && (only.mask === undefined || only.mask === "masked"), "3 枚目だけのマスクは 3 枚目で塗られる", { ...o, mask: only.mask });
  await goto(0);
  const other = await capture();
  const ot = await look(other);
  check(ot.white > 200 && (other.mask === undefined || other.mask === "none"), "3 枚目だけのマスクは 1 枚目では塗られない", { ...ot, mask: other.mask });

  // 別のファイルを指すマスクは塗らない
  await setMask(`${sop}.999`, []);
  const foreign = await capture();
  const f = await look(foreign);
  check(f.white > 200 && (foreign.mask === undefined || foreign.mask === "none"), "別のファイルを指すマスクは塗られない", { ...f, mask: foreign.mask });
  await clearMask();
  await goto(2);
}
