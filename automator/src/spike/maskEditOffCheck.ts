/*
 * 塗り ROI の編集モード（筆のマーク）の入り切りを実機で確かめるスパイク（`fw/roi-manager-design.md`）。
 *
 * 実行:  cd automator && GRAPHY_DICOM_SCP_PORT=18491 npx tsx src/spike/maskEditOffCheck.ts
 *
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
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

const OUT = process.env.MORPH_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "mask-edit-off-check");
fs.mkdirSync(OUT, { recursive: true });
const CASE = path.join(OUT, "phantom");
execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-ct-quant-phantom.py"), CASE], { stdio: "ignore" });

const { check, summary } = createChecker();

// ── 画面の操作 ──────────────────────────────────────────────────────
const total1 = async (p: Page): Promise<number> =>
  p.evaluate(() => (window as any).__graphyDebug.getSegCounts()?.total["1"] ?? 0);
async function openRoiManager(p: Page): Promise<void> {
  await p.getByTestId("viewer2d-menu-roiTools").click();
  await p.getByRole("button", { name: /ROI マネージャ/ }).first().click();
}
/** 塗りのあるスライスを出してから撮る（既定の 1 枚目は空）。 */
async function gotoSlice(p: Page, k: number): Promise<void> {
  await p.evaluate((val) => {
    const el = document.querySelector('input[type="range"][max="39"]') as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, String(val));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, k);
  await p.waitForTimeout(1_200);
}
const rows = (p: Page) => p.locator('[data-testid="roi-row"][data-kind="painted"]');

async function activate(p: Page, i: number): Promise<number> {
  const brush = rows(p).nth(i).getByTestId("roi-active-brush");
  // 点いている筆を押すと編集モードが切れるので、点いていないときだけ押す。
  if ((await brush.getAttribute("data-active")) !== "1") await brush.click();
  await p.waitForTimeout(1_000);
  return total1(p);
}
async function selectOnly(p: Page, i: number): Promise<void> {
  for (let j = 0; j < (await rows(p).count()); j++) await rows(p).nth(j).getByTestId("roi-row-select").setChecked(j === i);
}
async function openMorph(p: Page, i: number): Promise<void> {
  await selectOnly(p, i);
  await p.getByTestId("roi-mgr-morph").click();
  await p.getByTestId("morph-dialog").waitFor();
  await p.waitForTimeout(1_500);
}
async function runAndRead(p: Page, button = "morph-run"): Promise<string> {
  await p.getByTestId(button).click();
  await p.getByTestId("morph-result").filter({ hasText: /完了|空|できません/ }).waitFor({ timeout: 120_000 });
  await p.waitForTimeout(1_500);
  return p.getByTestId("morph-result").innerText();
}
async function openViewer(driver: WebDriver, main: Page): Promise<Page> {
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);
  return v;
}

const NZ = 40;
const driver = new WebDriver({ http: 18490, scp: 18491, vite: 18493 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
const errors: string[] = [];
try {
  await driver.start();
  const main = driver.page;
  await waitForMainScreenReady(main, 60_000);
  await resetDb(driver.ports.http);
  check((await importPaths(driver.ports.http, [CASE])).imported === NZ, "合成 CT を取り込めた");
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  const v = await openViewer(driver, main);
  v.on("dialog", (d) => void d.accept());
  v.on("pageerror", (e) => errors.push(`${e.message} @ ${(e.stack ?? "").split("\n")[1]?.trim().slice(0, 120)}`));

  const box = async () => (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  const drag = async (fx: number, fy: number, dx = 0.05, dy = 0) => {
    const b = await box();
    await v.mouse.move(b.x + b.width * fx, b.y + b.height * fy);
    await v.mouse.down();
    await v.mouse.move(b.x + b.width * (fx + dx), b.y + b.height * (fy + dy), { steps: 8 });
    await v.mouse.up();
    await v.waitForTimeout(1_500);
  };
  const tool = async (name: RegExp) => {
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name }).first().click();
    await v.waitForTimeout(1_500);
  };
  const onCount = () => v.locator('[data-testid="roi-active-brush"][data-active="1"]').count();
  const turnOff = async () => {
    await v.locator('[data-testid="roi-active-brush"][data-active="1"]').click();
    await v.waitForTimeout(600);
  };
  /** 各塗り ROI の画素数（行の順）。数えるために筆を順に点け、終わったら元の入り切りに戻す。 */
  const counts = async (): Promise<number[]> => {
    const n = await rows(v).count();
    let on = -1;
    for (let i = 0; i < n; i++) if ((await rows(v).nth(i).getByTestId("roi-active-brush").getAttribute("data-active")) === "1") on = i;
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(await activate(v, i));
    if (on >= 0) await activate(v, on);
    else if (n) await turnOff();
    return out;
  };

  /** 移動しない 1 回の押下。 */
  const click = async (fx: number, fy: number) => {
    const b = await box();
    await v.mouse.move(b.x + b.width * fx, b.y + b.height * fy);
    await v.mouse.down();
    await v.waitForTimeout(120);
    await v.mouse.up();
    await v.waitForTimeout(1_500);
  };
  await gotoSlice(v, 12);
  await openRoiManager(v);
  await tool(/ROI ブラシ/);
  check((await rows(v).count()) === 0, "ブラシを選んだだけでは塗り ROI はできない", await rows(v).count());
  check((await v.getByTestId("tool-new-painted").count()) === 0, "ツールバーに［＋新規 ROI］が無い");

  // 移動しない 1 回の押下（塗り ROI がまだ無い状態から）
  await click(0.45, 0.4);
  const tap = await total1(v);
  check((await rows(v).count()) === 1 && tap > 0, "1 回のクリックで ROI ができ、塗られる", { rows: await rows(v).count(), tap });
  await rows(v).first().getByTestId("roi-row-delete").click();
  await v.waitForTimeout(1_500);
  check((await rows(v).count()) === 0, "前提: 消して 0 件に戻した", await rows(v).count());

  await drag(0.45, 0.4);
  // 作ったばかりの ROI への 1 回目のドラッグは、同じドラッグを別のスライスでもう一度した分と同じ画素数（押した点が欠けない）
  const onFirst = await total1(v);
  await gotoSlice(v, 14);
  await drag(0.45, 0.4);
  const onBoth = await total1(v);
  check(onFirst > 0 && onBoth === onFirst * 2, "1 回目のドラッグは押した点から塗られる", { onFirst, onBoth });
  await gotoSlice(v, 12);
  const first = await counts();
  check(first.length === 1 && first[0] > 0, "1 回目のドラッグで ROI ができ、その 1 回目から塗られる", first);
  check((await onCount()) === 1, "できた ROI が編集対象");

  await turnOff();
  check((await onCount()) === 0, "点いている筆を押すと切れる");
  await rows(v).first().locator("input[value]").first().click().catch(() => undefined);
  await rows(v).first().click({ position: { x: 20, y: 45 } });
  await v.waitForTimeout(600);
  check((await onCount()) === 0, "切っている間は、行を押しても点かない");
  await gotoSlice(v, 12);
  await drag(0.45, 0.55);
  const second = await counts();
  check(second.length === 2 && second[0] === first[0] && second[1] > 0, "切ってから描くと 2 つ目ができ、1 つ目は変わらない", { first, second });
  await v.screenshot({ path: path.join(OUT, "01-two.png") });

  // 消す操作は、切っている間は何もしない
  await turnOff();
  await tool(/消しゴム/);
  await drag(0.45, 0.4);
  check((await onCount()) === 0, "消しゴムを使っても切れたまま");
  check(JSON.stringify(await counts()) === JSON.stringify(second), "切っている間の消しゴムは何も変えない", second);
  await tool(/ROI ブラシ/);
  await activate(v, 0);
  await tool(/消しゴム/);
  await drag(0.45, 0.4);
  const erased = await counts();
  check(erased[0] < second[0] && erased[1] === second[1], "点いていれば消しゴムは効く（対照）", { second, erased });

  // Scissors
  await turnOff();
  await tool(/はさみ|Scissors|切り抜き/);
  await v.getByTestId("scissors-op-erase").click();
  await v.waitForTimeout(800);
  await drag(0.40, 0.35, 0.2, 0.2);
  check((await rows(v).count()) === 2 && (await onCount()) === 0, "切っている間の消去は、行も増えない", await rows(v).count());
  check(JSON.stringify(await counts()) === JSON.stringify(erased), "切っている間の消去は何も変えない");
  await v.getByTestId("scissors-op-fill").click();
  await v.waitForTimeout(800);
  await drag(0.30, 0.65, 0.1, 0.1);
  const cut = await counts();
  check(cut.length === 3 && cut[2] > 0 && cut[0] === erased[0] && cut[1] === erased[1], "切ってから矩形で塗ると 3 つ目ができる（消去のあとも描ける）", cut);

  // 2D Wand
  await turnOff();
  await tool(/2D Wand|2D ワンド|ワンド/);
  const b = await box();
  await v.mouse.click(b.x + b.width * 0.62, b.y + b.height * 0.40);
  await v.waitForTimeout(4_000);
  await v.getByTestId("wand-commit").click();
  await v.waitForTimeout(1_000);
  const afterWand = await counts();
  check(afterWand.length === 4 && afterWand[3] > 0, "切ってから Wand を使うと 4 つ目ができる", afterWand);

  // しきい値: 取消で増えない
  await tool(/ROI ブラシ/);
  await turnOff();
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(2_000);
  check((await rows(v).count()) === 5, "切ってからしきい値を開くと、新しい ROI ができる", await rows(v).count());
  await v.getByTestId("threshold-cancel").click();
  await v.waitForTimeout(1_500);
  check((await rows(v).count()) === 4 && (await onCount()) === 0, "取消で消え、切れたまま", await rows(v).count());

  // 点いている行を削除すると切れる
  await activate(v, 3);
  await rows(v).nth(3).getByTestId("roi-row-delete").click();
  await v.waitForTimeout(1_500);
  check((await rows(v).count()) === 3 && (await onCount()) === 0, "点いている行を削除すると、どれも点かない", await onCount());

  // 断面を切り替えて戻る
  const beforeSwap = await counts();
  await activate(v, 0);
  await v.getByRole("button", { name: "冠状" }).click();
  await v.waitForTimeout(4_000);
  await v.getByRole("button", { name: "原画像" }).click();
  await v.waitForTimeout(4_000);
  await gotoSlice(v, 12);
  await v.screenshot({ path: path.join(OUT, "02-back-from-coronal.png") });
  await tool(/ROI ブラシ/);
  await drag(0.55, 0.72);
  const afterSwap = await counts();
  check(afterSwap.length === beforeSwap.length && afterSwap[0] > beforeSwap[0] && afterSwap.slice(1).join() === beforeSwap.slice(1).join(), "冠状から戻っても、同じ ROI に塗れて、他の塗りは残る", { beforeSwap, afterSwap });
  await v.screenshot({ path: path.join(OUT, "03-painted-after.png") });

  // 切った後の 1 クリック、塗り先を切り替えた直後の消しゴム 1 クリック
  await turnOff();
  const n = await rows(v).count();
  await click(0.7, 0.7);
  check((await rows(v).count()) === n + 1 && (await total1(v)) > 0, "切った後の 1 回のクリックで、新しい ROI に塗られる", { rows: await rows(v).count(), px: await total1(v) });
  await tool(/消しゴム/);
  const own = await total1(v);
  await click(0.7, 0.7);
  check((await total1(v)) < own, "消しゴムも 1 回のクリックで消える", { own, now: await total1(v) });
  await click(0.45, 0.72);
  const kept = await activate(v, 0);
  await click(0.45, 0.72);
  check((await total1(v)) < kept, "塗り先を切り替えた直後の 1 クリックは、切り替えた先を消す", { kept, now: await total1(v) });

  check(errors.length === 0, "操作全体で例外が出ない", errors);
  console.log("未達: Level Sets、2 タイル（editTargetGateCheck で確認）、フリーハンドの描き直し（単体テストのみ）、Windows・macOS");
} finally {
  const failed = summary();
  if (errors.length) console.log(errors);
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
// CI の短縮の確認用（マージしない）
