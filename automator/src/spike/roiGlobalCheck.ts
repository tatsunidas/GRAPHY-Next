/*
 * 全スライス指定の ROI のマスク化・小さい校正値の W/L 表示・モザイクの ROI の復元と匿名化の焼き込みを実アプリで確かめる。
 * python3 は numpy・pydicom が使えるもの。
 *
 * 実行:  cd automator && timeout 900 npx tsx src/spike/roiGlobalCheck.ts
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

const OUT = path.join(AUTOMATOR_ROOT, ".results", "roi-global-check");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PH = path.join(OUT, "phantom");
const py = (script: string, args: string[]) => execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", script), ...args]).toString();
py("make-mask-replace-phantom.py", [PH]);
py("make-pet-suv-phantom.py", [path.join(PH, "pt")]);
// Siemens モザイク: 64×64 のタイル 4 枚を 128×128 に並べる
execFileSync("python3", ["-c", `
import os,sys,numpy as np
from pydicom.dataset import FileDataset,FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian,generate_uid
os.makedirs(sys.argv[1])
m=FileMetaDataset(); m.MediaStorageSOPClassUID="1.2.840.10008.5.1.4.1.1.4"; m.MediaStorageSOPInstanceUID=generate_uid(); m.TransferSyntaxUID=ExplicitVRLittleEndian
d=FileDataset(None,{},file_meta=m,preamble=bytes(128))
d.SOPClassUID,d.SOPInstanceUID=m.MediaStorageSOPClassUID,m.MediaStorageSOPInstanceUID
d.StudyInstanceUID,d.SeriesInstanceUID,d.FrameOfReferenceUID=generate_uid(),generate_uid(),generate_uid()
d.PatientID,d.PatientName,d.Modality,d.SeriesDescription="MOSAIC","Mosaic","MR","mosaic"
d.ImageType=["ORIGINAL","PRIMARY","M","MOSAIC"]; d.StudyDate,d.SeriesNumber,d.InstanceNumber="20260101",1,1
d.ImagePositionPatient,d.ImageOrientationPatient,d.PixelSpacing,d.SliceThickness,d.SpacingBetweenSlices=[-64,-64,0],[1,0,0,0,1,0],[1,1],5,5
d.add_new(0x00190010,"LO","SIEMENS MR HEADER"); d.add_new(0x0019100A,"US",4)
d.Rows=d.Columns=128; d.SamplesPerPixel,d.PhotometricInterpretation=1,"MONOCHROME2"
d.BitsAllocated=d.BitsStored=16; d.HighBit,d.PixelRepresentation=15,0
d.WindowCenter,d.WindowWidth=500,1000
v=np.zeros((128,128),np.uint16)
for k in range(4):
    x,y=(k%2)*64,(k//2)*64
    v[y:y+64,x:x+64]=150+200*k
    v[y+24:y+36,x+24:x+36]=4000
d.BurnedInAnnotation="YES"
d.PixelData=v.tobytes(); d.save_as(os.path.join(sys.argv[1],"m.dcm"),enforce_file_format=True)
`, path.join(PH, "mosaic")]);
// 向きの混ざったシリーズ: 体軸断と矢状断の 2 枚
execFileSync("python3", ["-c", `
import os,sys,numpy as np
from pydicom.dataset import FileDataset,FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian,generate_uid
os.makedirs(sys.argv[1])
study,series,forr=generate_uid(),generate_uid(),generate_uid()
for i,iop in enumerate(([1,0,0,0,1,0],[0,1,0,0,0,-1])):
    m=FileMetaDataset(); m.MediaStorageSOPClassUID="1.2.840.10008.5.1.4.1.1.4"; m.MediaStorageSOPInstanceUID=generate_uid(); m.TransferSyntaxUID=ExplicitVRLittleEndian
    d=FileDataset(None,{},file_meta=m,preamble=bytes(128))
    d.SOPClassUID,d.SOPInstanceUID=m.MediaStorageSOPClassUID,m.MediaStorageSOPInstanceUID
    d.StudyInstanceUID,d.SeriesInstanceUID,d.FrameOfReferenceUID=study,series,forr
    d.PatientID,d.PatientName,d.Modality,d.SeriesDescription="MIXED","Mixed","MR","mixed"
    d.StudyDate,d.SeriesNumber,d.InstanceNumber="20260101",1,i+1
    d.ImagePositionPatient,d.ImageOrientationPatient,d.PixelSpacing,d.SliceThickness=[-64,-64,64],iop,[1,1],5
    d.Rows=d.Columns=128; d.SamplesPerPixel,d.PhotometricInterpretation=1,"MONOCHROME2"
    d.BitsAllocated=d.BitsStored=16; d.HighBit,d.PixelRepresentation=15,0
    d.WindowCenter,d.WindowWidth,d.BurnedInAnnotation=500,1000,"YES"
    d.PixelData=np.full((128,128),300,np.uint16).tobytes(); d.save_as(os.path.join(sys.argv[1],f"{i}.dcm"),enforce_file_format=True)
`, path.join(PH, "mixed")]);

const { check, summary } = createChecker();
const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const driver = new WebDriver({ http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18590), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18591), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18593) }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
const api = async <T>(p: string): Promise<T> => {
  const res = await fetch(`http://127.0.0.1:${driver.ports.http}${p}`);
  if (!res.ok) throw new Error(`${res.status} ${p}`);
  return (await res.json()) as T;
};

type SeriesRow = { seriesInstanceUid: string; seriesDescription?: string };
let studyUid = "";
const known = new Set<string>();
const listSeries = () => api<SeriesRow[]>(`/api/studies/${studyUid}/series`);

/** 新しくできたシリーズを 1 つ取り出して、ファイルを落とす。 */
async function takeNewSeries(label: string): Promise<string> {
  const made = (await listSeries()).filter((s) => !known.has(s.seriesInstanceUid));
  check(made.length === 1, `${label}: 新しいシリーズが 1 つできる`, made.length);
  const uid = made[0].seriesInstanceUid;
  known.add(uid);
  const dir = path.join(OUT, label);
  fs.mkdirSync(dir, { recursive: true });
  const instances = await api<Array<{ sopInstanceUid: string }>>(`/api/studies/${studyUid}/series/${uid}/instances`);
  for (const [i, inst] of instances.entries()) {
    const res = await fetch(`http://127.0.0.1:${driver.ports.http}/api/studies/${studyUid}/series/${uid}/instances/${inst.sopInstanceUid}/file`);
    if (!res.ok) throw new Error(`file ${res.status}`);
    fs.writeFileSync(path.join(dir, `${i}.dcm`), Buffer.from(await res.arrayBuffer()));
  }
  return dir;
}

async function openCase(folder: string): Promise<Page> {
  const main = driver.page;
  await resetDb(driver.ports.http);
  const imported = await importPaths(driver.ports.http, [folder]);
  check(imported.imported > 0, `取り込み ${path.basename(folder)}`, imported);
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  const studies = await api<Array<{ studyInstanceUid: string }>>("/api/studies");
  studyUid = studies[0].studyInstanceUid;
  known.clear();
  for (const s of await listSeries()) known.add(s.seriesInstanceUid);
  return openViewer();
}

async function openViewer(): Promise<Page> {
  const main = driver.page;
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
  const v = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
  await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
  await v.waitForTimeout(4_000);
  v.on("pageerror", (e) => console.log("[pageerror]", e.stack ?? e.message));
  return v;
}

async function openRoiManager(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /ROI マネージャ/ }).first().click();
  await v.waitForTimeout(1_500);
}

async function drawRect(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /矩形 ROI/ }).first().click();
  const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  const side = Math.min(box.width, box.height);
  await v.mouse.move(box.x + box.width / 2 - side * 0.2, box.y + box.height / 2 - side * 0.2);
  await v.mouse.down();
  await v.mouse.move(box.x + box.width / 2 + side * 0.1, box.y + box.height / 2 + side * 0.15, { steps: 8 });
  await v.mouse.up();
  await v.waitForTimeout(1_000);
}
/** 表示中のスライスに矩形 ROI の統計の文字が出ているか。 */
const roiShown = (v: Page) => v.evaluate(() => Array.from(document.querySelectorAll('[data-testid="viewer2d-canvas-host"] svg text')).some((e) => /面積/.test(e.textContent ?? "")));
const go = async (v: Page, max: number, k: number) => {
  await v.locator(`input[type="range"][max="${max}"]`).fill(String(k));
  await v.waitForTimeout(1_500);
};

/** 書き出した ZIP のモザイクを生の画素で読む。タイルごとの白い矩形の値と、矩形の外の値、焼き込みの申告。 */
function mosaicStats(zipPath: string): { marks: number[][]; rest: number[][]; burnedIn: string | null; codes: string[] } {
  const code = [
    "import sys,zipfile,io,json,pydicom,numpy as np",
    "z=zipfile.ZipFile(sys.argv[1]);ds=pydicom.dcmread(io.BytesIO(z.read([n for n in z.namelist() if n.endswith('.dcm')][0])))",
    "a=np.frombuffer(ds.PixelData,dtype='<u2').reshape(ds.Rows,ds.Columns)",
    "marks=[];rest=[]",
    "for k in range(4):",
    "  t=a[(k//2)*64:(k//2)*64+64,(k%2)*64:(k%2)*64+64]",
    "  marks.append(sorted(set(int(v) for v in t[24:36,24:36].ravel())))",
    "  rest.append(sorted(set(int(v) for v in t[:8,:].ravel())|set(int(v) for v in t[:,:8].ravel())|set(int(v) for v in t[56:,:].ravel())|set(int(v) for v in t[:,56:].ravel())))",
    "codes=[str(c.CodeValue) for c in ds.get('DeidentificationMethodCodeSequence',[])]",
    "print(json.dumps({'marks':marks,'rest':rest,'burnedIn':ds.get('BurnedInAnnotation'),'codes':codes}))",
  ].join("\n");
  return JSON.parse(execFileSync("python3", ["-c", code, zipPath]).toString());
}

/** 匿名化ダイアログで ROI を焼き込みマスクに登録し、ZIP を書き出す。 */
async function burnMosaic(label: string, drawnFrameOnly: boolean): Promise<string> {
  const main = driver.page;
  await main.bringToFront();
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.getByTestId("study-check-all").check();
  await main.getByTestId("toolbar-anonymizer-btn").click();
  await main.getByText("ピクセル焼き込み除去").first().click();
  await main.getByLabel("ピクセル焼き込みを実行（登録済みマスクを使用）").check();
  if (drawnFrameOnly) await main.getByTestId("anon-drawn-frame-only").check();
  await main.getByTestId("anon-mask-roi-row").first().waitFor({ timeout: 20_000 }).catch(async (e) => {
    await main.screenshot({ path: path.join(OUT, `${label}-no-row.png`) });
    throw e;
  });
  check((await main.getByTestId("anon-mask-roi-row").count()) === 1, `${label}: モザイクの ROI が候補に 1 件出る`);
  await main.getByTestId("anon-mask-roi-row").first().locator("input").check();
  await main.getByTestId("anon-mask-apply").click();
  await main.waitForTimeout(2_000);
  const download = main.waitForEvent("download", { timeout: 90_000 });
  await main.getByTestId("anon-zip-btn").click();
  const zip = path.join(OUT, `${label}.zip`);
  await (await download).saveAs(zip);
  await main.getByTestId("anon-info-message").waitFor({ timeout: 60_000 });
  console.log(`  ${label}: ${await main.getByTestId("anon-info-message").innerText()}`);
  const warned = await main.getByTestId("anon-error-message").filter({ hasText: "一部のタイル" }).count();
  check(warned === (drawnFrameOnly ? 1 : 0), `${label}: 一部塗りの警告は、一部のタイルだけのときに出る`, warned);
  await main.screenshot({ path: path.join(OUT, `${label}.png`) });
  await main.getByTestId("dialog-close-button").click();
  return zip;
}

try {
  await driver.start();
  await waitForMainScreenReady(driver.page, 60_000);

  // ── 全スライス指定の矩形 → マスク化 ──
  let v = await openCase(path.join(PH, "ct"));
  await drawRect(v);
  await openRoiManager(v);
  const row = v.locator('[data-testid="roi-row"]').first();
  /** 行の「N スライス · V mL」を読む。 */
  const toMask = async (): Promise<{ ml: number; slices: number; text: string }> => {
    const before = await v.locator('[data-testid="roi-row"][data-kind="painted"]').count();
    await row.getByRole("button", { name: "▦" }).or(row.getByTitle(/^ブラシで塗り足せる/)).first().click();
    const painted = v.locator('[data-testid="roi-row"][data-kind="painted"]').nth(before);
    await painted.waitFor({ timeout: 60_000 });
    await painted.filter({ hasText: /mL/ }).waitFor({ timeout: 30_000 }).catch(() => undefined);
    await v.waitForTimeout(1_500);
    const text = await painted.innerText();
    await v.screenshot({ path: path.join(OUT, `mask-${before}.png`) });
    return { slices: Number(/(\d+) スライス/.exec(text)?.[1]), ml: Number(/([\d.]+) mL/.exec(text)?.[1]), text };
  };
  const one = await toMask();
  check(one.slices === 1 && one.ml > 0, "作成スライスだけのマスク化は 1 枚", one);
  await row.getByTitle("属性編集").click();
  await v.getByRole("checkbox", { name: "all" }).first().check();
  await v.getByRole("button", { name: "保存", exact: true }).click();
  await v.waitForTimeout(1_000);
  const all = await toMask();
  check(all.slices === 20 && Math.abs(all.ml - one.ml * 20) < one.ml * 0.2, `全スライス指定は 20 枚・体積 20 倍`, all);
  await v.screenshot({ path: path.join(OUT, "zall-mask.png") });
  await v.close();

  // ── %ID/cc の W/L 表示 ──
  v = await openCase(path.join(PH, "pt"));
  await go(v, 20, 10);
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("menu-suv").click();
  await v.getByTestId("suv-type").selectOption("pid");
  await v.getByTestId("suv-apply").click();
  await v.waitForTimeout(2_000);
  const wl = await v.getByTestId("status-wl").innerText();
  const nums = (wl.match(/[\d.]+(e-?\d+)?/g) ?? []).map(Number);
  check(nums.length >= 2 && nums.slice(-2).every((n) => n > 0), "W/L が 0 に潰れない", wl);
  await v.screenshot({ path: path.join(OUT, "pid-wl.png") });
  await v.close();

  // ── モザイク: 3 枚目に描いた ROI は、開き直しても 3 枚目 ──
  v = await openCase(path.join(PH, "mosaic"));
  await go(v, 3, 2);
  await drawRect(v);
  check(await roiShown(v), "描いた直後は 3 枚目に出ている");
  await go(v, 3, 0);
  check(!(await roiShown(v)), "描いた直後の 1 枚目には出ない");
  await go(v, 3, 2);
  await v.waitForTimeout(5_000);
  await v.close();
  v = await openViewer();
  await v.waitForTimeout(3_000);
  await go(v, 3, 2);
  const on3 = await roiShown(v);
  await v.screenshot({ path: path.join(OUT, "mosaic-slice3.png") });
  await go(v, 3, 0);
  const on1 = await roiShown(v);
  await v.screenshot({ path: path.join(OUT, "mosaic-slice1.png") });
  check(on3 && !on1, "開き直しても 3 枚目に出る", { on3, on1 });
  await v.close();

  // ── モザイク: 3 枚目に描いた範囲の匿名化は、全タイルの同じ位置（タイル内の座標）を塗る ──
  const all4 = mosaicStats(await burnMosaic("mosaic-burn-all", false));
  check(all4.marks.every((m) => m.length === 1 && m[0] === 0), "全タイルの同じ位置の白い矩形が消える", all4.marks);
  check(all4.rest.every((r, k) => r.length === 1 && r[0] === 150 + 200 * k), "タイルの縁側の画素は変わらない", all4.rest);
  check(all4.burnedIn === "NO" && all4.codes.includes("113101"), "全タイルを塗れたので除去済みと申告する", all4);
  const one3 = mosaicStats(await burnMosaic("mosaic-burn-one", true));
  check(one3.marks.every((m, k) => m.length === 1 && m[0] === (k === 2 ? 0 : 4000)), "「描いたフレームだけ」は 3 枚目のタイルだけを塗る", one3.marks);
  check(one3.burnedIn !== "NO" && !one3.codes.includes("113101"), "一部のタイルだけなら除去済みと申告しない", one3);

  // ── 向きの混ざったシリーズの ROI は、ずれた座標の焼き込み候補にしない ──
  v = await openCase(path.join(PH, "mixed"));
  await drawRect(v);
  check(await roiShown(v), "向きの混ざったシリーズに ROI を描けた");
  await v.waitForTimeout(5_000);
  await v.close();
  const main = driver.page;
  await main.bringToFront();
  await main.reload();
  await waitForMainScreenReady(main, 60_000);
  await dismissStartupDialogs(main);
  await main.getByTestId("search-allperiod-chip").click();
  await main.getByTestId("search-submit-button").click();
  await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
  await main.getByTestId("study-check-all").check();
  await main.getByTestId("toolbar-anonymizer-btn").click();
  await main.getByText("ピクセル焼き込み除去").first().click();
  await main.getByLabel("ピクセル焼き込みを実行（登録済みマスクを使用）").check();
  await main.getByText("件は焼き込みに使えません").waitFor({ timeout: 20_000 }).catch(() => undefined);
  await main.screenshot({ path: path.join(OUT, "mixed-candidates.png") });
  const rows = await main.getByTestId("anon-mask-roi-row").count();
  const skippedShown = await main.getByText("件は焼き込みに使えません").count();
  check(rows === 0 && skippedShown === 1, "向きの混ざったシリーズの ROI は候補に出さず、使えない件数を示す", { rows, skippedShown });
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
