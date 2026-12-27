/*
 * 表示状態（GSPS）を適用したときの画面の確認（実アプリ＋合成 DICOM）。
 *   - 1 枚表示と分割表示で、窓・SIGMOID・VOI LUT の表・反転・90 度・左右反転が、画面の明るさに式・表のとおり出る。
 *   - 画像を送っても保ち、「リセット」と別のシリーズで画像の指定に戻る。
 *   - DSA の表示中は線形にして、当てなかった理由を出す。
 *   - 保管庫の一覧画面（2D Viewer でない表示）からの適用。
 *   - タイルを 2 枚並べたときは、操作したタイルにだけ当たる。
 *
 * 実行:  cd automator && npx tsx src/spike/xaPresentationApplyCheck.ts
 *   ONLY=<区画,…>  reference・single・grid・tiles・dsa・main
 *   LOCALE=en      英語の画面で動かす（既定 ja）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const LOCALE = process.env.LOCALE === "en" ? "en" : "ja";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", LOCALE === "en" ? "xa-pr-apply-en" : "xa-pr-apply");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const DSA_NOTE = LOCALE === "en" ? "while DSA" : "DSA の表示中";
const RESET = LOCALE === "en" ? "Reset" : "リセット";
const { check, summary } = createChecker();

type Fn = (v: number) => number;
const linear = (c: number, w: number): Fn => (v) => Math.min(255, Math.max(0, (255 * (v - (c - w / 2))) / w));
const sigmoid = (c: number, w: number): Fn => (v) => 255 / (1 + Math.exp((-4 * (v - c)) / w));
const table: Fn = (v) => (255 * Math.round(4095 * (Math.min(255, Math.max(0, v)) / 255) ** 2)) / 4095;

interface Look {
  f: Fn;
  invert?: boolean;
  rotation?: number;
  flip?: boolean;
}
const IMAGE: Look = { f: linear(128, 256) };
const LOOKS: Record<string, Look> = {
  win: { f: linear(80, 100) },
  sig: { f: sigmoid(128, 64) },
  lut: { f: table },
  orient: { f: linear(128, 256), invert: true, rotation: 90, flip: true },
  rot: { f: linear(128, 256), rotation: 90 },
  flip: { f: linear(128, 256), flip: true },
  orient270: { f: linear(128, 256), rotation: 270, flip: true },
};

/** 画素の値（合成データと同じ: 列の番号。左上の 32×32 は 255）。 */
const valueAt = (col: number, row: number) => (col < 32 && row < 32 ? 255 : col);
/** 見る画素 [列, 行]。左上の目印と、上下・左右の区別がつく位置。 */
const SAMPLES: [number, number][] = [[16, 16], [240, 16], [16, 240], [70, 100], [100, 180], [128, 128], [170, 60], [200, 200]];

/** 画像の中心と 1 画素の大きさ（canvas の画素）。 */
interface Geometry { cx: number; cy: number; scale: number }

/** canvas の指定の行の明るさ（幅いっぱい）と大きさ。 */
const ROW = (selector: string, index: number) => `(() => {
  const c = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((c) => c.width > 100 && c.height > 100)[${index}];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  const d = ctx.getImageData(0, Math.floor(c.height / 2), c.width, 1).data;
  return { row: Array.from({ length: c.width }, (_, x) => d[x * 4]), width: c.width, height: c.height };
})()`;

const PIXELS = (selector: string, index: number, points: { x: number; y: number }[]) => `(() => {
  const c = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((c) => c.width > 100 && c.height > 100)[${index}];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  return ${JSON.stringify(points)}.map((p) => ctx.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data[0]);
})()`;

/** 画像の指定のままの表示（値 = 列）の中央の行から、幾何を求める。 */
async function geometryOf(v: Page, selector: string, index: number): Promise<Geometry> {
  const { row, width, height } = (await v.evaluate(ROW(selector, index))) as { row: number[]; width: number; height: number };
  // 明るさ = 列の値 × 255/256。画素の中心は画像の座標で 値 + 0.5。
  const pts = row.map((y, x) => ({ x: x + 0.5, v: (y * 256) / 255 + 0.5 })).filter((p) => p.v > 30 && p.v < 225);
  const n = pts.length;
  const mx = pts.reduce((s, p) => s + p.x, 0) / n;
  const mv = pts.reduce((s, p) => s + p.v, 0) / n;
  const a = pts.reduce((s, p) => s + (p.x - mx) * (p.v - mv), 0) / pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const cx = mx + (128 - mv) / a;
  if (Math.abs(cx - width / 2) > 3) throw new Error(`画像が中央にありません: ${cx} / ${width}`);
  return { cx, cy: height / 2, scale: 1 / a };
}

/** DICOM の約束（時計回りに回してから左右反転）で、画素が画面のどこに出るか。 */
function screenPoint(g: Geometry, look: Look, col: number, row: number): { x: number; y: number } {
  let x = col + 0.5 - 128;
  let y = row + 0.5 - 128;
  for (let r = 0; r < (look.rotation ?? 0); r += 90) [x, y] = [-y, x];
  if (look.flip) x = -x;
  return { x: g.cx + x * g.scale, y: g.cy + y * g.scale };
}

async function compare(v: Page, selector: string, index: number, g: Geometry, look: Look) {
  const got = (await v.evaluate(PIXELS(selector, index, SAMPLES.map(([c, r]) => screenPoint(g, look, c, r))))) as number[];
  const want = SAMPLES.map(([c, r]) => {
    const y = look.f(valueAt(c, r));
    return Math.round(look.invert ? 255 - y : y);
  });
  return { max: Math.max(...got.map((y, i) => Math.abs(y - want[i]))), got, want };
}

const SINGLE = '[data-testid="series-viewer-root"] canvas';
const CELLS = '[data-testid="grid-cell"] canvas';
/** 通常の GSPS（11.1）に必ず出る「DSA の設定は入っていません」だけなら true（当てられなかった項目は無い）。 */
const onlyPlainGsps = (note: string | null) => note === null || (note.includes("11.1") && !note.includes(" / "));

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "xaPresentationApplySynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const data = JSON.parse(gen.stdout) as { study: string; pr: Record<string, string> };

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 10 && imp.failed === 0, "合成データ 10 ファイルを取り込めた", imp);
    await page.evaluate(`localStorage.setItem('graphy.locale', '${LOCALE}')`);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const seriesRow = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `PRA-${name}-END` }).first();
    await seriesRow("XAA").waitFor({ state: "visible", timeout: 30_000 });

    const only = process.env.ONLY?.split(",");
    const run = async (name: string, body: () => Promise<void>) => {
      if (only && !only.includes(name)) return;
      console.log(`\n[${name}]`);
      try {
        await body();
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String((e as Error).stack ?? e).slice(0, 900));
        for (const [i, w] of driver.app.windows().entries()) await w.screenshot({ path: path.join(OUT_DIR, `fail-${name}-${i}.png`) }).catch(() => undefined);
      } finally {
        for (const w of driver.app.windows()) if (w !== page) await w.close().catch(() => undefined);
        await page.waitForTimeout(1000);
      }
    };

    const open2d = async (): Promise<Page> => {
      await seriesRow("XAB").click();
      await seriesRow("XAA").click();
      await page.waitForTimeout(800);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_500);
      return v;
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const badge = async (v: Page) => ((await v.getByTestId("status-voi-tone").count()) ? await v.getByTestId("status-voi-tone").first().textContent() : null);
    const voiRange = async (v: Page) => (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0].voiRange`)) as { lower: number; upper: number };
    /** 表示状態を画面の操作で当てる。戻り値はその行の「当てませんでした」の文（無ければ null）。 */
    const apply = async (v: Page, key: string): Promise<string | null> => {
      await v.getByTestId("xa-pr-open").click();
      const button = v.getByTestId(`xa-pr-apply-${data.pr[key]}`);
      await button.waitFor({ state: "visible", timeout: 30_000 });
      const item = v.getByTestId("xa-pr-item").filter({ has: button });
      const note = item.getByTestId("xa-pr-unapplied");
      const unapplied = (await note.count()) ? await note.textContent() : null;
      await button.click();
      await v.waitForTimeout(600);
      await v.getByTestId("xa-pr-close").click();
      await v.waitForTimeout(1_200);
      return unapplied;
    };
    const expect1 = async (v: Page, g: Geometry, look: Look, label: string) => {
      const r = await compare(v, SINGLE, 0, g, look);
      check(r.max <= 5, `${label}: 画面の明るさが期待と一致（最大差 ${r.max}）`, r);
    };
    const openWl = async (v: Page) => {
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-wl-adjust").click();
      await v.getByTestId("wl-adjust-tone").waitFor({ state: "visible", timeout: 10_000 });
    };
    const reset = async (v: Page) => {
      await openWl(v);
      await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: RESET, exact: true }).click();
      await v.waitForTimeout(1_000);
      await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: LOCALE === "en" ? "Close" : "閉じる", exact: true }).click();
    };
    const wheel = async (v: Page) => {
      const b = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
      await v.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(1500);
    };
    const toneBadges: Record<string, string | null> = { win: null, sig: "SIGMOID", lut: "VOI LUT", orient: null, rot: null, flip: null, orient270: null };

    // 表の画面の描き方の基準: 同じ表を画像の VOI LUT として持つシリーズ B を、「階調」欄で選んで表示した明るさ。
    // 描画は表を色の節点にして引くので、式との差が出る。表示状態で当てた表は、この基準と一致すればよい。
    let tableByImage: number[] = [];
    await run("reference", async () => {
      await seriesRow("XAA").click();
      await seriesRow("XAB").click();
      await page.waitForTimeout(800);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_500);
      const g = await geometryOf(v, SINGLE, 0);
      await openWl(v);
      await v.getByTestId("wl-adjust-tone").selectOption("voilut");
      await v.waitForTimeout(1_000);
      const r = await compare(v, SINGLE, 0, g, LOOKS.lut);
      tableByImage = r.got;
      console.log(`  画像の VOI LUT の表示: ${JSON.stringify(r)}`);
      check(r.max <= 8, `基準: 画像の VOI LUT が表の値に近い（最大差 ${r.max}）`, r);
    });
    // 一覧画面は canvas の大きさが基準と違い、表の傾きの急な所で 1 画素の位置の差が出る。
    const sameAsImageTable = async (v: Page, g: Geometry, label: string, within = 1) => {
      const r = await compare(v, SINGLE, 0, g, LOOKS.lut);
      const diff = Math.max(...r.got.map((y, i) => Math.abs(y - tableByImage[i])));
      check(tableByImage.length > 0 && diff <= within, `${label}: 画像の VOI LUT と同じ明るさ（最大差 ${diff}）`, { got: r.got, image: tableByImage });
    };

    await run("single", async () => {
      const v = await open2d();
      const g = await geometryOf(v, SINGLE, 0);
      console.log("  geometry", g);
      await expect1(v, g, IMAGE, "開いた直後（画像の指定）");

      for (const key of ["win", "sig", "lut", "orient", "rot", "flip", "orient270"]) {
        const note = await apply(v, key);
        await shot(v, `single-${key}`);
        check(onlyPlainGsps(note), `${key}: 当てられなかった項目が無い`, note);
        if (key === "lut") await sameAsImageTable(v, g, "lut を適用");
        else await expect1(v, g, LOOKS[key], `${key} を適用`);
        check((await badge(v)) === toneBadges[key], `${key}: 札`, await badge(v));
        await wheel(v);
        if (key === "lut") await sameAsImageTable(v, g, "lut: 画像を送っても保つ");
        else await expect1(v, g, LOOKS[key], `${key}: 画像を送っても保つ`);
        if (key === "orient") {
          await apply(v, key);
          await expect1(v, g, LOOKS[key], "orient を 2 回当てても反転・回転は戻らない");
          // 向きと反転は、次の表示状態（回転 0・反転なし）で戻る。
          await apply(v, "win");
          await expect1(v, g, LOOKS.win, "orient の後に win を当てると向き・反転も戻る");
        }
      }

      await apply(v, "lut");
      await v.getByTestId("toolbar-invert").click();
      await v.waitForTimeout(800);
      {
        const r = await compare(v, SINGLE, 0, g, { f: table, invert: true });
        const diff = Math.max(...r.got.map((y, i) => Math.abs(y - (255 - tableByImage[i]))));
        check(diff <= 1, `表の表示中に反転: 画像の VOI LUT の反転と同じ（最大差 ${diff}）`, r);
      }
      await v.getByTestId("toolbar-invert").click();
      await v.waitForTimeout(800);
      await reset(v);
      await expect1(v, g, IMAGE, "表の後のリセットで画像の指定に戻る");
      check((await badge(v)) === null, "リセットで札が消える", await badge(v));

      await apply(v, "sig");
      await openWl(v);
      await v.getByTestId("wl-adjust-tone").selectOption("linear");
      await v.waitForTimeout(800);
      await expect1(v, g, { f: linear(128, 64) }, "SIGMOID の適用後に欄で線形");
      await v.getByTestId("wl-adjust-tone").selectOption("dicom");
      await v.waitForTimeout(800);
      await expect1(v, g, LOOKS.sig, "欄の「DICOM の指定」は適用した表示状態の指定");
      await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: RESET, exact: true }).click();
      await v.waitForTimeout(1_000);
      await expect1(v, g, IMAGE, "SIGMOID の後のリセットで画像の指定に戻る");
      await shot(v, "single-reset");
    });

    await run("grid", async () => {
      const v = await open2d();
      await v.getByTestId("grid-columns-select").selectOption("4");
      await v.getByTestId("grid-cell").first().waitFor({ state: "visible", timeout: 30_000 });
      await v.waitForTimeout(3_500);
      const cells = await v.getByTestId("grid-cell").count();
      check(cells === 8, "分割表示で 8 コマ", cells);
      const geoms: Geometry[] = [];
      for (let i = 0; i < 4; i++) geoms.push(await geometryOf(v, CELLS, i));
      for (const key of ["win", "sig", "lut", "orient"]) {
        const note = await apply(v, key);
        check(onlyPlainGsps(note), `grid ${key}: 当てられなかった項目が無い`, note);
        await shot(v, `grid-${key}`);
        for (let i = 0; i < 4; i++) {
          const r = await compare(v, CELLS, i, geoms[i], LOOKS[key]);
          // 分割表示のコマは小さく、表の傾きの急な所は式との差が広がる（基準の 1 枚表示との比は single で見ている）。
          check(r.max <= (key === "lut" ? 12 : 8), `grid ${key}: コマ ${i + 1} の明るさが期待と一致（最大差 ${r.max}）`, r);
        }
      }
    });

    await run("tiles", async () => {
      const v = await open2d();
      const item = v.locator("div[draggable=true]").filter({ hasText: "PRA-XAB-END" }).last();
      await item.getByRole("button", { name: "＋" }).or(item.getByRole("button", { name: "+" })).first().click();
      await v.waitForTimeout(4_000);
      check((await v.getByTestId("series-viewer-root").count()) === 2, "タイルを 2 枚並べた");
      const g0 = await geometryOf(v, SINGLE, 0);
      const g1 = await geometryOf(v, SINGLE, 1);
      const note = await (async () => {
        await v.getByTestId("series-viewer-root").first().getByTestId("xa-pr-open").click();
        const button = v.getByTestId(`xa-pr-apply-${data.pr.sig}`);
        await button.waitFor({ state: "visible", timeout: 30_000 });
        await button.click();
        await v.waitForTimeout(600);
        await v.getByTestId("xa-pr-close").click();
        await v.waitForTimeout(1_200);
        return null;
      })();
      void note;
      await shot(v, "tiles-sig");
      const a = await compare(v, SINGLE, 0, g0, LOOKS.sig);
      const b = await compare(v, SINGLE, 1, g1, IMAGE);
      check(a.max <= 6, `2 タイル: 操作したタイルに当たる（最大差 ${a.max}）`, a);
      check(b.max <= 6, `2 タイル: もう一方は変わらない（最大差 ${b.max}）`, b);
    });

    await run("dsa", async () => {
      const v = await open2d();
      await v.getByTestId("dsa-check").click();
      await v.getByTestId("dsa-mask").waitFor({ state: "visible", timeout: 120_000 });
      await v.waitForTimeout(2_000);
      for (const key of ["sig", "lut"]) {
        const note = await apply(v, key);
        await shot(v, `dsa-${key}`);
        check(!!note && note.includes(DSA_NOTE), `DSA 中の ${key}: 当てなかった理由を出す`, note);
        check((await badge(v)) === null, `DSA 中の ${key}: 線形のまま（札なし）`, await badge(v));
      }
      const r = await voiRange(v);
      check(Math.abs(r.lower - 96) < 1e-6 && Math.abs(r.upper - 160) < 1e-6, "DSA 中は SIGMOID の窓 128/64 を線形で当てる（表は当てない）", r);
      // DSA を切ると、当てた表が出る（指定は保っている）。
      await v.getByTestId("dsa-check").click();
      await v.waitForTimeout(2_500);
      check((await badge(v)) === "VOI LUT", "DSA を切ると表の指定が出る", await badge(v));

      // マスクを持つ表示状態: DSA を張ってから当てる。
      await reset(v);
      const note = await apply(v, "mask");
      await v.getByTestId("dsa-mask").waitFor({ state: "visible", timeout: 120_000 });
      await v.waitForTimeout(3_000);
      await shot(v, "dsa-mask");
      check(!!note && note.includes(DSA_NOTE), "マスク＋SIGMOID: 当てなかった理由を出す", note);
      check((await badge(v)) === null, "マスク＋SIGMOID: 線形（札なし）", await badge(v));
      const m = await voiRange(v);
      check(Math.abs(m.lower - 96) < 1e-6 && Math.abs(m.upper - 160) < 1e-6, "マスク＋SIGMOID: DSA の表示に窓 128/64 が当たる", m);
      // DSA の合成は窓の下が白で描かれる（描画の向き）。反転が当たっていれば中央は黒で、反転を 1 回押すと白になる。
      const centre = async () => (await v.evaluate(`(() => { const c = [...document.querySelectorAll(${JSON.stringify(SINGLE)})].filter((c) => c.width > 100 && c.height > 100)[0];
        const o = document.createElement("canvas"); o.width = c.width; o.height = c.height; const x = o.getContext("2d"); x.drawImage(c, 0, 0);
        return x.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[0]; })()`)) as number;
      const inverted = await centre();
      await v.getByTestId("toolbar-invert").click();
      await v.waitForTimeout(800);
      const released = await centre();
      check(inverted < 5 && released > 250, "マスク＋反転: DSA の表示に反転が当たっている", [inverted, released]);
    });

    await run("main", async () => {
      await seriesRow("XAB").click();
      await seriesRow("XAA").click();
      await page.getByTestId("viewer2d-canvas-host").waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForTimeout(3_000);
      // 下の表示欄を広げる（既定の高さでは画像が 60 px ほどしかなく、明るさを照合できない）。
      const handle = (await page.getByRole("button", { name: /プレビュー|preview/i }).first().boundingBox())!;
      await page.mouse.move(800, handle.y - 6);
      await page.mouse.down();
      await page.mouse.move(800, 140, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(1_500);
      await shot(page, "main-open");
      const g = await geometryOf(page, SINGLE, 0);
      await expect1(page, g, IMAGE, "一覧画面: 開いた直後");
      if (!(await page.getByTestId("xa-pr-open").isVisible())) await page.getByTestId("series-controls-toggle").click();
      await apply(page, "lut");
      await shot(page, "main-lut");
      await sameAsImageTable(page, g, "一覧画面: 表を適用", 3);
      await seriesRow("XAB").click();
      await page.waitForTimeout(2_500);
      await expect1(page, g, IMAGE, "別のシリーズは画像の指定");
      await seriesRow("XAA").click();
      await page.waitForTimeout(2_500);
      await expect1(page, g, IMAGE, "別のシリーズから戻ると画像の指定");
    });
  } finally {
    await driver.stop();
  }
  if (summary()) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
