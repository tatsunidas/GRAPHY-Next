/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 複数フレームの画像（核医学の断層。backend がフレームを切り出して配る形）の合成と、表示中のフレームの読み取り。
 * roiFrameCheck が使う。
 *
 * 合成画像の白い矩形と目印の位置から、画像の範囲とフレームを読む。
 * 前提: python（GRAPHY_TEST_PYTHON。numpy・pydicom）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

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
