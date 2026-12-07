/*
 * 「キー画像のみ」の送信・書き出し（下書きのキー画像を含む）の実機検証スパイク。
 * 本物の Electron ＋ 本物の backend ＋ ct-basic ＋ MG（キー画像なしの別スタディ）。
 * 受け手は手元の dcm4che `storescp`。届いた・書き出した DICOM を python3(pydicom) で開き、SOP Instance UID の集合を
 * 登録したキー画像の集合と突き合わせる（画面の件数は API の件数と別経路で比べる）。
 * キー画像の登録そのものは keyImageCheck.ts（K キー・メニュー）で検証済みなので、ここは API で下書きに入れる。
 *
 *   K1 前提: 登録は下書きだけ（確定済みレポートなし）。API の key-images が登録した 2 枚を返す
 *   K2 書き出し（既定の経路）: チェックを触らなければ全件。「キー画像のみ」は ON にして初めて絞る
 *   K3 書き出し 正例: ON → 出力の SOP 集合＝登録した 2 枚（KO なし）。ツリーは無効表示
 *   K4 書き出し 負例: キー画像の無いスタディだけ → チェックは押せない。両方チェック＋ON → MG は出ない
 *   K5 送信 正例: 「キー画像のみ」→ 受け手に届いた SOP 集合＝登録した 2 枚（下書きのキー画像が届く）
 *   K6 送信 負例: キー画像の無いスタディだけ → チェックは押せず、受け手は空のまま
 *   K7 API 負例: 該当 SOP が無い選択は 409（ジョブ・ZIP とも）、出力は作られない
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18940 GRAPHY_AUTOMATOR_SCP_PORT=18941 GRAPHY_AUTOMATOR_VITE_PORT=18943 \
 *     SEND_CHECK_RECV_PORT=18944 timeout 900 npx tsx src/spike/keyImageExportCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "key-image-export-check");
const RECV_PORT = Number(process.env.SEND_CHECK_RECV_PORT ?? 18944);
const MG = path.join(os.homedir(), "graphy-demo-samples", "MG_CC_L_LEE_IR87a.dcm");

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
function findStorescp(): string | null {
  const home = os.homedir();
  for (const d of fs.readdirSync(home)) {
    const p = path.join(home, d, "bin", "storescp");
    if (d.startsWith("dcm4che-") && fs.existsSync(p)) return p;
  }
  return null;
}
/** フォルダ以下の DICOM（DICOMDIR 以外）の SOP Instance UID を、pydicom で開いて集める。 */
function sopsIn(dir: string): string[] {
  const r = spawnSync("python3", ["-I", "-c", `
import pydicom, sys, os, json
out = []
for root, _, files in os.walk(sys.argv[1]):
    for f in files:
        if f in ("DICOMDIR", "README.txt") or "VIEWER" in root: continue
        p = os.path.join(root, f)
        try:
            ds = pydicom.dcmread(p, stop_before_pixels=True)
            out.append(str(ds.SOPInstanceUID))
        except Exception:
            pass
print(json.dumps(sorted(out)))
`, dir], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error("pydicom で読めない: " + r.stderr.slice(0, 200));
  return JSON.parse(r.stdout) as string[];
}
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const storescp = findStorescp();
  if (!storescp) { unmet("dcm4che の storescp が無い（~/dcm4che-*/bin/storescp）"); process.exit(1); }
  if (!fs.existsSync(MG)) { unmet("MG のサンプルが無い", MG); process.exit(1); }
  const recv = path.join(OUT_DIR, "recv");
  fs.mkdirSync(recv, { recursive: true });
  const scp: ChildProcess = spawn(storescp, ["-b", `RECV@127.0.0.1:${RECV_PORT}`, "--directory", recv, "--accept-unknown"], { stdio: "ignore" });
  console.log("storescp pid", scp.pid, "port", RECV_PORT);

  const driver = new DesktopDriver();
  await driver.start();
  const page: Page = driver.page;
  page.on("dialog", (d) => { void d.accept().catch(() => {}); });
  const api = `http://127.0.0.1:${driver.ports.http}`;
  const J = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(api + p, init);
    if (!r.ok) throw new Error(`${p} → ${r.status}`);
    return (await r.json()) as T;
  };
  try {
    console.log("reset-db:", JSON.stringify(await resetDb(driver.ports.http)));
    await importFixtureCategory(driver.ports.http, "ct-basic");
    await importPaths(driver.ports.http, [MG]);

    const studies = await J<{ studyInstanceUid: string; patientId: string; numberOfInstances: number; modality: string | null }[]>("/api/studies");
    const mg = studies.find((s) => s.numberOfInstances === 1);
    const ct = studies.find((s) => s !== mg);
    if (studies.length !== 2 || !mg || !ct) { unmet("スタディがちょうど 2 つ（ct-basic と MG）にならない", studies.length); return; }
    const series = await J<{ seriesInstanceUid: string }[]>(`/api/studies/${ct.studyInstanceUid}/series`);
    const insts = await J<{ sopInstanceUid: string }[]>(`/api/studies/${ct.studyInstanceUid}/series/${series[0].seriesInstanceUid}/instances`);
    if (insts.length < 4) { unmet("ct-basic の最初のシリーズが 4 枚未満", insts.length); return; }
    const keySops = [insts[1].sopInstanceUid, insts[3].sopInstanceUid];
    const nCT = ct.numberOfInstances;

    // 下書きのレポートにキー画像を 2 件入れる（確定はしない＝下書きだけの状態）。
    const rep = await J<{ id: string }>("/api/reports", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ patientId: ct.patientId, studyInstanceUid: ct.studyInstanceUid, bodyMarkdown: "x" }) });
    await J(`/api/reports/${rep.id}`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyImages: keySops.map((s, i) => ({ sopInstanceUid: s, seriesInstanceUid: series[0].seriesInstanceUid, sortOrder: i })) }) });

    // ── K1 前提
    const list = await J<{ status: string }[]>(`/api/reports?studyUid=${ct.studyInstanceUid}`);
    ok(list.length === 1 && list[0].status === "DRAFT", "K1: レポートは下書き 1 つだけ（確定済みなし）", list);
    const ks = await J<{ images: { sop: string }[]; kos: unknown[] }>(`/api/reports/key-images?studyUid=${ct.studyInstanceUid}`);
    ok(sameSet(ks.images.map((i) => i.sop), keySops) && ks.kos.length === 0, "K1: API の key-images が登録した 2 枚（KO なし）", ks);
    const ksNoDraft = await J<{ images: unknown[] }>(`/api/reports/key-images?studyUid=${ct.studyInstanceUid}&includeDraft=false`);
    ok(ksNoDraft.images.length === 0, "K1 負例: 下書きを除く指定では 0 件（下書きを含めるのが効いている）", ksNoDraft);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForMainScreenReady(page);
    const agree = page.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 2500 }).catch(() => false)) await agree.click();
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().waitFor({ state: "visible", timeout: 20_000 });
    const chk = (u: string) => page.getByTestId(`study-check-${u}`);
    const dest = path.join(OUT_DIR, "dest");
    fs.mkdirSync(dest, { recursive: true });
    await driver.mockNativeDirectoryPicker(dest);

    const openExport = async () => {
      await page.getByRole("button", { name: /^\W*(Export|エクスポート)$/ }).first().click();
      await page.getByTestId("export-run").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForFunction(() => !/Loading|読み込み中/.test(document.querySelector('[data-testid="export-run"]')?.parentElement?.innerText ?? ""), null, { timeout: 15_000 });
      await page.waitForTimeout(800); // キー画像の件数の取得
    };
    const runExport = async (): Promise<string> => {
      const before = new Set(fs.readdirSync(dest));
      await page.getByTestId("export-run").click();
      await page.getByTestId("export-done").waitFor({ state: "visible", timeout: 120_000 });
      await page.waitForTimeout(1500);
      const made = fs.readdirSync(dest).filter((n) => !before.has(n));
      return made.length === 1 ? path.join(dest, made[0]) : "";
    };
    const closeExport = async () => {
      await page.getByRole("button", { name: /^(Close|閉じる)$/ }).last().click();
      await page.getByTestId("export-run").waitFor({ state: "hidden", timeout: 10_000 });
    };

    // ── K2 既定の経路: チェックを触らない → 全件
    await chk(ct.studyInstanceUid).check();
    await openExport();
    const keyBox = page.getByTestId("export-key-only");
    ok(!(await keyBox.isChecked()), "K2: 「キー画像のみ」は既定で OFF");
    const out2 = await runExport();
    ok(out2 !== "" && sopsIn(out2).length === nCT, "K2: 既定のまま書き出すと全件（キー画像のみに絞らない）", { files: out2 ? sopsIn(out2).length : -1, expected: nCT });
    await closeExport();

    // ── K3 正例: ON
    await openExport();
    const countText = (await page.getByTestId("export-key-count").textContent()) ?? "";
    ok(new RegExp(`\\b${keySops.length}\\b`).test(countText), "K3: 画面の件数が API の件数（2）と一致", countText);
    ok(await keyBox.isEnabled(), "K3: 下書きだけでも「キー画像のみ」が押せる");
    ok(await page.getByTestId("export-key-ko").isChecked(), "K3: キー画像があれば「キーオブジェクトも含める」が出て既定 ON");
    await keyBox.check();
    await page.screenshot({ path: path.join(OUT_DIR, "k3-export-dialog.png") });
    const out3 = await runExport();
    ok(out3 !== "" && sameSet(sopsIn(out3), keySops), "K3: 出力の SOP 集合＝登録したキー画像 2 枚", { got: out3 ? sopsIn(out3).length : -1 });
    await closeExport();

    // ── K4 負例: キー画像の無いスタディだけ / 両方チェック
    await chk(ct.studyInstanceUid).uncheck();
    await chk(mg.studyInstanceUid).check();
    await openExport();
    ok(await page.getByTestId("export-key-only").isDisabled(), "K4: キー画像の無いスタディだけなら「キー画像のみ」は押せない（負例）");
    ok((await page.getByTestId("export-key-ko").count()) === 0, "K4: キー画像が無いときは「キーオブジェクトも含める」を出さない（負例）");
    await page.screenshot({ path: path.join(OUT_DIR, "k4-export-no-key.png") });
    await closeExport();
    await chk(ct.studyInstanceUid).check();
    await openExport();
    await page.getByTestId("export-key-only").check();
    const out4 = await runExport();
    ok(out4 !== "" && sameSet(sopsIn(out4), keySops), "K4: 両方チェック＋ON → MG は出ない（キー画像の 2 枚だけ）", { got: out4 ? sopsIn(out4).length : -1 });
    await closeExport();

    // ── K5 送信 正例
    await chk(mg.studyInstanceUid).uncheck();
    const sendKeyBox = () => page.locator("label").filter({ hasText: /キー画像のみ|key images only/i }).locator("input[type=checkbox]").first();
    const openSend = async () => {
      await page.getByRole("button", { name: /^\W*(Send|送信)$/ }).first().click();
      await page.getByTestId("send-run").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(1200);
    };
    const runSend = async () => {
      await page.getByTestId("send-ae-title").fill("RECV");
      await page.getByTestId("send-host").fill("127.0.0.1");
      await page.getByTestId("send-port").fill(String(RECV_PORT));
      await page.getByTestId("send-run").click();
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => { const b = document.querySelector('[data-testid="send-run"]') as HTMLButtonElement | null; return !!b && !b.disabled; }, null, { timeout: 120_000 });
      await page.waitForTimeout(2500);
    };
    await openSend();
    ok(await sendKeyBox().isEnabled(), "K5: 下書きだけでも送信の「キー画像のみ」が押せる");
    await sendKeyBox().check();
    await page.screenshot({ path: path.join(OUT_DIR, "k5-send-dialog.png") });
    await runSend();
    ok(sameSet(sopsIn(recv), keySops), "K5: 受け手に届いた SOP 集合＝登録したキー画像 2 枚", { got: sopsIn(recv).length });
    await page.getByTestId("dialog-close-button").click();
    await page.getByTestId("send-run").waitFor({ state: "hidden", timeout: 10_000 });

    // ── K6 送信 負例
    for (const f of fs.readdirSync(recv)) fs.rmSync(path.join(recv, f), { recursive: true, force: true });
    await chk(ct.studyInstanceUid).uncheck();
    await chk(mg.studyInstanceUid).check();
    await openSend();
    ok(await sendKeyBox().isDisabled(), "K6: キー画像の無いスタディだけなら送信の「キー画像のみ」は押せない（負例）");
    ok((await page.getByTestId("send-key-ko").count()) === 0, "K6: キー画像が無いときは「キーオブジェクトも送る」を出さない（負例）");
    ok(sopsIn(recv).length === 0, "K6: 受け手は空のまま");
    await page.getByTestId("dialog-close-button").click();

    // ── K7 API 負例: 0 件は 409
    const none = { selections: [{ studyUid: ct.studyInstanceUid, seriesUids: [series[0].seriesInstanceUid], sopUids: ["no.such.sop"] }] };
    const before = fs.readdirSync(dest).length;
    const rj = await fetch(`${api}/api/export/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...none, includePortableViewer: false, zip: false, destination: dest }) });
    const rz = await fetch(`${api}/api/export/zip`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...none, includeDicomDir: false, includePortableViewer: false, includeReadme: false }) });
    ok(rj.status === 409 && rz.status === 409, "K7: 該当 SOP が無い選択は、ジョブも ZIP も 409", { job: rj.status, zip: rz.status });
    ok(fs.readdirSync(dest).length === before, "K7: 出力は作られない");
  } finally {
    console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`);
    await driver.stop();
    if (scp.pid) { try { process.kill(scp.pid); } catch { /* 既に終了 */ } }
    process.exitCode = fail > 0 || pending > 0 ? 1 : 0;
  }
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
