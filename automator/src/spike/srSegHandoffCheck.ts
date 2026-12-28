/*
 * プラグインから渡した「計測 SR の frameNumber・shape」と「SEG の trackingId」が、保管された DICOM に届くことを実アプリで確かめる。
 * 実行: cd automator && node <roadmap>/scripts/lane_run.mjs b -- npx tsx src/spike/srSegHandoffCheck.ts
 * 前提: pydicom のある python（GRAPHY_TEST_PYTHON か python）。データは合成（多フレームの 3 枚・4 スライスの NIfTI）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "sr-seg-handoff-check");
const PLUGIN_ID = "sr-seg-handoff-probe";
const { check, summary } = createChecker();
const NX = 8, NY = 6, NZ = 4;
const MF_SOP = "1.2.826.0.1.3680043.8.498.7700000000000000000000000000000001";

const MAKE_MF = `
import sys, pydicom, numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid
SC = '1.2.840.10008.5.1.4.1.1.7.2'
ds = Dataset(); ds.file_meta = FileMetaDataset(); ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
ds.file_meta.MediaStorageSOPClassUID = SC; ds.SOPClassUID = SC; ds.SOPInstanceUID = sys.argv[2]; ds.file_meta.MediaStorageSOPInstanceUID = sys.argv[2]
ds.StudyInstanceUID = generate_uid(); ds.SeriesInstanceUID = generate_uid()
ds.PatientName = 'MULTI^FRAME'; ds.PatientID = 'MFSR1'; ds.Modality = 'OT'; ds.StudyDate = '20261228'; ds.SeriesNumber = 1; ds.InstanceNumber = 1
ds.ConversionType = 'WSD'; ds.NumberOfFrames = 3; ds.Rows = 16; ds.Columns = 16
ds.BitsAllocated = 8; ds.BitsStored = 8; ds.HighBit = 7; ds.PixelRepresentation = 0; ds.SamplesPerPixel = 1; ds.PhotometricInterpretation = 'MONOCHROME2'
ds.PixelData = (np.arange(3*16*16, dtype=np.uint8)).tobytes()
pydicom.dcmwrite(sys.argv[1], ds, enforce_file_format=True)
`;

function writeNifti(file: string): void {
  const b = Buffer.alloc(352 + NX * NY * NZ * 2);
  b.writeInt32LE(348, 0);
  [3, NX, NY, NZ, 1, 1, 1, 1].forEach((v, i) => b.writeInt16LE(v, 40 + i * 2));
  b.writeInt16LE(4, 70); b.writeInt16LE(16, 72);
  [1, 1, 1, 2.5, 0, 0, 0, 0].forEach((v, i) => b.writeFloatLE(v, 76 + i * 4));
  b.writeFloatLE(352, 108); b.writeFloatLE(1, 112); b.writeFloatLE(0, 116);
  b.writeInt16LE(1, 254);
  [[-1, 0, 0, 0], [0, -1, 0, 0], [0, 0, 2.5, 0]].forEach((row, r) => row.forEach((v, i) => b.writeFloatLE(v, 280 + r * 16 + i * 4)));
  b.write("n+1\0", 344, "latin1");
  for (let i = 0; i < NX * NY * NZ; i++) b.writeInt16LE(100 + i, 352 + i * 2);
  fs.writeFileSync(file, b);
}

const PROBE_UI = `
export async function activate(host) {
  const t = (host.getTargets() || [])[0];
  const api = {};
  window.__api = api;
  api.seg = async (opt) => {
    const ref = { seriesUid: t.seriesUid, studyUid: t.studyUid };
    const vol = await host.loadVolume(ref);
    const n = vol.dims[0] * vol.dims[1] * vol.dims[2];
    const a = new Uint8Array(n); a[0] = 1;
    const b = new Uint8Array(n); b[5] = 1;
    const segments = [{ label: "A", data: a }];
    if (opt.two) segments.push({ label: "B", data: b });
    const req = { reference: ref, grid: { dims: vol.dims, spacing: vol.spacing, ipp: vol.ipp, iop: vol.iop, sliceStep: vol.sliceStep }, seriesDescription: "handoff seg", segments };
    if (opt.tracking) req.trackingId = opt.tracking;
    return host.saveSegmentation(req);
  };
  api.sr = (opt) => host.saveStructuredReport(undefined, {
    seriesDescription: "handoff sr",
    groups: [{ trackingId: "LES-1", sopInstanceUid: opt.sop, seriesInstanceUid: t.seriesUid, frameNumber: opt.frame,
      shape: opt.shape, measurements: [{ type: "longAxis", value: 12 }] }],
  });
}
`;

async function save(page: Page, call: string): Promise<{ ok: boolean; error?: string; seriesInstanceUid?: string; sopInstanceUid?: string }> {
  await page.evaluate(`(function(){ window.__r = (${call}).then(function(v){return v;}, function(e){return {ok:false,error:String(e)};}); return true; })()`);
  const dlg = page.getByTestId("plugin-save-confirm");
  const shown = await dlg.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  if (shown) {
    await page.screenshot({ path: path.join(OUT, `confirm-${Date.now()}.png`) });
    await page.getByTestId("plugin-save-confirm-button").click();
  }
  return (await page.evaluate("window.__r")) as never;
}

async function tags(http: number, st: string, se: string, sop: string): Promise<{ name: string; value: string }[]> {
  return (await (await fetch(`http://127.0.0.1:${http}/api/studies/${st}/series/${se}/instances/${sop}/tags`)).json()) as never;
}

async function openViewer(d: DesktopDriver, st: string, se: string): Promise<Page> {
  const page = d.page;
  const dates = page.locator('input[type="date"]');
  await dates.nth(0).fill(""); await dates.nth(1).fill("");
  await page.getByTestId("search-submit-button").click();
  await page.locator(`[data-testid="study-row-${st}"]`).click();
  await page.locator(`[data-testid="series-row-${se}"]`).click();
  const v = await d.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
  await v.waitForTimeout(2500);
  await v.getByTestId("viewer2d-menu-plugins").click();
  await v.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
  await v.waitForFunction(() => !!(window as unknown as { __api?: unknown }).__api, null, { timeout: 30_000 });
  return v;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const nii = path.join(OUT, "vol.nii"); writeNifti(nii);
  const mf = path.join(OUT, "mf.dcm");
  const py = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python", ["-c", MAKE_MF, mf, MF_SOP], { encoding: "utf8" });
  if (py.status !== 0) throw new Error(py.stderr);
  const probeDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(probeDir, { recursive: true, force: true }); fs.mkdirSync(probeDir, { recursive: true });
  fs.writeFileSync(path.join(probeDir, "plugin.json"), JSON.stringify({ id: PLUGIN_ID, name: "SR/SEG handoff probe", version: "0.0.1", engines: { graphy: ">=0.2.0" }, contributes: ["viewer2d.menu"], ui: "ui.js", permissions: ["read-pixels"] }));
  fs.writeFileSync(path.join(probeDir, "ui.js"), PROBE_UI);

  const d = new DesktopDriver();
  try {
    await d.start();
    const page = d.page;
    page.on("dialog", (x) => void x.accept());
    const http = d.ports.http;
    const base = `http://127.0.0.1:${http}`;
    await resetDb(http);
    const imp = (await (await fetch(`${base}/api/nifti/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: nii, modality: "MR", patientId: "SEGH1", patientName: "Seg^H", seriesDescription: "vol" }) })).json()) as { studyInstanceUid: string; seriesInstanceUid: string; error: string | null };
    check(!imp.error, "合成の NIfTI（4 スライス）を取り込めた", imp);
    const job = (await (await fetch(`${base}/api/import/paths/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: [mf] }) })).json()) as { jobId: string };
    for (let i = 0; i < 60; i++) {
      const s = (await (await fetch(`${base}/api/import/paths/jobs/${job.jobId}`)).json()) as { state?: string };
      if (s.state === "DONE") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientId: string }[];
    const mfStudy = studies.find((s) => s.patientId === "MFSR1")!.studyInstanceUid;
    const mfSeries = ((await (await fetch(`${base}/api/studies/${mfStudy}/series`)).json()) as { seriesInstanceUid: string }[])[0].seriesInstanceUid;
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    // --- SEG ---
    console.log("\n[SEG] 追跡 ID");
    const v1 = await openViewer(d, imp.studyInstanceUid, imp.seriesInstanceUid);
    const neg = await save(v1, `window.__api.seg({ two: true, tracking: "LES-1" })`);
    check(neg.ok === false && /1 つのときだけ/.test(neg.error ?? ""), "負例: 前景のあるセグメントが 2 つ + trackingId は、確認ダイアログの前に断られる", neg);
    const withId = await save(v1, `window.__api.seg({ tracking: "LES-1" })`);
    check(withId.ok === true && !!withId.sopInstanceUid, "1 セグメント + trackingId を保存できた", withId);
    if (withId.seriesInstanceUid && withId.sopInstanceUid) {
      const t = await tags(http, imp.studyInstanceUid, withId.seriesInstanceUid, withId.sopInstanceUid);
      const dump = t.map((r) => `${r.name}=${r.value}`).join("\n");
      check(/TrackingID=LES-1/.test(dump), "保管された SEG に Tracking ID = LES-1 がある");
      check(/TrackingUID=\d/.test(dump), "追跡 UID は本体が採番した", dump.split("\n").filter((l) => /Tracking/.test(l)));
    }
    const plain = await save(v1, `window.__api.seg({ two: true })`);
    check(plain.ok === true, "既定（trackingId なし・2 セグメント）は従来どおり保存できる", plain);
    if (plain.seriesInstanceUid && plain.sopInstanceUid) {
      const t = await tags(http, imp.studyInstanceUid, plain.seriesInstanceUid, plain.sopInstanceUid);
      check(!t.some((r) => r.name === "TrackingID"), "追跡 ID なしの SEG には Tracking ID が入らない");
    }
    await v1.close();

    // --- SR ---
    console.log("\n[SR] frameNumber・shape");
    const v2 = await openViewer(d, mfStudy, mfSeries);
    const sr = await save(v2, `window.__api.sr({ sop: "${MF_SOP}", frame: 2, shape: { graphicType: "POLYLINE", points: [2, 3, 10, 12] } })`);
    check(sr.ok === true && !!sr.sopInstanceUid, "frameNumber=2・POLYLINE を保存できた", sr);
    if (sr.seriesInstanceUid && sr.sopInstanceUid) {
      const t = await tags(http, mfStudy, sr.seriesInstanceUid, sr.sopInstanceUid);
      const dump = t.map((r) => `${r.name}=${r.value}`).join("\n");
      fs.writeFileSync(path.join(OUT, "sr-tags.txt"), dump);
      check(/ReferencedFrameNumber=2/.test(dump), "参照フレーム番号 2 が SR に入る");
      check(/GraphicType=POLYLINE/.test(dump), "図形の種類 POLYLINE が入る");
      check(/GraphicData=.*2.*3.*10.*12/.test(dump.replace(/\\/g, " ")), "図形の座標 (2,3)-(10,12) が入る", dump.split("\n").filter((l) => /GraphicData/.test(l)));
    }
    const bad = await save(v2, `window.__api.sr({ sop: "${MF_SOP}", frame: 9 })`);
    check(bad.ok === false, "負例: フレーム数（3）を超える frameNumber=9 は保存されない", bad);
    const noFrame = await save(v2, `window.__api.sr({ sop: "${MF_SOP}" })`);
    check(noFrame.ok === true, "既定（frameNumber・shape なし）は従来どおり保存できる", noFrame);
    if (noFrame.seriesInstanceUid && noFrame.sopInstanceUid) {
      const t = await tags(http, mfStudy, noFrame.seriesInstanceUid, noFrame.sopInstanceUid);
      check(!t.some((r) => /GraphicType/.test(r.name)), "図形なしの SR には GraphicType が入らない");
    }
    await v2.screenshot({ path: path.join(OUT, "viewer-multiframe.png") });
    await v2.close();
  } finally {
    await d.stop();
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
  if (summary() > 0) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
