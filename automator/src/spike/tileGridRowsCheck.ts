/*
 * 行数を指定したレイアウトで、タイルが行×列を超えても各行が「見える高さの 1/行数」を保つことの実アプリ検査。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 500 npx tsx src/spike/tileGridRowsCheck.ts
 * 前提: backend jar、python3（pydicom・numpy）。データは合成（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "tile-grid-rows");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

async function setLayout(v: Page, preset: string): Promise<void> {
  await v.getByTestId("viewer2d-menu-view").click();
  await v.getByTestId("viewer2d-menu-layout").hover();
  await v.getByTestId(`layout-preset-${preset}`).click();
  await v.waitForTimeout(2000);
}

interface Grid { seen: number; all: number; tiles: number[]; images: number[] }
const measure = (v: Page): Promise<Grid> =>
  v.evaluate(`(() => {
    const g = document.querySelector('[data-testid="viewer2d-tile-grid"]');
    const tiles = [...g.querySelectorAll('[data-tile-id]')];
    return {
      seen: g.clientHeight, all: g.scrollHeight,
      tiles: tiles.map((t) => t.getBoundingClientRect().height),
      images: tiles.map((t) => t.querySelector('[data-testid="viewer2d-canvas-host"]')?.getBoundingClientRect().height ?? 0),
    };
  })()`) as Promise<Grid>;

/** タイルを見える位置へ送り、画像の領域に黒一色でない画素があるか（PNG の大きさで見る）。 */
async function drawn(v: Page, i: number, name: string): Promise<number> {
  const host = v.locator("[data-tile-id]").nth(i).getByTestId("viewer2d-canvas-host").first();
  await host.scrollIntoViewIfNeeded();
  await v.mouse.move(2, 2);
  await v.waitForTimeout(500);
  const file = path.join(OUT, `${name}.png`);
  await host.screenshot({ path: file });
  const r = spawnSync("python3", ["-I", "-c", "import sys,numpy as np; from PIL import Image; a=np.asarray(Image.open(sys.argv[1]).convert('L')).astype(float); h,w=a.shape; print(a[h//4:3*h//4, w//4:3*w//4].std())", file], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return Number(r.stdout);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  const s = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), data], { encoding: "utf8" });
  if (s.status !== 0) throw new Error(s.stderr);

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  try {
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [data]);
    check(imp.imported > 0 && imp.failed === 0, "データを取り込めた", imp);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2000);
    for (let k = 0; k < 3; k++) {
      await v.locator("button[title='タイルに追加']").first().click();
      await v.waitForTimeout(1500);
    }
    check((await v.locator("[data-tile-id]").count()) === 4, "タイルを 4 枚開けた");

    for (const [rows, cols] of [[1, 1], [1, 2], [2, 2], [3, 1]]) {
      const name = `${rows}x${cols}`;
      console.log(`\n[${name}]`);
      await setLayout(v, name);
      const g = await measure(v);
      console.log(`  ${JSON.stringify(g)}`);
      const want = (g.seen - 16 - 8 * (rows - 1)) / rows;
      check(g.tiles.every((h) => Math.abs(h - want) <= 2), `${name}: 全タイルの高さが見える高さの 1/${rows}（${Math.round(want)}px）`, g.tiles);
      check(g.images.every((h) => h > 0), `${name}: 全タイルに画像の領域がある`, g.images);
      const overflow = rows * cols < 4;
      check(overflow ? g.all > g.seen + 50 : g.all <= g.seen + 1, `${name}: ${overflow ? "超えた分はスクロールになる" : "スクロールは出ない"}`, { all: g.all, seen: g.seen });
      if (g.images[3] > 20) {
        const std = await drawn(v, 3, `${name}-tile4`);
        check(std > 5, `${name}: 4 枚目まで画像が写る`, std);
      }
    }

    console.log("\n[auto]");
    await setLayout(v, "auto");
    const a = await measure(v);
    check(a.tiles.every((h) => h >= 359) && a.images.every((h) => h > 0), "行数が自動のときは 360px 以上（従来どおり）", a);
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();
