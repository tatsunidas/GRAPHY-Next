/*
 * 画素の間隔が無いシリーズを、断面の画面で開くときの確認（入力の窓・帯・保存・拒否）の実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/missingSpacingCheck.ts
 * 前提:  backend jar、frontend の npm ci、python3（numpy・pydicom）。
 *
 * 合成データ（missingSpacingSynth.py）: 横 160×縦 64 画素、明るい四角は横 80×縦 20 画素。
 * 横 0.5・縦 2.0 mm を入れると 40×40 mm の正方形に見える（1 mm を当てると 4:1）。
 * 判定は、画面の canvas の明るい領域の縦横比と、MPR のプローブの X/Y/Z と画素番号の対応。
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "missing-spacing-check");
const { check, summary } = createChecker();
const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const driver = new WebDriver(
  { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18490), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18491), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18493) },
  { viewport: { width: 1500, height: 900 }, locale: "ja-JP" },
);
const api = (p: string) => `http://localhost:${driver.ports.http}/api${p}`;
const json = async (p: string): Promise<any> => {
  const res = await fetch(api(p));
  if (!res.ok) throw new Error(`${res.status} ${p}`);
  return res.json();
};
const manualKeys = async () => Object.entries((await json("/settings")) as Record<string, string>).filter(([k]) => k.startsWith("spacing.manual."));

const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT, `${name}.png`) });

let main: Page;

async function selectSeries(desc: string): Promise<void> {
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]', { hasText: desc }).first().click({ timeout: 20_000 });
  await main.waitForTimeout(800);
}

async function watch(p: Page): Promise<Page> {
  p.on("pageerror", (e) => console.log("  [pageerror]", e.message));
  await p.setViewportSize({ width: 1500, height: 900 });
  return p;
}

async function openFromMain(desc: string, button: string): Promise<Page> {
  await selectSeries(desc);
  return watch(await driver.waitForNewPage(() => main.getByTestId(button).click(), () => true));
}

/** メインの一覧にボタンの無い画面（Curved MPR・仮想内視鏡）は、開く側と同じ受け渡しを書いて開く。 */
async function openByContext(desc: string, hash: string, key: string): Promise<Page> {
  await selectSeries(desc);
  const study = (await json("/studies"))[0];
  const series = (await json(`/studies/${study.studyInstanceUid}/series`)).find((s: any) => s.seriesDescription === desc);
  await main.evaluate(([k, v]) => localStorage.setItem(k, v), [key, JSON.stringify({ study, series, ts: Date.now() })] as const);
  return watch(await driver.waitForNewPage(() => main.evaluate((h) => { window.open(`${location.pathname}#${h}`, `graphy-${h}`); }, hash), () => true));
}

/** canvas の明るい（白に近い）領域の外接矩形。 */
async function brightBox(p: Page, selector: string): Promise<{ w: number; h: number; ratio: number } | null> {
  return p.evaluate((sel) => {
    const c = document.querySelector(sel) as HTMLCanvasElement | null;
    if (!c) return null;
    const copy = document.createElement("canvas");
    copy.width = c.width;
    copy.height = c.height;
    const g = copy.getContext("2d")!;
    g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, copy.width, copy.height).data;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < copy.height; y++) {
      for (let x = 0; x < copy.width; x++) {
        const i = (y * copy.width + x) * 4;
        if (d[i] > 180 && d[i + 1] > 180 && d[i + 2] > 180) {
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
      }
    }
    if (x1 < 0) return null;
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    return { w, h, ratio: w / h };
  }, selector);
}

const MPR_CANVAS = '[data-testid="mpr-viewport"] canvas';

async function waitMprReady(p: Page): Promise<void> {
  await p.getByTestId("mpr-readout").waitFor({ timeout: 60_000 });
  await p.waitForTimeout(2_500);
}

/** 軸位の面の 2 点でプローブを読み、world の X/Y/Z と画素番号の対応から間隔を確かめる。 */
async function checkProbe(p: Page, label: string, col: number, row: number): Promise<void> {
  const box = (await p.getByTestId("mpr-viewport").first().boundingBox())!;
  const read = async (fx: number, fy: number) => {
    await p.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
    await p.waitForTimeout(500);
    const text = (await p.getByTestId("mpr-readout").innerText()).replace(/\s+/g, " ");
    const w = /X ?(-?[\d.]+) ?Y ?(-?[\d.]+) ?Z ?(-?[\d.]+)/.exec(text);
    const v = /(\d+),(\d+),(\d+)/.exec(text);
    if (!w || !v) throw new Error(`probe not readable: ${text}`);
    return { text, world: [Number(w[1]), Number(w[2]), Number(w[3])], ijk: [Number(v[1]), Number(v[2]), Number(v[3])] };
  };
  for (const [fx, fy] of [[0.42, 0.45], [0.6, 0.57]]) {
    const r = await read(fx, fy);
    const expected = [r.ijk[0] * col, r.ijk[1] * row, r.ijk[2] * 3];
    // 画素番号は丸めた値なので、許すのは半画素（と表示の丸め 0.05 mm）。
    const tol = [col / 2, row / 2, 1.5].map((x) => x + 0.06);
    console.log(`    probe: ${r.text}`);
    check(expected.every((e, a) => Math.abs(r.world[a] - e) <= tol[a]), `${label}: X/Y/Z が画素番号×(${col}, ${row}, 3) mm と合う`, { world: r.world, ijk: r.ijk, expected });
  }
}

const banner = async (p: Page) => (await p.getByTestId("manual-spacing-text").allInnerTexts()).join(" | ");
const dialogCount = (p: Page) => p.getByTestId("spacing-dialog").count();

/** 窓が出ることを確かめ、やめると理由が出ることを見る。 */
async function cancelCheck(p: Page, label: string, name: string): Promise<void> {
  await p.getByTestId("spacing-dialog").waitFor({ timeout: 60_000 });
  await p.getByTestId("spacing-cancel").click();
  await p.getByText("画素の間隔（mm）が入力されていないため", { exact: false }).first().waitFor({ timeout: 20_000 });
  await p.waitForTimeout(500);
  await shot(p, name);
  check(true, `${label}: 窓が出て、やめると理由が出る`);
  check((await manualKeys()).length === 1, `${label}: やめたら保存は増えない`, await manualKeys());
}

async function main_(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const data = path.join(OUT, "data");
  execFileSync("python3", [path.join(AUTOMATOR_ROOT, "src", "spike", "missingSpacingSynth.py"), data]);
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    const imported = await importPaths(driver.ports.http, [data]);
    check(imported.failed === 0 && imported.imported === 66, "取り込み 66 件", imported);
    main = driver.page;

    console.log("A: 間隔なし → MPR");
    let v = await openFromMain("A_nospacing", "mpr-toolbar-button");
    await v.getByTestId("spacing-dialog").waitFor({ timeout: 60_000 });
    await shot(v, "01-dialog");
    const col = v.getByTestId("spacing-col"), row = v.getByTestId("spacing-row"), open = v.getByTestId("spacing-open");
    check((await col.inputValue()) === "" && (await row.inputValue()) === "", "欄は空");
    check(await open.isDisabled(), "空では「開く」が押せない");
    check((await v.getByTestId("spacing-slice").innerText()) === "3.00", "スライス間隔は位置の情報から 3.00");
    await col.fill("0.5");
    check(await open.isDisabled(), "片方だけでは押せない");
    await row.fill("0");
    check(await open.isDisabled(), "0 では押せない");
    await row.fill("2.0");
    check(await open.isEnabled(), "両方が正の数なら押せる");
    await shot(v, "02-dialog-filled");
    await open.click();
    await waitMprReady(v);
    await shot(v, "03-mpr-manual");
    check((await banner(v)) === "寸法は手入力（横 0.50・縦 2.00・間隔 3.00 mm）", "帯の文", await banner(v));
    let b = await brightBox(v, MPR_CANVAS);
    check(!!b && Math.abs(b.ratio - 1) < 0.05, "軸位の四角が正方形（40×40 mm）", b);
    await checkProbe(v, "MPR", 0.5, 2);
    const saved = await manualKeys();
    check(saved.length === 1 && /"row":2,"col":0.5/.test(saved[0][1]), "設定に 1 件保存", saved);
    await v.close();

    console.log("B: 間隔あり（対照）");
    v = await openFromMain("B_spacing", "mpr-toolbar-button");
    await waitMprReady(v);
    await shot(v, "04-mpr-control");
    check((await dialogCount(v)) === 0, "窓は出ない");
    check((await v.getByTestId("manual-spacing-banner").count()) === 0, "帯は出ない");
    b = await brightBox(v, MPR_CANVAS);
    check(!!b && Math.abs(b.ratio - 1) < 0.05, "対照も正方形", b);
    await checkProbe(v, "対照", 0.5, 2);
    await v.close();

    console.log("A: 開き直し・直す…");
    v = await openFromMain("A_nospacing", "mpr-toolbar-button");
    await waitMprReady(v);
    check((await dialogCount(v)) === 0, "保存があれば聞かない");
    check((await banner(v)).includes("縦 2.00"), "帯は出る", await banner(v));
    await v.getByTestId("manual-spacing-fix").click();
    await v.getByTestId("spacing-dialog").waitFor();
    check((await v.getByTestId("spacing-col").inputValue()) === "0.50" && (await v.getByTestId("spacing-row").inputValue()) === "2.00", "直すときは今の値が入る");
    await shot(v, "05-fix-dialog");
    await v.getByTestId("spacing-row").fill("1.0");
    await Promise.all([v.waitForEvent("load"), v.getByTestId("spacing-open").click()]);
    await waitMprReady(v);
    await shot(v, "06-mpr-fixed-row1");
    check((await banner(v)).includes("縦 1.00"), "直した値の帯", await banner(v));
    b = await brightBox(v, MPR_CANVAS);
    check(!!b && Math.abs(b.ratio - 2) < 0.12, "縦 1.0 にすると四角は 2:1", b);
    await checkProbe(v, "直したあと", 0.5, 1);
    await v.getByTestId("manual-spacing-fix").click();
    await v.getByTestId("spacing-row").fill("2");
    await Promise.all([v.waitForEvent("load"), v.getByTestId("spacing-open").click()]);
    await waitMprReady(v);
    check((await banner(v)).includes("縦 2.00"), "元の値に戻せる", await banner(v));
    await v.close();

    console.log("A: Slicer・3D・仮想内視鏡・Curved MPR は保存した値を使う");
    v = await openFromMain("A_nospacing", "slicer-toolbar-button");
    await v.getByTestId("slicer-panel-axial").waitFor({ timeout: 60_000 });
    await v.waitForTimeout(3_000);
    await shot(v, "07-slicer");
    check((await dialogCount(v)) === 0 && (await banner(v)).includes("縦 2.00"), "Slicer: 聞かずに帯", await banner(v));
    b = await brightBox(v, '[data-testid="slicer-panel-axial"] canvas');
    check(!!b && Math.abs(b.ratio - 1) < 0.08, "Slicer の軸位も正方形", b);
    await v.close();
    v = await openFromMain("A_nospacing", "viewer3d-toolbar-button");
    await v.getByTestId("manual-spacing-banner").waitFor({ timeout: 60_000 });
    await v.waitForTimeout(6_000);
    await shot(v, "08-viewer3d");
    check((await dialogCount(v)) === 0 && (await banner(v)).includes("縦 2.00"), "3D: 聞かずに帯", await banner(v));
    await v.close();
    v = await openByContext("A_nospacing", "virtualendo", "graphy-virtualendo-ctx");
    await v.getByTestId("manual-spacing-banner").waitFor({ timeout: 60_000 });
    await v.waitForTimeout(4_000);
    await shot(v, "09-virtualendo");
    check((await dialogCount(v)) === 0, "仮想内視鏡: 聞かずに帯", await banner(v));
    await v.close();
    v = await openByContext("A_nospacing", "curvedmpr", "graphy-curvedmpr-ctx");
    await v.getByTestId("manual-spacing-banner").waitFor({ timeout: 60_000 });
    await v.waitForTimeout(4_000);
    await shot(v, "10-curvedmpr");
    check((await dialogCount(v)) === 0, "Curved MPR: 聞かずに帯", await banner(v));
    const REF = '[data-testid="curvedmpr-reference"]';
    const ref = await brightBox(v, REF);
    check(!!ref && Math.abs(ref.ratio - 1) < 0.03, "Curved MPR: 参照断面の 40×40 mm が正方形", JSON.stringify(ref));
    // 物体の中で、幅・高さの 10% と 90% の位置にマウスを置くと、読みの差は 32 mm になる。
    const rect = (await v.locator(REF).boundingBox())!;
    const edges = await v.evaluate((sel) => {
      const c = document.querySelector(sel) as HTMLCanvasElement;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        if (d[(y * c.width + x) * 4] > 180) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      }
      return { x0, y0, x1, y1 };
    }, REF);
    const readAt = async (fx: number, fy: number): Promise<number[]> => {
      await v.mouse.move(rect.x + edges.x0 + (edges.x1 - edges.x0) * fx, rect.y + edges.y0 + (edges.y1 - edges.y0) * fy);
      await v.waitForTimeout(300);
      const m = (await v.locator("body").innerText()).match(/@ \(([-\d.]+), ([-\d.]+), ([-\d.]+)\) mm/);
      return m ? m.slice(1, 4).map(Number) : [NaN, NaN, NaN];
    };
    const lo = await readAt(0.1, 0.1), hi = await readAt(0.9, 0.9);
    check(Math.abs(hi[0] - lo[0] - 32) < 1.5 && Math.abs(hi[1] - lo[1] - 32) < 2.5, "Curved MPR: マウス位置の mm が形と一致", `${lo} → ${hi}`);
    await v.close();

    console.log("E: 保存の無いシリーズ。2D は今までどおり、各画面は聞き、やめると理由");
    v = await openFromMain("E_nospacing2", "viewer2d-toolbar-button");
    await v.getByTestId("series-viewer-root").first().waitFor({ timeout: 30_000 });
    await v.waitForTimeout(3_000);
    await shot(v, "11-viewer2d");
    check((await dialogCount(v)) === 0 && (await v.getByTestId("manual-spacing-banner").count()) === 0, "2D は窓も帯も出ない");
    await v.getByRole("button", { name: "冠状", exact: true }).click();
    const refused = v.getByText("この向き切替では断面を作れません", { exact: false }).first();
    await refused.waitFor({ timeout: 30_000 }).catch(() => undefined);
    await shot(v, "11b-viewer2d-reformat");
    check((await refused.count()) > 0 && (await dialogCount(v)) === 0, "2D の向き切替は、聞かずに理由を出す");
    await v.close();
    for (const [name, button] of [["mpr", "mpr-toolbar-button"], ["slicer", "slicer-toolbar-button"], ["viewer3d", "viewer3d-toolbar-button"]]) {
      v = await openFromMain("E_nospacing2", button);
      await cancelCheck(v, name, `12-cancel-${name}`);
      await v.close();
    }
    for (const name of ["virtualendo", "curvedmpr"]) {
      v = await openByContext("E_nospacing2", name, `graphy-${name}-ctx`);
      await cancelCheck(v, name, `12-cancel-${name}`);
      await v.close();
    }

    console.log("E: 位置合わせと同じ読み込み経路（2D の再サンプル）");
    v = await openFromMain("E_nospacing2", "viewer2d-toolbar-button");
    await v.getByTestId("series-viewer-root").first().waitFor({ timeout: 30_000 });
    await v.waitForTimeout(3_000);
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-resample").click();
    await v.getByTestId("spacing-dialog").waitFor({ timeout: 60_000 });
    await shot(v, "13-resample-dialog");
    await v.getByTestId("spacing-col").fill("0.5");
    await v.getByTestId("spacing-row").fill("2");
    await v.getByTestId("spacing-open").click();
    await v.getByTestId("resample-count").waitFor({ timeout: 30_000 });
    await v.waitForTimeout(1_000);
    await shot(v, "14-resample-open");
    const source = await v.getByTestId("resample-source").innerText();
    console.log(`    resample source: ${source}`);
    check(/0\.50?\b/.test(source) && /2(\.0+)?\b/.test(source), "再サンプルの元の格子に入力した間隔が出る", source);
    check((await manualKeys()).length === 2, "E の値も保存", await manualKeys());
    await v.close();

    console.log("C: 位置の情報なし／D: 動画");
    for (const [desc, text, name] of [["C_noposition", "位置と向きの情報が書かれていない", "15-noposition"], ["D_video", "動画は MPR で表示できません", "16-video"]]) {
      v = await openFromMain(desc, "mpr-toolbar-button");
      await v.getByText(text, { exact: false }).first().waitFor({ timeout: 40_000 }).catch(() => undefined);
      await shot(v, name);
      check((await v.getByText(text, { exact: false }).count()) > 0, `${desc}: 理由を出す`);
      check((await dialogCount(v)) === 0, `${desc}: 聞かない`);
      await v.close();
    }

    await resetDb(driver.ports.http);
    check((await manualKeys()).length === 0, "automator の reset で手入力の値が消える", await manualKeys());
  } finally {
    await driver.stop();
  }
  process.exit(summary() === 0 ? 0 : 1);
}

void main_();
