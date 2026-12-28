/*
 * タグ編集の文字集合: 0008,0005 は通常の編集で触れず、専用の「UTF-8 へ変換」で日本語が化けずに変わる（実アプリ）。
 * 実行: cd automator && node <roadmap>/scripts/lane_run.mjs b -- npx tsx src/spike/tagCharsetCheck.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { WebDriver } from "../driver/webDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "tag-charset-check");
const { check, summary } = createChecker();

const MAKE = `
import sys, pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid, CTImageStorage
import numpy as np
out = sys.argv[1]
ds = Dataset()
ds.file_meta = FileMetaDataset(); ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
ds.file_meta.MediaStorageSOPClassUID = CTImageStorage
ds.SOPClassUID = CTImageStorage; ds.SOPInstanceUID = generate_uid(); ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
ds.StudyInstanceUID = generate_uid(); ds.SeriesInstanceUID = generate_uid()
ds.SpecificCharacterSet = ['ISO 2022 IR 6', 'ISO 2022 IR 87']
ds.PatientName = '山田^太郎'; ds.PatientID = 'CHARSET1'; ds.Modality = 'CT'; ds.StudyDescription = '胸部'; ds.StudyDate = '20261227'
ds.Rows = 8; ds.Columns = 8; ds.BitsAllocated = 16; ds.BitsStored = 16; ds.HighBit = 15; ds.PixelRepresentation = 0
ds.SamplesPerPixel = 1; ds.PhotometricInterpretation = 'MONOCHROME2'
ds.InstanceNumber = 1; ds.PixelSpacing = [1, 1]; ds.ImagePositionPatient = [0, 0, 0]; ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
ds.PixelData = (np.arange(64, dtype=np.uint16) * 10).tobytes()
pydicom.dcmwrite(out, ds, enforce_file_format=True)
`;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, "in"), { recursive: true });
  const f = path.join(OUT, "in", "jp.dcm");
  const r = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python", ["-c", MAKE, f], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const d = new WebDriver(undefined, { viewport: { width: 1500, height: 950 }, locale: "ja-JP" });
  const base = `http://127.0.0.1:${d.ports.http}`;
  try {
    await d.start();
    const page = d.page;
    await page.addInitScript(() => { try { localStorage.setItem("graphy.locale", "ja"); } catch { /* */ } });
    await resetDb(d.ports.http);
    const job = (await (await fetch(`${base}/api/import/paths/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: [path.join(OUT, "in")] }) })).json()) as { jobId: string };
    for (let i = 0; i < 60; i++) {
      const s = (await (await fetch(`${base}/api/import/paths/jobs/${job.jobId}`)).json()) as { done?: boolean; state?: string };
      if (s.done || s.state === "DONE" || s.state === "COMPLETED") break;
      await new Promise((x) => setTimeout(x, 500));
    }
    console.log("import:", JSON.stringify(await (await fetch(`${base}/api/import/paths/jobs/${job.jobId}`)).json()).slice(0, 400));
    console.log("studies:", (await (await fetch(`${base}/api/studies`)).text()).slice(0, 200));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill(""); await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    await page.locator('[data-testid^="series-row-"]').first().click();
    await page.getByTestId("toolbar-tag-viewer-btn").click();
    const table = page.getByTestId("tag-viewer-table");
    await table.waitFor({ state: "visible", timeout: 15_000 });
    check((await table.innerText()).includes("山田"), "取り込み後、元の日本語の名前が読める（ISO 2022）");
    await page.getByTestId("tag-edit-start").click();
    await page.getByTestId("tag-edit-warn-ok").click();
    await page.getByTestId("tag-viewer-search-input").fill("SpecificCharacterSet");
    await page.waitForTimeout(400);
    check(await page.getByTestId("tag-lock").count() >= 1, "0008,0005 は編集不可（鍵の表示）");
    await page.screenshot({ path: path.join(OUT, "1-locked.png") });
    await page.getByTestId("tag-charset-convert").click();
    await page.getByTestId("tag-charset-ask").waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(OUT, "2-ask.png") });
    await page.getByTestId("tag-charset-ok").click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(OUT, "3-done.png") });
    // 変換後は画面がその場で読み直される。閉じて開き直しても同じ値が読めることも確かめる
    await page.getByTestId("tag-viewer-dialog").getByRole("button", { name: "閉じる", exact: true }).last().click();
    await page.getByTestId("toolbar-tag-viewer-btn").click();
    const t2 = page.getByTestId("tag-viewer-table");
    await t2.waitFor({ state: "visible", timeout: 15_000 });
    const text = await t2.innerText();
    check(/ISO_IR 192/.test(text), "変換後の宣言は ISO_IR 192（UTF-8）", text.slice(0, 200));
    await page.getByTestId("tag-viewer-search-input").fill("PatientName");
    await page.waitForTimeout(400);
    check((await t2.innerText()).includes("山田^太郎") || (await t2.innerText()).includes("山田"), "変換後も日本語の名前が化けずに読める");
    await page.screenshot({ path: path.join(OUT, "4-reopened.png") });
  } finally {
    await d.stop();
  }
  process.exit(summary() === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
