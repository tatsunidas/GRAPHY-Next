/*
 * メイン画面のツールバーのカスタマイズの実アプリ検査。
 *
 * 右クリックと表示メニューから窓を開き、隠す・並べ替える。画面のボタンの順序を読み、隠した機能をメニューから実行し、
 * 再読込とアプリの再起動のあとも同じであること、「既定に戻す」で最初の並びになることを見る。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 590 npx tsx src/spike/toolbarCustomizeCheck.ts
 * 前提: backend jar。
 */
import fs from "node:fs";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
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
const launch = async () => {
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  await d.page.getByTestId("main-toolbar").waitFor({ state: "visible", timeout: 60_000 });
  return d;
};
const titles = (d: DesktopDriver) => d.page.getByTestId("main-toolbar").locator("button").evaluateAll((bs) => bs.map((b) => (b as { title: string }).title));
const ready = async (d: DesktopDriver) => {
  await d.page.reload({ waitUntil: "domcontentloaded" });
  await d.page.getByTestId("main-toolbar").waitFor({ state: "visible", timeout: 60_000 });
  await d.page.waitForTimeout(1500);
};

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
