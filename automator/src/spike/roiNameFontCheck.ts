/*
 * ROI 名の表示・「名前のみ」モード・文字サイズの実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/roiNameFontCheck.ts
 *
 * 確かめること（本物の Electron ＋ 本物の backend ＋ ct-basic）:
 *   [1] 既定のまま（名前表示 OFF・要約）: 枠に名前が無く、数値がある（既定の経路）。
 *   [2] 「ROI 名を表示」（メニューから）: 枠の先頭行が名前で、数値の行も残る。
 *   [3] 「名前のみ」（メニューから）: 枠の text が名前の 1 行だけで、数値の行は 0。
 *   [4] 名前を空にすると枠が消え、名前を変えると再読み込みなしで枠の名前が変わる。
 *   [5] 注釈の文字サイズ 24px・書体: 環境設定（API）→ 窓のフォーカスで、枠の font-size が 24px（既存の注釈も）。
 *   [7] 既定色・既定線幅（環境設定）: 赤・3px を入れて窓のフォーカス後に新しく描く ROI の線が赤・3px になる。
 *   [6] 四隅の文字サイズ 20px: corner-text-* の計算後の font-size が 20px。
 * 画面（DOM の text と計算後のスタイル）から読む。内部のストアは見ない。
 * 未検証: タイル画像の保存（ROI 込み）に名前が写ること（SVG の複製なので同じはずだが、操作していない）。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "roi-name-font-check");
const HOST = "viewer2d-canvas-host";
const NAME = "肝右葉";
const NAME2 = "肝左葉";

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

/** ROI 脇の枠にいま描かれている文字（行）と、その font-size（計算後の px）。 */
async function readTextBox(page: Page): Promise<{ lines: string[]; sizes: number[] }> {
  return page.evaluate(`
    (function () {
      var host = document.querySelector('[data-testid="${HOST}"]');
      var lines = [], sizes = [];
      if (!host) return { lines: lines, sizes: sizes };
      host.querySelectorAll("svg text").forEach(function (t) {
        var spans = t.querySelectorAll("tspan");
        var size = parseFloat(getComputedStyle(t).fontSize);
        if (spans.length) spans.forEach(function (s) { var x = (s.textContent || "").trim(); if (x) { lines.push(x); sizes.push(size); } });
        else { var x = (t.textContent || "").trim(); if (x) { lines.push(x); sizes.push(size); } }
      });
      return { lines: lines, sizes: sizes };
    })()
  `) as Promise<{ lines: string[]; sizes: number[] }>;
}

async function putSettings(port: number, body: Record<string, string>): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`PUT /api/settings → ${r.status}`);
}

async function focusViewer(page: Page): Promise<void> {
  await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
  await page.waitForTimeout(900);
}

/** ROI ツールメニューの「統計」サブメニューから項目を選ぶ。 */
async function pickStatsItem(page: Page, itemRe: RegExp): Promise<void> {
  await page.getByTestId("viewer2d-menu-roiTools").click();
  await page.getByRole("button", { name: /^(統計の表示|Statistics display)/ }).first().hover();
  await page.getByRole("button", { name: itemRe }).first().click();
  await page.waitForTimeout(700);
}

async function renameFirstRoi(page: Page, name: string): Promise<void> {
  const row = page.getByTestId("roi-mgr-row").first();
  const input = row.locator('input[type="text"]').first();
  await input.click();
  await input.fill(name);
  await input.press("Enter");
  await input.blur();
  await page.waitForTimeout(800);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    const port = d.ports.http;
    console.log(`  reset: ${JSON.stringify(await resetDb(port))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(port, "ct-basic"))}`);
    // 前回の設定を残さない（既定の経路を通すため）。
    await putSettings(port, {
      "roi.statsDetail": "compact",
      "roi.showName": "false",
      "roi.annotationFontSize": "14",
      "roi.annotationFontFamily": "default",
    });

    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const viewer = await d.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);
    viewer.on("dialog", (dlg) => void dlg.accept());
    const vp = viewer.viewportSize();
    console.log(`  viewer viewport: ${JSON.stringify(vp)}`);

    // 矩形 ROI を描き、ROI マネージャを開く。
    await viewer.getByTestId("viewer2d-menu-roi").click();
    await viewer.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await viewer.waitForTimeout(250);
    await dragOnCanvasHost(viewer, HOST, 120, 90, 0, 10, { fracX: 0.30, fracY: 0.30 });
    await viewer.waitForTimeout(1500);
    await viewer.getByTestId("viewer2d-menu-roiTools").click();
    await viewer.waitForTimeout(400);
    await viewer.screenshot({ path: path.join(OUT_DIR, "0-menu.png") });
    await viewer.getByRole("button", { name: /ROI マネージャ|ROI Manager/i }).first().click({ timeout: 8000 });
    await viewer.waitForTimeout(600);
    await renameFirstRoi(viewer, NAME);

    // ── [1] 既定のまま ───────────────────────────────────────────
    console.log("\n[1] 既定（名前表示 OFF・要約）");
    let box = await readTextBox(viewer);
    check(box.lines.length > 0, "枠に行がある（数値が出ている）", box.lines);
    check(!box.lines.some((l) => l.includes(NAME)), "枠に名前が出ていない（既定は今までと同じ）", box.lines);
    check(box.lines.some((l) => /平均|Mean/.test(l)), "数値（平均）がある", box.lines);
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-default.png") });

    // ── [2] ROI 名を表示 ─────────────────────────────────────────
    console.log("\n[2] 「ROI 名を表示」（メニュー）");
    await pickStatsItem(viewer, /^(ROI 名を表示|Show ROI name)$/i);
    box = await readTextBox(viewer);
    check(box.lines[0] === NAME, "枠の先頭行が名前", box.lines);
    check(box.lines.some((l) => /平均|Mean/.test(l)), "数値の行も残る", box.lines);
    await viewer.screenshot({ path: path.join(OUT_DIR, "2-show-name.png") });

    // ── [3] 名前のみ ─────────────────────────────────────────────
    console.log("\n[3] 「名前のみ」（メニュー）");
    await pickStatsItem(viewer, /^(名前のみ|Name only)$/);
    box = await readTextBox(viewer);
    check(box.lines.length === 1 && box.lines[0] === NAME, "枠が名前の 1 行だけ", box.lines);
    check(!box.lines.some((l) => /平均|Mean|面積|Area|HU/.test(l)), "数値の行が 0", box.lines);
    await viewer.screenshot({ path: path.join(OUT_DIR, "3-name-only.png") });

    // ── [4] 名前の変更・空 ───────────────────────────────────────
    console.log("\n[4] 名前を変える・空にする（再読み込みなし）");
    await renameFirstRoi(viewer, NAME2);
    box = await readTextBox(viewer);
    check(box.lines.length === 1 && box.lines[0] === NAME2, "名前の変更が枠へ反映される", box.lines);
    await renameFirstRoi(viewer, "");
    box = await readTextBox(viewer);
    check(box.lines.length === 0, "名前を空にすると枠が消える（空行・undefined を出さない）", box.lines);
    await renameFirstRoi(viewer, NAME);

    // 要約へ戻すと数値が戻る。
    await pickStatsItem(viewer, /^(要約|Summary)$/);
    box = await readTextBox(viewer);
    check(box.lines.some((l) => /平均|Mean/.test(l)), "要約へ戻すと数値が戻る", box.lines);

    // ── [5] 注釈の文字サイズ ─────────────────────────────────────
    console.log("\n[5] 注釈の文字サイズ 24px（環境設定→窓のフォーカス）");
    const before = await readTextBox(viewer);
    check(before.sizes.length > 0 && before.sizes.every((s) => s === 14), "変更前は 14px", before.sizes);
    await putSettings(port, { "roi.annotationFontSize": "24", "roi.annotationFontFamily": "mono" });
    await focusViewer(viewer);
    const after = await readTextBox(viewer);
    check(after.sizes.length > 0 && after.sizes.every((s) => s === 24), "既存の注釈の枠が 24px になる", after.sizes);
    const fam = await viewer.evaluate(
      `(function(){var t=document.querySelector('[data-testid="${HOST}"] svg text');return t?getComputedStyle(t).fontFamily:"";})()`,
    );
    check(/mono/i.test(String(fam)), "書体が等幅になる", fam);
    await viewer.screenshot({ path: path.join(OUT_DIR, "5-font24.png") });
    // 範囲外は無視（負例）: 999 を入れても 24 のまま。
    await putSettings(port, { "roi.annotationFontSize": "999" });
    await focusViewer(viewer);
    const bad = await readTextBox(viewer);
    check(bad.sizes.every((s) => s === 14), "範囲外（999）は既定 14px へ倒れる（上限を超えた文字にならない）", bad.sizes);
    await putSettings(port, { "roi.annotationFontSize": "14", "roi.annotationFontFamily": "default" });
    await focusViewer(viewer);

    // ── [6] 四隅の文字サイズ ─────────────────────────────────────
    console.log("\n[6] 四隅の文字サイズ 20px");
    const cfg = {
      version: 2,
      default: {
        topLeft: [{ tag: "00100020", keyword: "PatientID", vr: "LO" }],
        topRight: [{ tag: "0008103E", keyword: "SeriesDescription", vr: "LO" }],
        bottomLeft: [],
        bottomRight: [],
      },
      byModality: {},
      enabled: {},
    };
    const setCorner = async (fontSize?: number): Promise<void> => {
      await viewer.evaluate(
        `(function(){localStorage.setItem("graphy.overlayConfig.v2", JSON.stringify(Object.assign(${JSON.stringify(cfg)}, ${
          fontSize === undefined ? "{}" : `{fontSize:${fontSize}}`
        })));window.dispatchEvent(new Event("graphy:overlayConfig"));})()`,
      );
      await viewer.waitForTimeout(700);
    };
    const cornerSize = async (): Promise<number> =>
      Number(await viewer.evaluate(`(function(){var e=document.querySelector('[data-testid="corner-text-tl"]');return e?parseFloat(getComputedStyle(e).fontSize):-1;})()`));
    await setCorner(undefined);
    check((await cornerSize()) === 12, "既定は 12px（今までと同じ）", await cornerSize());
    await setCorner(20);
    check((await cornerSize()) === 20, "設定すると 20px", await cornerSize());
    await viewer.screenshot({ path: path.join(OUT_DIR, "6-corner20.png") });
    await setCorner(99);
    check((await cornerSize()) === 12, "範囲外（99）は既定 12px へ倒れる（負例）", await cornerSize());

    // ── [7] 既定色・既定線幅 ─────────────────────────────────────
    console.log("\n[7] 既定色（赤）・既定線幅（3px）が新しく描く ROI に効く");
    const strokes = async (): Promise<Array<{ stroke: string; width: string }>> =>
      viewer.evaluate(`
        (function () {
          var host = document.querySelector('[data-testid="${HOST}"]');
          var out = [];
          if (!host) return out;
          host.querySelectorAll("svg path, svg rect, svg ellipse, svg polyline, svg line").forEach(function (e) {
            var s = e.getAttribute("stroke");
            if (s && s !== "none") out.push({ stroke: s.replace(/\\s/g, ""), width: e.getAttribute("stroke-width") || "" });
          });
          return out;
        })()
      `) as Promise<Array<{ stroke: string; width: string }>>;
    await putSettings(port, { "roi.defaultColor": "#ff0000", "roi.defaultLineWidth": "3", "roi.statsDetail": "compact", "roi.showName": "false" });
    await focusViewer(viewer);
    await viewer.getByTestId("viewer2d-menu-roi").click();
    await viewer.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await viewer.waitForTimeout(250);
    await dragOnCanvasHost(viewer, HOST, 120, 90, 0, 10, { fracX: 0.62, fracY: 0.40 });
    await viewer.waitForTimeout(1200);
    await viewer.keyboard.press("Escape");
    // 選択色・ハイライト色（緑）は既定色より優先されるので、マウスを ROI から離し、空き地をクリックして選択を外す。
    const hostBox = await viewer.getByTestId(HOST).boundingBox();
    if (hostBox) {
      await viewer.mouse.move(hostBox.x + hostBox.width * 0.9, hostBox.y + hostBox.height * 0.85);
      await viewer.mouse.click(hostBox.x + hostBox.width * 0.9, hostBox.y + hostBox.height * 0.85);
    }
    await viewer.waitForTimeout(800);
    const red = await strokes();
    console.log(`  strokes: ${JSON.stringify(red)}`);
    check(red.some((x) => x.stroke === "rgb(255,0,0)"), "新しく描いた ROI の線が赤になる（既定色が効く）", red);
    check(red.some((x) => x.stroke === "rgb(255,0,0)" && x.width === "3"), "線幅が 3px になる（既定線幅が効く）", red);
    await viewer.screenshot({ path: path.join(OUT_DIR, "7-default-red.png") });
    await putSettings(port, { "roi.defaultColor": "#ffff00", "roi.defaultLineWidth": "1" });
    await focusViewer(viewer);
    const yellow = await strokes();
    check(!yellow.some((x) => x.stroke === "rgb(255,0,0)"), "既定へ戻すと赤が残らない（負例）", yellow);

    await viewer.close().catch(() => {});
  } finally {
    await d.stop().catch(() => {});
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length}${failures.length ? `\n  失敗: ${failures.join(" / ")}` : ""}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
