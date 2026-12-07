/*
 * 自動返送（GRAPHY が作った DICOM を、決めた送信先へ自動で送る）を実アプリ（Electron）で確かめる。
 * 受け手は手元の dcm4che `storescp`（ローカルのみ）。受け手のフォルダの DICOM 枚数と SOP UID で、何が届いたかを数える。
 *
 *   A 既定（オフ）: GSPS ⬇ で PR シリーズを作っても、受け手は 0 件（負例）
 *   B 設定画面を操作して送信先を選ぶ（確認なしでは保存されない）
 *     B1 取り込み直し（ingest）は送られない（負例）
 *     B2 GSPS ⬇ ＋ RT ⬇ → 受け手に 2 件・SOP UID が保管庫の PR と RTSTRUCT に一致
 *   C 受け手を止めて GSPS ⬇ → 設定画面に待ち 1 件 → 受け手を起こして［今すぐ再送］→ 受信・待ち 0
 *   D 受け手が CT しか受けない構成で GSPS ⬇ → 拒否 1（自動再試行されない）→ 知らせが出る → ［待ちを消す］
 *   E オフに戻して GSPS ⬇ → 送られない（負例）
 *
 * 実行（専用ポート・前景・xvfb）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     timeout 900 xvfb-run -a -s "-screen 0 1920x1200x24" npx tsx src/spike/autoSendCheck.ts
 * 前提: dcm4che（~/dcm4che-*）と pydicom のある python3。受け手の port は 18744（環境変数 AUTOSEND_RECV_PORT）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "auto-send-check");
const RECV_PORT = Number(process.env.AUTOSEND_RECV_PORT ?? 18744);
const HOST = "viewer2d-canvas-host";

function findDcm4che(): string | null {
  const home = os.homedir();
  for (const d of fs.readdirSync(home)) {
    if (d.startsWith("dcm4che-") && fs.existsSync(path.join(home, d, "bin", "storescp"))) return path.join(home, d);
  }
  return null;
}

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: unknown): void {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** フォルダ以下の DICOM（128 バイト目以降が DICM）のパス。 */
function dicomFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const fd = fs.openSync(p, "r");
        const b = Buffer.alloc(4);
        fs.readSync(fd, b, 0, 4, 128);
        fs.closeSync(fd);
        if (b.toString("latin1") === "DICM") out.push(p);
      }
    }
  };
  walk(dir);
  return out;
}
function readSops(files: string[]): Array<{ sop: string; modality: string }> {
  if (files.length === 0) return [];
  const out = execFileSync("python3", ["-I", "-c",
    "import sys,json,pydicom\nprint(json.dumps([{'sop':str(pydicom.dcmread(f,stop_before_pixels=True).SOPInstanceUID),'modality':str(pydicom.dcmread(f,stop_before_pixels=True).Modality)} for f in sys.argv[1:]]))",
    ...files], { encoding: "utf8" });
  return JSON.parse(out);
}
async function waitCount(dir: string, n: number, timeoutMs: number): Promise<number> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (dicomFiles(dir).length >= n) break;
    await sleep(500);
  }
  await sleep(1500); // 余分に届いていないか
  return dicomFiles(dir).length;
}

class Receiver {
  private p: ChildProcess | null = null;
  constructor(private bin: string, readonly dir: string) { fs.mkdirSync(dir, { recursive: true }); }
  start(ctOnly = false): void {
    const args = ["-b", `RECV@127.0.0.1:${RECV_PORT}`, "--directory", this.dir];
    if (ctOnly) {
      const props = path.join(OUT_DIR, "ct-only.properties");
      fs.writeFileSync(props, "Verification:ImplicitVRLittleEndian\nCTImageStorage:*\n");
      args.push("--sop-classes", props);
    } else {
      args.push("--accept-unknown");
    }
    this.p = spawn(this.bin, args, { stdio: "ignore" });
  }
  async stop(): Promise<void> {
    if (!this.p) return;
    const p = this.p;
    this.p = null;
    p.kill();
    await new Promise((r) => { p.once("exit", r); setTimeout(r, 3000); });
    await sleep(500);
  }
  clear(): void { for (const f of dicomFiles(this.dir)) fs.rmSync(f); }
}

interface Ser { seriesInstanceUid: string; modality: string }
async function json<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`GET ${url} → ${r.status}`);
  return (await r.json()) as T;
}
async function putSettings(port: number, body: Record<string, string>): Promise<void> {
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`PUT /api/settings → ${r.status}`);
}
interface AsStatus { aeTitle: string; enabled: boolean; pending: number; rejected: number; stalled: boolean; lastError: string | null; lastSentAt: number }
const asStatus = (port: number) => json<AsStatus>(`http://127.0.0.1:${port}/api/dicom/auto-send/status`);
async function waitStatus(port: number, pred: (s: AsStatus) => boolean, timeoutMs: number): Promise<AsStatus> {
  const t0 = Date.now();
  let s = await asStatus(port);
  while (!pred(s) && Date.now() - t0 < timeoutMs) { await sleep(700); s = await asStatus(port); }
  return s;
}

async function pickTool(p: Page, menu: "roi" | "measure", re: RegExp): Promise<void> {
  const id = `viewer2d-menu-${menu}`;
  const item = p.getByRole("button", { name: re }).first();
  await p.getByTestId(id).click();
  if (!(await item.isVisible({ timeout: 1500 }).catch(() => false))) await p.getByTestId(id).click();
  await item.click();
  await p.waitForTimeout(300);
}
const drag = (p: Page, fx: number, fy: number, dx: number, dy: number) => dragOnCanvasHost(p, HOST, dx, dy, 0, 10, { fracX: fx, fracY: fy });

async function openSettings(main: Page): Promise<void> {
  if (await main.getByTestId("settings-dialog").isVisible().catch(() => false)) return;
  await main.getByTestId("mainscreen-menu-system").click();
  await main.getByTestId("menu-item-settings").click();
  await main.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await main.getByTestId("settings-cat-dicomSend").click();
  await main.getByTestId("auto-send-section").waitFor({ state: "visible", timeout: 10_000 });
}
async function closeSettings(main: Page): Promise<void> {
  if (await main.getByTestId("settings-dialog").isVisible().catch(() => false)) {
    await main.getByTestId("dialog-close-button").click();
    await main.getByTestId("settings-dialog").waitFor({ state: "detached", timeout: 5000 });
  }
}

async function main(): Promise<void> {
  const dcm4che = findDcm4che();
  if (!dcm4che) { console.log("未達  dcm4che の storescp が無い（~/dcm4che-*/bin/storescp）"); process.exitCode = 1; return; }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rx = new Receiver(path.join(dcm4che, "bin", "storescp"), path.join(OUT_DIR, "recv"));
  rx.clear();
  const d = new DesktopDriver();
  await d.start();
  const main = d.page;
  try {
    const port = d.ports.http;
    console.log(`  reset: ${JSON.stringify(await resetDb(port))}`);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(port, "ct-basic"))}`);
    // 送信先の「登録」だけは前提の用意として API で行う（選んで保存する操作は画面で行う）
    await putSettings(port, { "roi.statsPlacement": "beside", "dicom.remoteAes": JSON.stringify([{ aeTitle: "RECV", host: "127.0.0.1", port: RECV_PORT, tls: false }]) });
    const studies = await json<Array<{ studyInstanceUid: string }>>(`http://127.0.0.1:${port}/api/studies`);
    const study = studies[0].studyInstanceUid;
    const seriesOf = () => json<Ser[]>(`http://127.0.0.1:${port}/api/studies/${study}/series`);
    const countMod = async (m: string) => (await seriesOf()).filter((s) => s.modality === m).length;

    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await v.waitForTimeout(3000);
    // ROI を 2 つ描く（長さ＝GSPS の対象、楕円＝RTSTRUCT と GSPS の対象）
    await pickTool(v, "measure", /^(長さ|Length)$/);
    await drag(v, 0.15, 0.15, 120, 0);
    await pickTool(v, "roi", /楕円 ROI|Ellipse ROI|Elliptical ROI/);
    await drag(v, 0.15, 0.30, 110, 70);
    await v.waitForTimeout(1500);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.getByTestId("roi-mgr-save").waitFor({ state: "visible", timeout: 10_000 });

    const exportGsps = async () => {
      const before = await countMod("PR");
      await v.getByTestId("roi-mgr-export-gsps").click();
      const t0 = Date.now();
      while ((await countMod("PR")) <= before && Date.now() - t0 < 25_000) await sleep(400);
      return (await countMod("PR")) > before;
    };
    const exportRt = async () => {
      const before = await countMod("RTSTRUCT");
      await v.getByTestId("roi-mgr-export-rt").click();
      const t0 = Date.now();
      while ((await countMod("RTSTRUCT")) <= before && Date.now() - t0 < 25_000) await sleep(400);
      return (await countMod("RTSTRUCT")) > before;
    };
    const sopsOfModality = async (m: string): Promise<string[]> => {
      const out: string[] = [];
      for (const se of (await seriesOf()).filter((s) => s.modality === m)) {
        const insts = await json<Array<{ sopInstanceUid: string }>>(`http://127.0.0.1:${port}/api/studies/${study}/series/${se.seriesInstanceUid}/instances`);
        out.push(...insts.map((i) => i.sopInstanceUid));
      }
      return out;
    };

    rx.start();
    await sleep(1500);

    console.log("\n[A] 既定（オフ）では送らない");
    ok((await asStatus(port)).enabled === false, "既定は自動返送オフ");
    ok(await exportGsps(), "GSPS ⬇ で PR シリーズができる");
    ok((await waitCount(rx.dir, 1, 6000)) === 0, "オフのまま作った PR は受け手へ届かない（負例）", dicomFiles(rx.dir).length);

    console.log("\n[B] 設定画面で送信先を選ぶ");
    await openSettings(main);
    ok(await main.getByTestId("auto-send-off").isVisible(), "設定欄は「オフ」と表示");
    await main.getByTestId("auto-send-ae").selectOption("RECV");
    await main.getByTestId("auto-send-save").click();
    await main.waitForTimeout(600);
    ok((await asStatus(port)).enabled === false, "確認にチェックなしでは保存されない（負例）");
    await main.getByTestId("auto-send-confirm").check();
    await main.getByTestId("auto-send-save").click();
    const s1 = await waitStatus(port, (s) => s.enabled, 8000);
    ok(s1.enabled && s1.aeTitle === "RECV", "確認して保存すると有効になる", s1);
    await main.getByTestId("auto-send-section").scrollIntoViewIfNeeded();
    await main.waitForTimeout(300);
    await main.screenshot({ path: path.join(OUT_DIR, "1-settings-on.png") });
    await closeSettings(main);

    // B1: 取り込みは送らない
    await importFixtureCategory(port, "ct-basic");
    ok((await waitCount(rx.dir, 1, 5000)) === 0, "B1 取り込み直し（ingest）は送られない（負例）", dicomFiles(rx.dir).length);

    // B2: 作ったものは送る
    const prBefore = new Set(await sopsOfModality("PR"));
    ok(await exportGsps(), "GSPS ⬇");
    ok(await exportRt(), "RT ⬇");
    const n2 = await waitCount(rx.dir, 2, 30_000);
    ok(n2 === 2, "B2 受け手に 2 件（PR と RTSTRUCT だけ。CT は来ない）", n2);
    const got = readSops(dicomFiles(rx.dir));
    const prNew = (await sopsOfModality("PR")).filter((s) => !prBefore.has(s));
    const rtAll = await sopsOfModality("RTSTRUCT");
    ok(got.some((g) => g.modality === "PR" && prNew.includes(g.sop)), "受け手の PR の SOP UID が、保管庫の新しい PR と一致");
    ok(got.some((g) => g.modality === "RTSTRUCT" && rtAll.includes(g.sop)), "受け手の RTSTRUCT の SOP UID が、保管庫の RTSTRUCT と一致");
    ok(got.every((g) => g.modality !== "CT"), "取り込んだ CT は 1 枚も送られていない");
    const s2 = await waitStatus(port, (s) => s.pending === 0, 10_000);
    ok(s2.pending === 0 && s2.rejected === 0 && s2.lastSentAt > 0, "待ちは 0・最後に送った時刻が入る", s2);

    console.log("\n[C] 受け手の停止 → 待ち → 再開で再送");
    await rx.stop();
    rx.clear();
    ok(await exportGsps(), "受け手停止中に GSPS ⬇");
    // 積んだ直後（最初の送信を試す前）の状態を拾わないよう、最初の失敗の理由が付くまで待つ
    const s3 = await waitStatus(port, (s) => s.pending >= 1 && !!s.lastError, 30_000);
    ok(s3.pending === 1 && s3.rejected === 0, "待ちが 1 件（再試行待ち）", s3);
    ok(!!s3.lastError, "直近のエラー（接続失敗）が残る", s3.lastError);
    await openSettings(main);
    await main.waitForTimeout(6000); // 設定欄は 5 秒ごとに状態を取り直す
    ok((await main.getByTestId("auto-send-pending").textContent()) === "1", "設定欄の「待ち」が 1");
    await main.getByTestId("auto-send-section").scrollIntoViewIfNeeded();
    await main.waitForTimeout(300);
    await main.screenshot({ path: path.join(OUT_DIR, "2-settings-pending.png") });
    rx.start();
    await sleep(1500);
    await main.getByTestId("auto-send-retry").click();
    ok((await waitCount(rx.dir, 1, 30_000)) === 1, "受け手を起こして［今すぐ再送］→ 1 件届く", dicomFiles(rx.dir).length);
    const s4 = await waitStatus(port, (s) => s.pending === 0, 10_000);
    ok(s4.pending === 0, "待ちが 0 に戻る", s4);
    await closeSettings(main);

    console.log("\n[D] 相手が受け付けない（CT 以外を拒否）");
    await rx.stop();
    rx.clear();
    rx.start(true);
    await sleep(1500);
    ok(await exportGsps(), "拒否する受け手へ GSPS ⬇");
    const s5 = await waitStatus(port, (s) => s.rejected >= 1, 30_000);
    ok(s5.rejected === 1 && s5.pending === 0, "REJECTED が 1 件（待ちではない）", s5);
    ok(dicomFiles(rx.dir).length === 0, "拒否した受け手には何も保存されない");
    await sleep(35_000); // 周期（30 秒）を 1 回以上またぐ
    const s6 = await asStatus(port);
    ok(s6.rejected === 1 && s6.pending === 0, "35 秒後も REJECTED のまま（自動では再試行しない）", s6);
    // 知らせ（60 秒ごとの取得）
    await main.getByTestId("auto-send-notice").waitFor({ state: "visible", timeout: 75_000 }).catch(() => undefined);
    ok(await main.getByTestId("auto-send-notice").isVisible().catch(() => false), "知らせが出る");
    await main.screenshot({ path: path.join(OUT_DIR, "3-notice.png") });
    await openSettings(main);
    await main.waitForTimeout(6000);
    await main.getByTestId("auto-send-clear").click();
    await main.getByTestId("auto-send-clear-ok").click();
    const s7 = await waitStatus(port, (s) => s.rejected === 0 && s.pending === 0, 10_000);
    ok(s7.rejected === 0 && s7.pending === 0, "［待ちを消す］で 0 件", s7);

    console.log("\n[E] オフに戻す");
    await rx.stop();
    rx.clear();
    rx.start();
    await sleep(1500);
    await main.getByTestId("auto-send-ae").selectOption("");
    await main.getByTestId("auto-send-save").click();
    const s8 = await waitStatus(port, (s) => !s.enabled, 8000);
    ok(!s8.enabled, "オフにできる", s8);
    await closeSettings(main);
    ok(await exportGsps(), "オフで GSPS ⬇");
    ok((await waitCount(rx.dir, 1, 6000)) === 0, "オフに戻した後は送られない（負例）", dicomFiles(rx.dir).length);
    ok((await asStatus(port)).pending === 0, "待ちにも積まれていない");
  } finally {
    await rx.stop();
    await d.stop();
  }
  console.log(`\n結果: 合格 ${pass} / 失敗 ${fail}`);
  if (fail > 0) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
