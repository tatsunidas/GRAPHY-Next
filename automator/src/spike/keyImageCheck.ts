/*
 * キー画像の登録・解除と、キー画像間の移動（2D ビューア）の実機検証スパイク。
 *
 * 実行:  cd automator && npx tsx src/spike/keyImageCheck.ts
 *
 * 本物の Electron ＋ 本物の backend ＋ ct-basic。画面（状態バーの ★・スライダー・通知）と
 * レポートの API（/api/reports）を**別の経路**で突き合わせる。
 *   [0] 前提: レポートが無い・★ が無い。キー画像が 0 件のとき `]` は何も動かさず通知だけ（負例）。
 *   [1] K（既定のまま）で登録: 下書きが 1 つ作られ keyImages=1・★ が出る。別スライスでは ★ が無い（負例）。
 *   [2] 2 枚目を登録（メニュー経由）→ keyImages=2。
 *   [3] `]`・`[` で登録位置へ移る。端では動かず通知（負例・折り返さない）。
 *   [4] 解除（K）→ 1 件に戻り ★ が消える。もう一度 K で 2 件（登録→解除→登録）。
 *   [5] レポート編集画面を開くと 2 件が並ぶ。
 *   [6] 読み込み直しても登録が残る（★ が出る）。
 *   [7] 他の利用者のロック中は登録に失敗し、レポートは変わらない（負例）。
 *   [8] 確定済みしか無いスタディでは登録されず、下書きも増えない（負例）。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { getZ, setZ } from "./crossPointHelpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "key-image-check");
const HOST = "viewer2d-canvas-host";

const failures: string[] = [];
const pending: string[] = [];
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

interface ReportSum { id: string; status: string }
interface ReportDet { id: string; status: string; keyImages: Array<{ sopInstanceUid: string; frameNumber: number | null }> }

async function api<T>(port: number, p: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, init);
  if (!r.ok) throw new Error(`${init?.method ?? "GET"} ${p} → ${r.status} ${await r.text().catch(() => "")}`);
  const txt = await r.text();
  return (txt ? JSON.parse(txt) : undefined) as T;
}
const postJson = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function reports(port: number, studyUid: string): Promise<ReportSum[]> {
  return api<ReportSum[]>(port, `/api/reports?studyUid=${encodeURIComponent(studyUid)}`);
}
async function keyCount(port: number, studyUid: string): Promise<{ reports: number; keys: number; status: string }> {
  const list = await reports(port, studyUid);
  if (list.length === 0) return { reports: 0, keys: 0, status: "-" };
  const d = await api<ReportDet>(port, `/api/reports/${list[0].id}`);
  return { reports: list.length, keys: d.keyImages.length, status: d.status };
}

const badge = (p: Page) => p.getByTestId("keyimage-badge");
async function toastText(p: Page): Promise<string> {
  return (await p.getByTestId("viewer2d-toast").textContent({ timeout: 2500 }).catch(() => "")) ?? "";
}
async function press(p: Page, k: string): Promise<void> {
  // スライダーに focus が残っていても効くこと（range は文字入力ではない）を含めて、focus はそのままにする。
  await p.keyboard.press(k);
  await p.waitForTimeout(900);
}
async function menu(p: Page, testId: string): Promise<void> {
  await p.getByTestId("viewer2d-menu-image").click();
  const item = p.getByTestId(testId);
  if (!(await item.isVisible({ timeout: 1500 }).catch(() => false))) await p.getByTestId("viewer2d-menu-image").click();
  await item.click();
  await p.waitForTimeout(900);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    const port = d.ports.http;
    console.log(`  reset: ${JSON.stringify(await resetDb(port))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(port, "ct-basic"))}`);
    const studies = await api<Array<{ studyInstanceUid: string }>>(port, "/api/studies");
    const studyUid = studies[0].studyInstanceUid;

    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const viewer = await d.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);
    const root = viewer.locator("body");
    await viewer.getByTestId(HOST).hover();

    // ── [0] 前提 ────────────────────────────────────────────────
    console.log("\n[0] 前提");
    check((await reports(port, studyUid)).length === 0, "レポートはまだ無い（API）");
    check(!(await badge(viewer).isVisible().catch(() => false)), "★ は出ていない");
    const z0 = await getZ(root);
    await viewer.getByTestId(HOST).hover();
    await press(viewer, "]");
    const noneToast = await toastText(viewer);
    check(/キー画像はありません|no key images/i.test(noneToast), "キー画像が 0 件のとき ] は通知だけを出す（負例）", noneToast);
    check((await getZ(root)) === z0, "0 件のとき ] ではスライスが動かない（負例）", { z0, now: await getZ(root) });

    // ── [1] K（既定のまま）で登録 ───────────────────────────────
    console.log("\n[1] K で登録（ショートカット・既定のまま）");
    await setZ(viewer, root, 0);
    await viewer.getByTestId(HOST).hover();
    await press(viewer, "k");
    const addToast = await toastText(viewer);
    check(/登録しました|Added/.test(addToast), "登録の通知が出る", addToast);
    let c = await keyCount(port, studyUid);
    check(c.reports === 1 && c.status === "DRAFT" && c.keys === 1, "API: 下書きが 1 つ作られ、キー画像が 1 件", c);
    check(await badge(viewer).isVisible().catch(() => false), "★ が出る");
    await viewer.screenshot({ path: path.join(OUT_DIR, "1-registered.png") });
    await setZ(viewer, root, 3);
    check(!(await badge(viewer).isVisible().catch(() => false)), "登録していないスライスでは ★ が出ない（負例）");

    // ── [2] 2 枚目を登録（メニュー経由） ───────────────────────
    console.log("\n[2] 2 枚目を登録（Image メニュー）");
    await setZ(viewer, root, 6);
    await menu(viewer, "viewer2d-image-keyimage-toggle");
    c = await keyCount(port, studyUid);
    check(c.keys === 2 && c.reports === 1, "API: キー画像が 2 件・レポートは 1 つのまま", c);
    check(await badge(viewer).isVisible().catch(() => false), "6 枚目に ★ が出る");

    // ── [3] 移動 ────────────────────────────────────────────────
    console.log("\n[3] ] と [ で移動");
    await setZ(viewer, root, 3);
    await viewer.getByTestId(HOST).hover();
    await press(viewer, "]");
    check((await getZ(root)) === 6, "] で次のキー画像（6）へ移る", await getZ(root));
    await press(viewer, "]");
    const endToast = await toastText(viewer);
    check((await getZ(root)) === 6 && /これ以上|No more/.test(endToast), "端では動かず通知が出る（折り返さない・負例）", { z: await getZ(root), endToast });
    await press(viewer, "[");
    check((await getZ(root)) === 0, "[ で前のキー画像（0）へ移る", await getZ(root));
    await press(viewer, "[");
    check((await getZ(root)) === 0, "先頭の前では動かない（負例）", await getZ(root));
    await menu(viewer, "viewer2d-image-keyimage-next");
    check((await getZ(root)) === 6, "メニューの「次のキー画像」でも移る", await getZ(root));

    // ── [4] 解除 → 再登録 ───────────────────────────────────────
    console.log("\n[4] 解除と再登録");
    await viewer.getByTestId(HOST).hover();
    await press(viewer, "k");
    c = await keyCount(port, studyUid);
    check(c.keys === 1, "解除で API のキー画像が 1 件に戻る", c);
    check(!(await badge(viewer).isVisible().catch(() => false)), "解除で ★ が消える");
    await press(viewer, "k");
    c = await keyCount(port, studyUid);
    check(c.keys === 2 && c.reports === 1, "もう一度 K で 2 件（重複して 3 件にならない）", c);

    // ── [5] レポート編集画面 ────────────────────────────────────
    console.log("\n[5] レポート編集画面に並ぶ");
    await viewer.getByTestId("viewer2d-menu-tools").click();
    await viewer.getByRole("button", { name: /^(レポート|Report)$/ }).first().click({ timeout: 8000 });
    await viewer.getByTestId("report-close").waitFor({ state: "visible", timeout: 10_000 });
    await viewer.waitForTimeout(1200);
    // ラベルは入力欄の値なので innerText には出ない。入力欄の値を読む。
    const labels = await viewer.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value).filter((v) => /^(インスタンス|Instance) #\d+$/.test(v)));
    check(labels.length === 2, "キー画像の一覧に、登録した 2 件のラベルが出る", labels);
    await viewer.screenshot({ path: path.join(OUT_DIR, "5-report.png") });
    await viewer.getByTestId("report-close").click();
    await viewer.waitForTimeout(800);

    // ── [6] 読み込み直し ────────────────────────────────────────
    console.log("\n[6] 読み込み直しても残る");
    await viewer.reload();
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);
    await setZ(viewer, root, 0);
    check(await badge(viewer).isVisible().catch(() => false), "再読み込み後、登録済みスライスに ★ が出る");
    c = await keyCount(port, studyUid);
    check(c.keys === 2, "API のキー画像は 2 件のまま", c);

    // ── [7] 他の利用者のロック ──────────────────────────────────
    console.log("\n[7] 他の利用者が編集中（ロック）");
    const rid = (await reports(port, studyUid))[0].id;
    await api(port, `/api/reports/${rid}/lock`, postJson({ lockedBy: "別の読影医" }));
    await setZ(viewer, root, 9);
    await viewer.getByTestId(HOST).hover();
    await press(viewer, "k");
    const lockToast = await toastText(viewer);
    check(/更新できませんでした|Could not update/.test(lockToast), "失敗の通知が出る", lockToast);
    c = await keyCount(port, studyUid);
    check(c.keys === 2, "レポートのキー画像は変わらない（負例）", c);
    check(!(await badge(viewer).isVisible().catch(() => false)), "失敗したスライスに ★ が付かない（負例）");
    await api(port, `/api/reports/${rid}/unlock`, postJson({ lockedBy: "別の読影医" }));

    // ── [8] 確定済みのみ ────────────────────────────────────────
    console.log("\n[8] 確定済みしか無いスタディ");
    let finalized = false;
    try {
      await api(port, `/api/reports/${rid}/finalize`, { method: "POST" });
      finalized = true;
    } catch (e) {
      pending.push("確定済みのみの検査（finalize が通らず前提を作れない）");
      console.log(`  [未達] finalize できない: ${String(e).slice(0, 160)}`);
    }
    if (finalized) {
      await viewer.reload();
      await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
      await viewer.waitForTimeout(3000);
      await setZ(viewer, root, 9);
      await viewer.getByTestId(HOST).hover();
      await press(viewer, "k");
      const finalToast = await toastText(viewer);
      check(/確定済み|finalized/.test(finalToast), "案内が出る", finalToast);
      const after = await reports(port, studyUid);
      check(after.length === 1 && after[0].status !== "DRAFT", "API: 下書きが増えず、確定済みのまま 1 つ（負例）", after);
      c = await keyCount(port, studyUid);
      check(c.keys === 2, "確定済みのキー画像は変わらない（負例）", c);
      await setZ(viewer, root, 0);
      check(await badge(viewer).isVisible().catch(() => false), "確定済みのキー画像にも ★ が出る（読み取り）");
    }
  } finally {
    await d.stop().catch(() => undefined);
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length} / 未達 ${pending.length}`);
  if (failures.length) {
    console.log("失敗:\n- " + failures.join("\n- "));
    process.exitCode = 1;
  }
  if (pending.length) console.log("未達:\n- " + pending.join("\n- "));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
