/*
 * 匿名化の対象が「一覧の行頭でチェックしたスタディだけ」になっているかを、実機（Electron）で確かめる。
 *
 * 見るもの（出力の ZIP のエントリ数で、どのスタディが出たかを突き合わせる）:
 *   S1 負例: 行を選択（クリック）しただけ → 「対象なし」・ZIP ボタンはエラーで止まり、何も出力されない
 *   S2 正例: 2 件をチェック（選択なし）      → ZIP のエントリ数＝その 2 件の画像枚数の合計
 *   S3 負例: 別の 1 件を選択＋1 件をチェック   → 出力はチェックした方だけ（選択は無視される）
 *   S4 従来: 「検索結果全体」ON               → 全スタディが出力される
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18741 GRAPHY_AUTOMATOR_SCP_PORT=18742 GRAPHY_AUTOMATOR_VITE_PORT=18743 \
 *     timeout 600 npx tsx src/spike/anonScopeCheck.ts
 *
 * 前提: backend jar を作り直してあること（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
 * 結果は 合格・失敗・未達 に分けて数える。終了コードは 失敗か未達があれば 1。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "anon-scope-check");
const CATEGORIES = ["ct-basic"];
// 画像枚数が互いに違う 3 スタディ（43・255・1 枚）。枚数が違うことで、ZIP のエントリ数からどれが出たかが分かる。
const EXTRA_PATHS = [
  path.join(os.homedir(), "graphy-demo-samples", "HASSAKU_DCM"),
  path.join(os.homedir(), "graphy-demo-samples", "MG_CC_L_LEE_IR87a.dcm"),
];

let pass = 0;
let fail = 0;
let pending = 0;
function ok(cond: boolean, label: string, detail?: unknown): void {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}
function unmet(label: string, detail?: unknown): void {
  pending++;
  console.log(`未達  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}

/** ZIP の中央ディレクトリを数える（外部依存なし）。 */
function zipEntries(file: string): number {
  const buf = fs.readFileSync(file);
  let n = 0;
  for (let i = 0; i + 4 <= buf.length; i++) if (buf.readUInt32LE(i) === 0x02014b50) n++;
  return n;
}

async function armDownload(driver: DesktopDriver, savePath: string): Promise<void> {
  fs.rmSync(savePath, { force: true });
  await driver.app!.evaluate(({ session }, sp) => {
    session.defaultSession.removeAllListeners("will-download");
    (globalThis as any).__zipDownload = null;
    session.defaultSession.on("will-download", (_e: unknown, item: any) => {
      item.setSavePath(sp);
      (globalThis as any).__zipDownload = { state: "started" };
      item.once("done", (_ev: unknown, state: string) => { (globalThis as any).__zipDownload = { state }; });
    });
  }, savePath);
}

async function waitDownload(driver: DesktopDriver, page: Page, ms: number): Promise<string | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const st = await driver.app!.evaluate(() => (globalThis as any).__zipDownload ?? null);
    if (st && st.state !== "started") return st.state;
    await page.waitForTimeout(400);
  }
  return null;
}

async function openDialog(page: Page): Promise<void> {
  await page.getByTestId("toolbar-anonymizer-btn").click();
  await page.getByTestId("anonymizer-dialog").waitFor({ state: "visible", timeout: 10_000 });
}
async function closeDialog(page: Page): Promise<void> {
  await page.getByTestId("dialog-close-button").click();
  await page.getByTestId("anonymizer-dialog").waitFor({ state: "hidden", timeout: 10_000 });
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const driver = new DesktopDriver();
  await driver.start();
  const page = driver.page;
  try {
    // 前回の実行の残り（匿名化の再取込みなど）が一覧に混ざらないよう、先に空にする。
    console.log("reset-db:", JSON.stringify(await resetDb(driver.ports.http)));
    for (const c of CATEGORIES) {
      const r = await importFixtureCategory(driver.ports.http, c);
      console.log(`import ${c}:`, JSON.stringify(r));
    }
    const missing = EXTRA_PATHS.filter((p) => !fs.existsSync(p));
    if (missing.length) { unmet("追加のサンプルが無い", missing); return; }
    console.log("import extra:", JSON.stringify(await importPaths(driver.ports.http, EXTRA_PATHS)));
    await waitForMainScreenReady(page);
    // 初回の利用条件の確認（同意するまで画面を覆う。開発検証の自前環境でのみ同意する）。
    const agree = page.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 3000 }).catch(() => false)) await agree.click();
    // 取り込みの前に一覧を読んでいるので、読み込み直す（検索条件が同じだと再取得されない）。
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForMainScreenReady(page);
    const agree2 = page.getByRole("button", { name: "同意して使う" });
    if (await agree2.isVisible({ timeout: 2000 }).catch(() => false)) await agree2.click();
    // 期間は「全期間」にする（日付なしのスタディも含めるため）。
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().waitFor({ state: "visible", timeout: 20_000 })
      .catch(async (e) => { await page.screenshot({ path: path.join(OUT_DIR, "no-rows.png") }); throw e; });

    // 一覧の UID と、画像枚数（ZIP のエントリ数の期待値）を API から取る。
    const api = `http://127.0.0.1:${driver.ports.http}`;
    const studies: { studyInstanceUid: string; numberOfInstances: number }[] = await fetch(`${api}/api/studies`).then((r) => r.json());
    const rowUids = await page.locator('[data-testid^="study-row-"]').evaluateAll((els) =>
      els.map((e) => (e.getAttribute("data-testid") ?? "").replace("study-row-", "")));
    const byUid = new Map(studies.map((s) => [s.studyInstanceUid, s.numberOfInstances]));
    console.log("rows", rowUids.length, "studies", studies.length);
    if (rowUids.length < 3 || rowUids.some((u) => !byUid.has(u))) {
      unmet("一覧に 3 件以上のスタディが無い（または API と一覧が食い違う）", { rows: rowUids.length, studies: studies.length });
      return;
    }
    const [A, B, C] = rowUids;
    const nA = byUid.get(A)!, nB = byUid.get(B)!, nC = byUid.get(C)!;
    const total = rowUids.reduce((s, u) => s + byUid.get(u)!, 0);
    const expects = [nA, nA + nB, nC, total];
    console.log("枚数", { nA, nB, nC, total });
    if (new Set(expects).size !== expects.length || rowUids.length !== 3) {
      // 期待値が互いに区別できない（または 3 件ちょうどでない）と、どのスタディが出たかを枚数で判定できない。
      unmet("枚数が互いに区別できない、または 3 件ちょうどでないため、出力の突き合わせができない", { rows: rowUids.length, expects });
      return;
    }

    const savePath = path.join(OUT_DIR, "out.zip");
    const scopeText = async () => (await page.getByTestId("anon-scope-text").textContent()) ?? "";
    const chk = (uid: string) => page.getByTestId(`study-check-${uid}`);

    // ── 起動直後はどれもチェックされていない（前提の確認）
    ok((await Promise.all(rowUids.map((u) => chk(u).isChecked()))).every((v) => !v), "前提: 検索直後はチェックが 0 件");

    // ── S1 負例: 行を選択しただけ
    await page.getByTestId(`study-row-${A}`).click();
    await armDownload(driver, savePath);
    await openDialog(page);
    let txt = await scopeText();
    ok(/対象なし|No target/.test(txt), "S1: 選択しただけ → 対象の表示が「対象なし」", txt);
    await page.getByTestId("anon-zip-btn").click();
    await page.getByTestId("anon-error-message").waitFor({ state: "visible", timeout: 10_000 });
    const err = (await page.getByTestId("anon-error-message").textContent()) ?? "";
    ok(/チェック|checked/.test(err), "S1: ZIP ボタンはエラーで止まる", err);
    ok((await waitDownload(driver, page, 2500)) === null && !fs.existsSync(savePath), "S1: 何も出力されない（ダウンロードが始まらない）");
    await closeDialog(page);

    // ── S2 正例: A と B をチェック（選択は外す）
    await page.getByTestId(`study-row-${A}`).click(); // 選択解除（トグル）
    await chk(A).check();
    await chk(B).check();
    await armDownload(driver, savePath);
    await openDialog(page);
    txt = await scopeText();
    const m2 = txt.match(/チェックしたスタディ (\d+) 件|checked studies \((\d+)\)/);
    ok(!!m2 && Number(m2[1] ?? m2[2]) === 2, "S2: 対象の表示が「チェックしたスタディ 2 件」（件数の位置を取り出して比較）", txt);
    await page.getByTestId("anon-zip-btn").click();
    ok((await waitDownload(driver, page, 90_000)) === "completed", "S2: ZIP が保存された");
    const e2 = fs.existsSync(savePath) ? zipEntries(savePath) : -1;
    ok(e2 === nA + nB, "S2: ZIP のエントリ数＝チェックした 2 件の枚数の合計", { entries: e2, expected: nA + nB, notExpected: [nC, total] });
    await closeDialog(page);

    // ── S3 負例: C を選択、チェックは A だけ
    await chk(B).uncheck();
    await page.getByTestId(`study-row-${C}`).click();
    await armDownload(driver, savePath);
    await openDialog(page);
    txt = await scopeText();
    const m3 = txt.match(/チェックしたスタディ (\d+) 件|checked studies \((\d+)\)/);
    ok(!!m3 && Number(m3[1] ?? m3[2]) === 1, "S3: 対象の表示が「チェックしたスタディ 1 件」", txt);
    await page.getByTestId("anon-zip-btn").click();
    ok((await waitDownload(driver, page, 90_000)) === "completed", "S3: ZIP が保存された");
    const e3 = fs.existsSync(savePath) ? zipEntries(savePath) : -1;
    ok(e3 === nA, "S3: 出力はチェックした A だけ（選択中の C は出ない）", { entries: e3, expected: nA, selectedWouldBe: nC });
    await closeDialog(page);

    // ── S4 従来: 検索結果全体
    await chk(A).uncheck();
    await armDownload(driver, savePath);
    await openDialog(page);
    await page.getByTestId("anon-whole-list").check();
    txt = await scopeText();
    ok(/検索リスト全体|whole current search list/.test(txt), "S4: 「検索結果全体」ON の表示（⚠）", txt);
    await page.getByTestId("anon-zip-btn").click();
    ok((await waitDownload(driver, page, 120_000)) === "completed", "S4: ZIP が保存された");
    const e4 = fs.existsSync(savePath) ? zipEntries(savePath) : -1;
    ok(e4 === total, "S4: チェック 0 件でも全スタディが出力される", { entries: e4, expected: total });
    await page.screenshot({ path: path.join(OUT_DIR, "s4-dialog.png") });
    await closeDialog(page);

    // 画面の見た目（対象の文言）を目で見る用
    await chk(A).check();
    await chk(B).check();
    await openDialog(page);
    await page.screenshot({ path: path.join(OUT_DIR, "s2-dialog.png") });
    await closeDialog(page);
  } finally {
    console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`);
    await driver.stop();
    process.exitCode = fail > 0 || pending > 0 ? 1 : 0;
  }
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
