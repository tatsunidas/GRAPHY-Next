/*
 * 送信（DICOM Send）の対象が「一覧の行頭でチェックしたスタディ」の患者になっているかを、実機（Electron）で確かめる。
 * 受け手は手元の dcm4che `storescp`（ローカルのみ）。受け手のフォルダの DICOM 枚数で、何が届いたかを数える
 * （アプリ自身の SCP へ送ると同じ UID で上書きされ、枚数で判定できないため使わない）。
 *
 *   S1 負例: 行を選択（クリック）しただけ → ダイアログは開かず案内が出る。受け手は空のまま
 *   S2 正例: A・B をチェック、C を選択      → 選択済みは A・B（過去分 P は未選択）。届く枚数＝A＋B（C・P は来ない）
 *   S3 正例: A の患者の 1 年前のスタディ P がツリーに並び、既定は未選択。P にチェックを入れると P も届く
 *   S4 正例: P を足したツリーで、P のシリーズを 1 つ外す → その 1 枚だけ減る
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18741 GRAPHY_AUTOMATOR_SCP_PORT=18742 GRAPHY_AUTOMATOR_VITE_PORT=18743 \
 *     timeout 600 npx tsx src/spike/sendScopeCheck.ts
 * 前提: dcm4che（~/dcm4che-*）と、過去分の生成に pydicom のある python3。受け手の port は 18744（環境変数 SEND_CHECK_RECV_PORT）。
 *
 * 結果は 合格・失敗・未達 に分けて数える。終了コードは 失敗か未達があれば 1。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "send-scope-check");
const RECV_PORT = Number(process.env.SEND_CHECK_RECV_PORT ?? 18744);
function findStorescp(): string | null {
  const home = os.homedir();
  for (const d of fs.readdirSync(home)) {
    const p = path.join(home, d, "bin", "storescp");
    if (d.startsWith("dcm4che-") && fs.existsSync(p)) return p;
  }
  return null;
}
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

/** フォルダ以下の DICOM（128 バイト目以降が DICM のファイル）を数える。DICOMDIR・README は数えない。 */
function countDicom(dir: string): number {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { n += countDicom(p); continue; }
    if (e.name === "DICOMDIR") continue;
    const fd = fs.openSync(p, "r");
    const b = Buffer.alloc(4);
    const r = fs.readSync(fd, b, 0, 4, 128);
    fs.closeSync(fd);
    if (r === 4 && b.toString("latin1") === "DICM") n++;
  }
  return n;
}

async function openSend(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^\W*(Send|送信)$/ }).first().click();
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const storescp = findStorescp();
  if (!storescp) { unmet("dcm4che の storescp が無い（~/dcm4che-*/bin/storescp）"); console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`); process.exit(1); }
  const recv = path.join(OUT_DIR, "recv");
  fs.mkdirSync(recv, { recursive: true });
  const scp: ChildProcess = spawn(storescp, ["-b", `RECV@127.0.0.1:${RECV_PORT}`, "--directory", recv, "--accept-unknown"], { stdio: "ignore" });
  const scpPid = scp.pid;
  console.log("storescp pid", scpPid, "port", RECV_PORT);
  const driver = new DesktopDriver();
  await driver.start();
  const page = driver.page;
  const alerts: string[] = [];
  page.on("dialog", (d) => { alerts.push(d.message()); void d.accept().catch(() => {}); });
  try {
    // 前回の実行の残り（匿名化の再取込みなど）が一覧に混ざらないよう、先に空にする。
    console.log("reset-db:", JSON.stringify(await resetDb(driver.ports.http)));
    await importFixtureCategory(driver.ports.http, "ct-basic");
    const missing = EXTRA_PATHS.filter((p) => !fs.existsSync(p));
    if (missing.length) { unmet("追加のサンプルが無い", missing); return; }
    await importPaths(driver.ports.http, EXTRA_PATHS);

    // 過去分: MG（1 枚）と同じ患者で、UID を全部変え、検査日を 1 年前にした 1 枚（P）。
    const pastDir = path.join(OUT_DIR, "past");
    fs.mkdirSync(pastDir, { recursive: true });
    const gen = spawnSync("python3", ["-I", "-c", `
import pydicom, sys
from pydicom.uid import generate_uid
study_uid = generate_uid()
for k in (1, 2):  # 2 シリーズ（1 枚ずつ）にして、ツリーでシリーズを外す検査に使う
    ds = pydicom.dcmread(sys.argv[1])
    ds.StudyInstanceUID = study_uid; ds.SeriesInstanceUID = generate_uid(); ds.SOPInstanceUID = generate_uid()
    ds.SeriesNumber = k
    ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    ds.StudyDate = str(int(ds.get("StudyDate") or "20200101") - 10000)
    ds.StudyDescription = "PAST-YEAR"
    ds.save_as(sys.argv[2] + str(k) + ".dcm")
`, EXTRA_PATHS[1], path.join(pastDir, "past")], { encoding: "utf-8" });
    if (gen.status !== 0) { unmet("過去分の DICOM を作れない（pydicom が要る）", gen.stderr.slice(0, 200)); return; }
    await importPaths(driver.ports.http, [pastDir]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForMainScreenReady(page);
    const agree = page.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 2500 }).catch(() => false)) await agree.click();
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().waitFor({ state: "visible", timeout: 20_000 });

    const api = `http://127.0.0.1:${driver.ports.http}`;
    const studies: { studyInstanceUid: string; numberOfInstances: number }[] = await fetch(`${api}/api/studies`).then((r) => r.json());
    const rowUids = await page.locator('[data-testid^="study-row-"]').evaluateAll((els) =>
      els.map((e) => (e.getAttribute("data-testid") ?? "").replace("study-row-", "")));
    const byUid = new Map(studies.map((s) => [s.studyInstanceUid, s.numberOfInstances]));
    if (rowUids.length !== 4 || rowUids.some((u) => !byUid.has(u))) {
      unmet("一覧がちょうど 4 スタディ（ct-basic・HASSAKU・MG・MG の過去分）にならない", { rows: rowUids.length, studies: studies.length });
      return;
    }
    const full: { studyInstanceUid: string; patientId: string; studyDescription: string | null }[] = studies as never;
    const past = full.find((x) => x.studyDescription === "PAST-YEAR");
    const mg = past ? full.find((x) => x.patientId === past.patientId && x.studyInstanceUid !== past.studyInstanceUid) : undefined;
    if (!past || !mg) { unmet("過去分と、同じ患者のスタディを特定できない"); return; }
    const P = past.studyInstanceUid;
    const others = rowUids.filter((u) => u !== P && u !== mg.studyInstanceUid);
    const seriesOf = async (uid: string): Promise<{ seriesInstanceUid: string; numberOfInstances: number }[]> =>
      fetch(`${api}/api/studies/${uid}/series`).then((r) => r.json());
    const A = mg.studyInstanceUid;
    const [B, C] = others.sort((x, y) => byUid.get(x)! - byUid.get(y)!); // B=43 枚・C=255 枚
    const nA = byUid.get(A)!, nB = byUid.get(B)!, nC = byUid.get(C)!, nP = byUid.get(P)!;
    const sA = await seriesOf(A), sB = await seriesOf(B);
    console.log("枚数", { nA, nB, nC }, "シリーズ数", { A: sA.length, B: sB.length });
    if (new Set([nA + nB, nA + nB + 2, nC, nA + nB + nC]).size !== 4) { unmet("枚数が区別できない", { nA, nB, nC }); return; }

    const clearRecv = () => { for (const f of fs.readdirSync(recv)) fs.rmSync(path.join(recv, f), { recursive: true, force: true }); };
    const chk = (u: string) => page.getByTestId(`study-check-${u}`);
    const targetText = async () => (await page.getByText(/(Target|対象)[^\n]*(studies|スタディ)/).last().textContent()) ?? "";
    // 送信先は手入力（AET・host・port）。送信が終わる（ボタンが戻る）まで待ち、受け手の枚数が落ち着くのを待つ。
    const runSend = async () => {
      await page.getByTestId("send-ae-title").fill("RECV");
      await page.getByTestId("send-host").fill("127.0.0.1");
      await page.getByTestId("send-port").fill(String(RECV_PORT));
      await page.getByTestId("send-run").click();
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => { const b = document.querySelector('[data-testid="send-run"]') as HTMLButtonElement | null; return !!b && !b.disabled; }, null, { timeout: 120_000 });
      let last = -1;
      for (let k = 0; k < 20; k++) { const n = countDicom(recv); if (n === last) break; last = n; await page.waitForTimeout(1500); }
    };
    const closeSend = async () => {
      await page.getByTestId("dialog-close-button").click();
      await page.getByTestId("send-run").waitFor({ state: "hidden", timeout: 10_000 });
    };

    // ── S1 負例: 選択しただけ
    await page.getByTestId(`study-row-${A}`).click();
    alerts.length = 0;
    await openSend(page);
    await page.waitForTimeout(1500);
    ok(alerts.length === 1 && /チェック|Tick|tick/.test(alerts[0]), "S1: 選択しただけ → 案内が出る", alerts);
    ok((await page.getByTestId("send-run").count()) === 0, "S1: 送信のダイアログは開かない");
    ok(countDicom(recv) === 0, "S1: 受け手は空のまま");
    await page.getByTestId(`study-row-${A}`).click(); // 選択解除

    // ── S2 正例: A・B をチェック、C を選択
    await chk(A).check();
    await chk(B).check();
    await page.getByTestId(`study-row-${C}`).click();
    await openSend(page);
    await page.getByTestId("send-run").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForFunction(() => /(Target|対象)[^\n]*(\d+)[^\n]*(\d+)/.test(document.body.innerText) && !/Loading|読み込み中/.test(document.querySelector('[data-testid="send-run"]')?.parentElement?.innerText ?? ""), null, { timeout: 15_000 });
    const t2 = await targetText();
    const m2 = t2.match(/(?:studies|スタディ)[^\d]*(\d+)[^\d]+(?:series|シリーズ)[^\d]*(\d+)|(\d+)\s*スタディ\s*\/\s*(\d+)\s*シリーズ/);
    const gotStudies = Number(m2?.[1] ?? m2?.[3]), gotSeries = Number(m2?.[2] ?? m2?.[4]);
    ok(gotStudies === 2 && gotSeries === sA.length + sB.length, "S2: 画面の「スタディ N / シリーズ M」が A・B の数と一致（C は入らない）", { t2, gotStudies, gotSeries, expectSeries: sA.length + sB.length });
    await page.screenshot({ path: path.join(OUT_DIR, "s2-dialog.png") });
    await runSend();
    const c2 = countDicom(recv);
    ok(c2 === nA + nB, "S2: 受け手に届いた枚数＝A＋B（選択中の C の分は来ない）", { files: c2, expected: nA + nB, withC: nA + nB + nC });
    await closeSend();

    // ── S3: 過去分 P がツリーに並び、既定は未選択。チェックを入れると P も出る
    clearRecv();
    await openSend(page);
    await page.getByTestId("send-run").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(2500);
    const pBox = page.getByTestId(`send-study-check-${P}`);
    ok((await pBox.count()) === 1 && !(await pBox.isChecked()), "S3: 過去分 P がツリーにあり、既定は未選択");
    ok((await page.getByTestId(`send-study-check-${A}`).isChecked()) && (await page.getByTestId(`send-study-check-${B}`).isChecked()), "S3: チェックした A・B は選択済み");
    ok((await page.getByTestId(`send-study-check-${C}`).count()) === 0, "S3: 別の患者の C（選択しただけ）はツリーに出ない");
    await pBox.click(); // シリーズを読んでから選択状態になるので、check() の即時の状態確認は使わない
    await page.waitForFunction((id) => (document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement | null)?.checked === true, `send-study-check-${P}`, { timeout: 10_000 });
    await page.waitForTimeout(1000);
    const t3 = await targetText();
    const m3 = t3.match(/studies: (\d+) \/ series: (\d+)|(\d+) スタディ \/ (\d+) シリーズ/);
    ok(Number(m3?.[1] ?? m3?.[3]) === 3 && Number(m3?.[2] ?? m3?.[4]) === 4, "S3: P を足すと画面が「スタディ 3 / シリーズ 4」になる", t3);
    await page.screenshot({ path: path.join(OUT_DIR, "s3-dialog.png") });
    await runSend();
    const c3p = countDicom(recv);
    ok(c3p === nA + nB + nP, "S3: 届いた枚数＝A＋B＋P", { files: c3p, expected: nA + nB + nP });
    await closeSend();

    // ── S4: ツリーでシリーズを 1 つ外す（P は 2 シリーズ）
    const sP = await seriesOf(P);
    if (sP.length !== 2) { unmet("S4: 過去分が 2 シリーズになっていない", { series: sP.length }); }
    else {
      clearRecv();
      await openSend(page);
      await page.getByTestId("send-run").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(2500);
      await page.getByTestId(`send-study-check-${P}`).click();
      await page.waitForFunction((id) => (document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement | null)?.checked === true, `send-study-check-${P}`, { timeout: 10_000 });
      // P を選ぶとシリーズが読まれて自動で展開される。先頭のシリーズを外す。
      await page.waitForTimeout(500);
      const serBox = page.locator("label").filter({ has: page.locator('input[type="checkbox"]:checked') }).first().locator("input");
      await serBox.uncheck();
      await page.waitForTimeout(300);
      const t4 = await targetText();
      const m4 = t4.match(/studies: (\d+) \/ series: (\d+)|(\d+) スタディ \/ (\d+) シリーズ/);
      ok(Number(m4?.[1] ?? m4?.[3]) === 3 && Number(m4?.[2] ?? m4?.[4]) === 3, "S4: シリーズを 1 つ外すと「シリーズ 3」に減る", t4);
      await runSend();
      const c4 = countDicom(recv);
      ok(c4 === nA + nB + 1, "S4: 外したシリーズの 1 枚だけ減る（P は 1 枚）", { files: c4, expected: nA + nB + 1 });
      await closeSend();
    }
  } finally {
    console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`);
    await driver.stop();
    if (scpPid) { try { process.kill(scpPid); } catch { /* 既に終了 */ } }
    process.exitCode = fail > 0 || pending > 0 ? 1 : 0;
  }
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
