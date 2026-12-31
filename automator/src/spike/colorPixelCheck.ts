/*
 * 色の画素（4:2:2 の YBR、色の表を持つ PALETTE COLOR、読めない形式）を、実アプリの画面の色で真値と突き合わせる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/colorPixelCheck.ts [--only=名前,名前]
 *   画面: 2D の 4 象限の色。読めない形式は、画像を出さずに理由が出て、画像情報に注記が付くこと。
 *   出力  automator/.results/color-pixel-check/（results.json に実測値、撮影画像）
 *
 * 前提: backend jar・python（numpy・pydicom・imagecodecs）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "color-pixel-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";
const SYNTH = path.join(AUTOMATOR_ROOT, "src", "spike", "colorPixelSynth.py");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");

interface Case {
  name: string; dir: string; rows: number; columns: number; frames: number; expect: string; colors: number[][]; good?: boolean[];
}

const failures: string[] = [];
let passed = 0;
const unreached: string[] = [];
const measured: Record<string, Record<string, unknown>> = {};

function check(cond: boolean, name: string, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(`${name}: ${label}`);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${name}: ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

/** 要素のスクリーンショットから、要素内の点（CSS px）の 3x3 の平均の RGB。 */
async function colors(p: Page, png: Buffer, width: number, points: number[][]): Promise<number[][]> {
  return (await p.evaluate(`(async function(){
    var img=new Image(); img.src="data:image/png;base64,${png.toString("base64")}"; await img.decode();
    var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
    var x=c.getContext("2d"); x.drawImage(img,0,0); var k=img.width/${width};
    return ${JSON.stringify(points)}.map(function(q){
      var d=x.getImageData(Math.round(q[0]*k)-1,Math.round(q[1]*k)-1,3,3).data, s=[0,0,0];
      for(var i=0;i<d.length;i+=4){s[0]+=d[i];s[1]+=d[i+1];s[2]+=d[i+2];}
      return s.map(function(v){return Math.round(v/9);});
    });
  })()`)) as number[][];
}

async function openStudy(main: Page): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  await main.waitForTimeout(1_500);
}

/** 4 象限の中心（列, 行）。 */
const centers = (c: Case) => [
  [c.columns / 4, c.rows / 4], [(c.columns * 3) / 4, c.rows / 4],
  [c.columns / 4, (c.rows * 3) / 4], [(c.columns * 3) / 4, (c.rows * 3) / 4],
];

async function checkCase(driver: DesktopDriver, c: Case): Promise<void> {
  const v = await driver.waitForNewPage(() => driver.page.getByTestId("viewer2d-toolbar-button").click(), () => true);
  try {
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(5_000);
    await v.getByTestId("viewer-info-toggle").first().click();
    await v.waitForTimeout(500);
    const host = v.locator('[data-testid="viewer2d-canvas-host"]').first();
    const m = measured[c.name];
    m.loading = await v.getByText(/読み込み中|Loading/).count();
    m.error = await v.getByTestId("viewer2d-error").allInnerTexts();
    m.problem = await v.getByTestId("viewer2d-color-problem").allInnerTexts();
    m.note = await v.getByTestId("info-pixel-problem").allInnerTexts();
    await v.screenshot({ path: path.join(OUT, `${c.name}.png`) });

    const box = (await host.boundingBox())!;
    const sample = async () => {
      const canvas = host.locator("canvas").first();
      if ((await canvas.count()) === 0) return null;
      const b = (await canvas.boundingBox())!;
      const f = (await v.evaluate(`window.__graphyDebug.imagePixelsToCanvasFraction(${JSON.stringify(centers(c))})`).catch(() => null)) as
        { fx: number; fy: number }[] | null;
      if (!f?.length) return null;
      // 画面に重ねた理由の表示も含めて、利用者が見ている色を撮る
      const png = await host.locator("xpath=..").screenshot();
      return colors(v, png, box.width, f.map((q) => [q.fx * b.width, q.fy * b.height]));
    };
    const got = await sample();
    m.colors = got;

    if (c.expect === "mixed") {
      const scroll = async (dy: number) => {
        await host.hover({ force: true });
        await v.mouse.wheel(0, dy);
        await v.waitForTimeout(2_000);
      };
      const state = async (i: number, label: string) => {
        const problem = await v.getByTestId("viewer2d-color-problem").count();
        const error = await v.getByTestId("viewer2d-error").count();
        if (c.good![i]) {
          const now = await sample();
          const ok = !!now && now.every((g, k) => g.every((x, j) => Math.abs(x - c.colors[k][j]) <= 6));
          check(ok && problem === 0 && error === 0, c.name, `${label}: 画像が出る`, { now, problem, error });
        } else {
          const dark = await colors(v, await host.locator("xpath=..").screenshot(), box.width, [[box.width / 2 - 40, 40], [box.width / 2 + 40, 40]]);
          check(problem === 1 && error === 0 && dark.every((d) => d.every((x) => x <= 40)), c.name, `${label}: 理由が出て、前の画像が見えない`, { problem, error, dark });
        }
        await v.screenshot({ path: path.join(OUT, `${c.name}-${label}.png`) });
      };
      await state(0, "1枚目");
      await scroll(100);
      await state(1, "2枚目");
      await scroll(-100);
      await state(0, "戻る");
    } else if (c.expect === "color") {
      const ok = !!got && got.length === 4 && got.every((g, i) => g.every((x, k) => Math.abs(x - c.colors[i][k]) <= 6));
      check(ok, c.name, "4 象限の色", { got, want: c.colors, error: m.error });
      check((m.problem as string[]).length === 0 && (m.note as string[]).length === 0, c.name, "理由の表示が出ない", m.problem);
      if (c.frames > 1) {
        // 別のフレームでも同じ色
        await v.locator('[data-testid="viewer2d-canvas-host"]').first().hover();
        await v.mouse.wheel(0, 100);
        await v.waitForTimeout(1_500);
        const next = await sample();
        check(!!next && next.every((g, i) => g.every((x, k) => Math.abs(x - c.colors[i][k]) <= 6)), c.name, "次のフレームの色", next);
      }
    } else {
      check((m.problem as string[]).length === 1, c.name, "理由が画像の場所に出る", m.problem);
      check((m.note as string[]).length === 1, c.name, "画像情報に注記が付く", m.note);
      check((m.error as string[]).length === 0 && m.loading === 0, c.name, "一般の失敗表示や読み込み中が残らない", { error: m.error, loading: m.loading });
      const dark = await colors(v, await host.locator("xpath=..").screenshot(), box.width, [[20, 20], [box.width - 20, 20]]);
      check(dark.every((d) => d.every((x) => x <= 40)), c.name, "画素は出ていない", dark);
    }
  } finally {
    await v.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "data"), { recursive: true });
  const r = spawnSync(PY, ["-I", SYNTH, path.join(OUT, "data")], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const made = JSON.parse(r.stdout) as { cases: Case[]; unmade: Record<string, string> };
  for (const [n, why] of Object.entries(made.unmade)) unreached.push(`${n}: ${why}`);
  const driver = new DesktopDriver();
  await driver.start();
  try {
    for (const c of made.cases.filter((x) => !only || only.includes(x.name))) {
      console.log(`\n[${c.name}]`);
      measured[c.name] = {};
      try {
        await resetDb(driver.ports.http);
        const files = fs.readdirSync(c.dir).map((f) => path.join(c.dir, f));
        const imp = await importPaths(driver.ports.http, files);
        if (imp.imported !== files.length) throw new Error(`取り込めない: ${JSON.stringify(imp)}`);
        await openStudy(driver.page);
        await checkCase(driver, c);
      } catch (e) {
        check(false, c.name, "検査が最後まで進む", String(e).slice(0, 400));
      }
      fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(measured, null, 1));
    }
  } finally {
    await driver.stop().catch(() => {});
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  for (const u of unreached) console.log(`  未達 ${u}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
