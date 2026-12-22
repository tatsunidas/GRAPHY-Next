/*
 * メイン画面と 2D ビューアのツールバーのカスタマイズの実アプリ検査。
 *
 * 右クリックと表示メニューから窓を開き、隠す・並べ替える。画面のボタンの順序を読み、隠した機能をメニューから実行し、
 * 再読込とアプリの再起動のあとも同じであること、「既定に戻す」で最初の並びになることを見る。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 590 npx tsx src/spike/toolbarCustomizeCheck.ts
 * 2D では、隠した道具をメニューから選んで実際に効くこと、並べ替えたボタンが効くこと、窓を開き直しても残ること、
 * 狭い幅で「⋯」に入る順が並びに従うことも見る。
 * 前提: backend jar、python3（pydicom・numpy）。データは合成。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "toolbar-customize");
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
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

// 利用者の設定はユーザーデータに残るので、この検査専用の場所を使う
// Electron の起動の接続がまれに時間切れになるので、片付けてから 1 回だけやり直す
const launch = async () => {
  const make = () => new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  let d = make();
  try {
    await d.start();
  } catch (e) {
    console.log(`  （起動に失敗したのでやり直す: ${String(e).split("\n")[0]}）`);
    await d.stop();
    d = make();
    await d.start();
  }
  await d.page.getByTestId("main-toolbar").waitFor({ state: "visible", timeout: 60_000 });
  return d;
};
const titles = (d: DesktopDriver) => d.page.getByTestId("main-toolbar").locator("button").evaluateAll((bs) => bs.map((b) => (b as { title: string }).title));
const ready = async (d: DesktopDriver) => {
  await d.page.reload({ waitUntil: "domcontentloaded" });
  await d.page.getByTestId("main-toolbar").waitFor({ state: "visible", timeout: 60_000 });
  await d.page.waitForTimeout(1500);
};

type Page = DesktopDriver["page"];

/** 2D の上のバーのボタン（testid か title）を左から。「⋯」に送られて見えないものは含めない。 */
const bar2d = (v: Page) =>
  v.evaluate(`[...document.querySelector('[data-testid="viewer2d-toolbar"]').firstElementChild.children]
    .map((w) => w.firstElementChild || w)
    .filter((e) => (e.tagName === "BUTTON" || e.tagName === "SELECT") && !e.dataset.overflowMore && getComputedStyle(e).visibility === "visible")
    .filter((e) => e.dataset.testid !== "viewer2d-toolbar-more")
    .map((e) => e.dataset.testid || e.title)`) as Promise<string[]>;

/** 表示中の画像の画素（赤の値）。 */
const pixels = (v: Page) =>
  v.evaluate(`(() => {
    const c = document.querySelector('[data-testid="series-viewer-root"] canvas');
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const out = [];
    for (let i = 0; i < d.length; i += 4) out.push(d[i]);
    return out;
  })()`) as Promise<number[]>;

/** 変わった画素の数と、そのうち前後の和が 255（白黒反転）になっている割合。 */
const inversion = (a: number[], b: number[]) => {
  let changed = 0;
  let inverted = 0;
  a.forEach((x, i) => {
    if (Math.abs(x - b[i]) <= 4) return;
    changed++;
    if (Math.abs(x + b[i] - 255) <= 4) inverted++;
  });
  return { changed, ratio: changed ? inverted / changed : 0 };
};

async function check2d(d: DesktopDriver): Promise<void> {
  const data = path.join(OUT, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "printKeySynth.py"), data], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  await resetDb(d.ports.http);
  await importPaths(d.ports.http, [path.join(data, "a")]);

  const m = d.page;
  await ready(d);
  await m.getByTestId("search-patientid-input").fill("KEYA");
  await m.getByTestId("search-allperiod-chip").click();
  await m.getByTestId("search-submit-button").click();
  await m.waitForTimeout(2500);
  await m.locator('[data-testid^="study-row-"]').first().click();
  await m.waitForTimeout(1000);
  await m.locator('[data-testid^="series-row-"]').first().click();
  await m.waitForTimeout(2000);

  const open = async () => {
    const v = await d.waitForNewPage(() => m.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await resize(1500);
    await v.waitForTimeout(3000);
    return v;
  };
  const resize = (width: number) =>
    d.app.evaluate(({ BrowserWindow }, w) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.getURL().includes("2dviewer")) continue;
        // 開発版は開発者ツールが窓の中に開き、バーの幅が足りなくなる
        win.webContents.closeDevTools();
        win.unmaximize();
        win.setMinimumSize(300, 300);
        win.setBounds({ x: 0, y: 0, width: w, height: 950 });
      }
    }, width);

  let v = await open();
  const def = await bar2d(v);
  check(def.length === 19 && def.includes("toolbar-tool-zoom") && def.indexOf("toolbar-fit") < def.indexOf("toolbar-reset"), "2D: 最初の並び（19 項目）", def);

  const dialog = v.getByTestId("toolbar-customize-dialog");
  await v.getByTestId("toolbar-invert").click({ button: "right" });
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  check(true, "2D: 右クリックで窓が開く");
  for (const id of ["zoom", "layout", "syncOn"]) await v.getByTestId(`toolbar-custom-show-${id}`).uncheck();
  await v.getByTestId("toolbar-custom-up-reset").click();
  await v.screenshot({ path: path.join(OUT, "dialog-2d.png") });
  await v.getByTestId("toolbar-custom-close").click();
  const custom = await bar2d(v);
  check(custom.length === 16 && !custom.includes("toolbar-tool-zoom") && custom.indexOf("toolbar-reset") < custom.indexOf("toolbar-fit"), "2D: 外した 3 つが消え、順序が変わる", custom);
  await v.screenshot({ path: path.join(OUT, "toolbar-2d.png") });

  const before = await pixels(v);
  await v.getByTestId("toolbar-invert").click();
  await v.waitForTimeout(800);
  const inv = inversion(before, await pixels(v));
  check(inv.changed > 1000 && inv.ratio > 0.95, "2D: 反転ボタンで画像が白黒反転する", inv);

  const zoomText = async () => (await v.getByTestId("status-zoom").first().innerText()).trim();
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-tool-zoom").click();
  const z0 = await zoomText();
  const box = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await v.mouse.move(x, y);
  await v.mouse.down();
  await v.mouse.move(x, y + 120, { steps: 8 });
  await v.mouse.up();
  await v.waitForTimeout(800);
  check((await zoomText()) !== z0, "2D: 隠した拡大の道具をメニューから選ぶと左ドラッグで倍率が変わる", { z0, z1: await zoomText() });

  await v.getByTestId("viewer2d-menu-view").click();
  await v.getByTestId("menu-item-toolbar-custom").click();
  check(await dialog.isVisible(), "2D: 表示メニューから窓が開く");
  await v.getByTestId("toolbar-custom-close").click();

  await v.close();
  await m.waitForTimeout(1500);
  v = await open();
  check(same(await bar2d(v), custom), "2D: 窓を開き直しても同じ", await bar2d(v));

  await resize(560);
  await v.waitForTimeout(2000);
  const narrow = await bar2d(v);
  check(
    (await v.getByTestId("viewer2d-toolbar-more").count()) === 1 && narrow.length < custom.length && same(narrow, custom.slice(0, narrow.length)),
    "2D: 狭い幅では、並びの後ろの項目から「⋯」に入る",
    { narrow, custom },
  );

  await resize(1500);
  await v.waitForTimeout(1500);
  await v.getByTestId("toolbar-invert").click({ button: "right" });
  await v.getByTestId("toolbar-custom-reset").click();
  await v.getByTestId("toolbar-custom-close").click();
  check(same(await bar2d(v), def), "2D: 既定に戻すと最初の並び", await bar2d(v));
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });

  let d = await launch();
  try {
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.removeItem('graphy.toolbar')");
    await ready(d);
    const def = await titles(d);
    check(def.length >= 18 && def[0] === "インポート" && def[def.length - 1] === "環境設定", "最初の並び", def);

    const page = d.page;
    const dialog = page.getByTestId("toolbar-customize-dialog");
    await page.getByTestId("viewer2d-toolbar-button").click({ button: "right" });
    await dialog.waitFor({ state: "visible", timeout: 5000 });
    check(true, "右クリックで窓が開く");
    for (const id of ["export", "anonymizer", "refresh"]) await page.getByTestId(`toolbar-custom-show-${id}`).uncheck();
    await page.getByTestId("toolbar-custom-up-viewer2d").click(); // QR より前へ
    check(await page.getByTestId("toolbar-custom-show-settings").isDisabled(), "環境設定は外せない");
    await page.screenshot({ path: path.join(OUT, "dialog.png") });
    await page.getByTestId("toolbar-custom-close").click();

    const custom = await titles(d);
    check(!custom.includes("エクスポート") && !custom.includes("匿名化") && !custom.includes("更新") && custom.length === def.length - 3, "外した 3 つが消える", custom);
    check(custom.indexOf("2D Viewer") >= 0 && custom.indexOf("2D Viewer") < custom.indexOf("Query/Retrieve"), "2D Viewer が前へ移る", custom);
    await page.screenshot({ path: path.join(OUT, "toolbar.png") });

    await page.getByTestId("mainscreen-menu-function").click();
    await page.getByRole("button", { name: "匿名化", exact: true }).click();
    check(await page.getByTestId("anonymizer-dialog").isVisible(), "隠した匿名化をメニューから開ける");
    await page.getByTestId("anonymizer-dialog").getByTestId("dialog-close-button").click();

    await page.getByTestId("mainscreen-menu-image").click();
    const searched = page.waitForRequest((r) => r.url().includes("/api/studies"), { timeout: 5000 }).then(() => true).catch(() => false);
    await page.getByTestId("menu-item-refresh").click();
    check(await searched, "隠した更新をメニューから実行すると一覧を読み直す");

    await page.getByTestId("mainscreen-menu-image").click();
    await page.getByTestId("menu-item-toolbar-custom").click();
    check(await dialog.isVisible(), "表示メニューから窓が開く");
    check(!(await page.getByTestId("toolbar-custom-show-export").isChecked()), "窓に外した状態が出る");
    await page.getByTestId("toolbar-custom-close").click();

    await ready(d);
    check(same(await titles(d), custom), "再読込のあとも同じ", await titles(d));

    await d.stop();
    d = await launch();
    await d.page.waitForTimeout(1500);
    check(same(await titles(d), custom), "再起動のあとも同じ", await titles(d));

    await d.page.getByTestId("viewer2d-toolbar-button").click({ button: "right" });
    await d.page.getByTestId("toolbar-custom-reset").click();
    await d.page.getByTestId("toolbar-custom-close").click();
    check(same(await titles(d), def), "既定に戻すと最初の並び", await titles(d));

    await check2d(d);
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  if (failures.length) process.exitCode = 1;
}

void main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
