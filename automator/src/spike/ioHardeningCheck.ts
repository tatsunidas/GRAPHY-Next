/*
 * 通信・取り込みの強化（NIfTI の面内の向き・非有限の scl・DICOMweb 送信・通信先ごとの通信条件）を実アプリで確かめる。
 * 実行: cd automator && node <roadmap>/scripts/lane_run.mjs b -- npx tsx src/spike/ioHardeningCheck.ts
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "io-hardening-check");
const { check, summary } = createChecker();
const NX = 16, NY = 12, NZ = 4;

/** RAS の標準の向き（対角が正）の float32 NIfTI。i<4・j<4 の角に明るい印を置く（左右・前後の入れ替わりが見える）。 */
function writeNifti(file: string, slope: number, inter: number): void {
  const b = Buffer.alloc(352 + NX * NY * NZ * 4);
  b.writeInt32LE(348, 0);
  [3, NX, NY, NZ, 1, 1, 1, 1].forEach((v, i) => b.writeInt16LE(v, 40 + i * 2));
  b.writeInt16LE(16, 70); b.writeInt16LE(32, 72);
  [1, 1, 1, 2.5, 0, 0, 0, 0].forEach((v, i) => b.writeFloatLE(v, 76 + i * 4));
  b.writeFloatLE(352, 108); b.writeFloatLE(slope, 112); b.writeFloatLE(inter, 116);
  b.writeInt16LE(1, 254); // sform_code
  [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 2.5, 0]].forEach((row, r) => row.forEach((v, i) => b.writeFloatLE(v, 280 + r * 16 + i * 4)));
  b.write("n+1\0", 344, "latin1");
  let o = 352;
  for (let z = 0; z < NZ; z++) for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
    b.writeFloatLE(x < 4 && y < 4 ? 1000 : 100 + x + y, o); o += 4;
  }
  fs.writeFileSync(file, b);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver();
  const stow = { auth: null as string | null, path: "", hits: 0 };
  const srv = http.createServer((req, res) => {
    stow.auth = req.headers.authorization ?? null; stow.path = req.url ?? ""; stow.hits++;
    req.resume();
    req.on("end", () => {
      const body = JSON.stringify({ "00081198": { vr: "SQ", Value: [{ "00081155": { vr: "UI", Value: ["9.9.1"] }, "00081197": { vr: "US", Value: [43264] } }] } });
      res.writeHead(202, { "Content-Type": "application/dicom+json" }); res.end(body);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const stowPort = (srv.address() as { port: number }).port;
  try {
    await d.start();
    const page = d.page;
    page.on("dialog", (x) => void x.accept());
    const port = d.ports.http;
    const base = `http://127.0.0.1:${port}`;
    await resetDb(port);

    // 1) NIfTI の面内の向き
    const nii = path.join(OUT, "ras.nii");
    writeNifti(nii, 1, 0);
    const imp = async (f: string, pid: string) => (await (await fetch(`${base}/api/nifti/import`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: f, modality: "MR", patientId: pid, patientName: `${pid}^X`, seriesDescription: pid }) })).json()) as { studyInstanceUid: string; seriesInstanceUid: string; imported: number; pixelConversion: string; error: string | null };
    const r = await imp(nii, "RASORIENT");
    check(!r.error && r.imported === NZ, "RAS の NIfTI を取り込めた", r);
    const lay = (await (await fetch(`${base}/api/studies/${r.studyInstanceUid}/series/${r.seriesInstanceUid}/layout`)).json()) as { imageOrientationPatient?: number[]; zSpatial?: Array<{ position?: number[] } | number[]> };
    check(JSON.stringify(lay.imageOrientationPatient?.map((v) => Math.abs(v) < 1e-6 ? 0 : v)) === "[1,0,0,0,1,0]", "IOP は標準の (1,0,0,0,1,0)", lay.imageOrientationPatient);
    console.log(`    zSpatial[0]=${JSON.stringify(lay.zSpatial?.[0])}`);

    // 2) 非有限の scl
    const nn = path.join(OUT, "nan.nii");
    writeNifti(nn, NaN, NaN);
    const r2 = await imp(nn, "NANSCL");
    check(!r2.error && /有限でない/.test(r2.pixelConversion), "scl が NaN でも取り込め、要約に「有限でない」が出る", r2.pixelConversion);

    // 画面
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill(""); await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${r.studyInstanceUid}"]`).click();
    await page.locator(`[data-testid="series-row-${r.seriesInstanceUid}"]`).click();
    const viewer = await d.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await viewer.waitForTimeout(3000);
    await viewer.screenshot({ path: path.join(OUT, "nifti-orientation.png") });
    await viewer.close();

    // 3) DICOMweb 送信（検査データを用意して送信ダイアログを開く）
    await page.getByTestId("search-submit-button").click();
    await page.waitForTimeout(800);
    const target = page.locator(`[data-testid="study-row-${r2.studyInstanceUid}"]`);
    await page.locator(`[data-testid="study-check-${r2.studyInstanceUid}"]`).check();
    await page.getByTestId("mainscreen-menu-file").click();
    await page.getByTestId("menu-item-send").click();
    await page.getByTestId("send-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(OUT, "send-default.png") });
    check(await page.getByTestId("send-stow-url").count() === 0, "既定は従来の送り方（STOW の欄は出ない）");
    await page.getByTestId("send-proto-stow").click();
    check(await page.getByTestId("send-stow-token").getAttribute("type") === "password", "トークン欄は伏せ字");
    await page.getByTestId("send-stow-url").fill(`http://127.0.0.1:${stowPort}/dicom-web`);
    await page.getByTestId("send-stow-token").fill("SPIKE-TOKEN");
    await page.screenshot({ path: path.join(OUT, "send-stow-filled.png") });
    await page.getByTestId("send-run").click();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, "send-stow-result.png") });
    check(stow.hits >= 1 && stow.auth === "Bearer SPIKE-TOKEN" && stow.path === "/dicom-web/studies", "宛先が Bearer トークンつきで /studies を受けた", stow);
    check((await page.getByTestId("send-dialog").innerText()).includes("9.9.1"), "失敗した SOP の UID が画面に出る");
    const stored = await page.evaluate("JSON.stringify(Object.entries(localStorage))") as string;
    check(!stored.includes("SPIKE-TOKEN"), "トークンが localStorage に残らない");
    const sett = await (await fetch(`${base}/api/settings`)).text();
    check(!sett.includes("SPIKE-TOKEN"), "トークンが設定ストアに残らない");
    await page.getByTestId("dialog-close-button").click();

    // 4) 通信先ごとの通信条件
    await fetch(`${base}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "dicom.remoteAes": JSON.stringify([{ aeTitle: "RECV", host: "127.0.0.1", port: 18744, tls: false }]) }) });
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("settings-cat-dicomSend").click();
    await page.getByTestId("net-open-0").waitFor({ state: "visible", timeout: 10_000 });
    await page.screenshot({ path: path.join(OUT, "remote-ae-closed.png") });
    await page.getByTestId("net-open-0").click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, "remote-ae-net-open.png") });
    check(await page.getByTestId("nodes-export").isVisible(), "ノード一覧の書き出し・取り込みのボタンがある");
  } finally {
    srv.close();
    await d.stop().catch(() => {});
  }
  summary();
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
