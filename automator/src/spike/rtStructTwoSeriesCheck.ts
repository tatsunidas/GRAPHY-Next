/*
 * 2 つのシリーズに ROI があるとき、RTSTRUCT の書き出しが、輪郭ごとに描いた側のシリーズを参照することを実アプリで確かめる。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=<python> npx tsx src/spike/rtStructTwoSeriesCheck.ts
 *   同じ検査の CT 2 シリーズ（座標系が違う）に矩形 ROI を 1 つずつ描き、ROI マネージャの書き出しを押して、
 *   できた RTSTRUCT を読んで確かめる。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer, waitForMainScreenReady } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "rtstruct-two-series-check");
const PY = process.env.GRAPHY_TEST_PYTHON ?? "python3";

let passed = 0;
let failed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failed++;
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const dir = path.join(OUT, "data");
  fs.mkdirSync(dir, { recursive: true });
  const synth = `
import sys, json
from pydicom import dcmread
from pydicom.uid import generate_uid
import glob, os
d = sys.argv[1]
base = sorted(glob.glob(os.path.join(d, "*.dcm")))
study = dcmread(base[0]).StudyInstanceUID
series, frame = generate_uid(), generate_uid()
for f in base:
    ds = dcmread(f)
    ds.SeriesInstanceUID, ds.FrameOfReferenceUID, ds.SeriesNumber, ds.SeriesDescription = series, frame, 2, "SECOND"
    ds.SOPInstanceUID = ds.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    ds.save_as(f.replace(".dcm", "-b.dcm"), enforce_file_format=True)
`;
  const r = spawnSync(PY, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-linear-field-pet.py"), dir, "--no-tilt"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`python が失敗: ${r.stderr}`);
  const r2 = spawnSync(PY, ["-I", "-c", synth, dir], { encoding: "utf8" });
  if (r2.status !== 0) throw new Error(`python が失敗: ${r2.stderr}`);

  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  await driver.start();
  try {
    await resetDb(driver.ports.http);
    await importPaths(driver.ports.http, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    const page = driver.page;
    await page.reload();
    await waitForMainScreenReady(page, 60_000);
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await openFirstSeriesInViewer(page, createStepRecorder());
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u: string) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3_000);
    const dialogs: string[] = [];
    v.on("dialog", (d) => {
      dialogs.push(d.message());
      void d.accept();
    });
    await v.getByRole("button", { name: "＋", exact: true }).first().click();
    await v.waitForTimeout(4_000);
    const tiles = v.locator('[data-testid="viewer2d-canvas-host"]');
    check((await tiles.count()) === 2, "2 シリーズを並べて開ける", await tiles.count());
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(1_500);
    for (let i = 0; i < 2; i++) {
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
      await v.waitForTimeout(400);
      const box = (await tiles.nth(i).boundingBox())!;
      // 1 回目のクリックでタイルを対象にしてから、ドラッグで描く
      await v.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.1);
      await v.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
      await v.mouse.down();
      await v.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 8 });
      await v.mouse.up();
      await v.waitForTimeout(1_000);
    }
    const rows = await v.getByTestId("roi-mgr-row").count();
    check(rows === 2, "ROI が 2 つ一覧に出る", rows);
    await v.getByTestId("roi-mgr-export-rt").click();
    const toast = await v.getByText(/2 ファイルに分けました|split into 2 files/).first().innerText({ timeout: 30_000 }).catch(() => "");
    await v.screenshot({ path: path.join(OUT, "exported.png") });
    check(toast !== "" && dialogs.length === 0, "2 つのファイルに分けたことを知らせる", { toast, dialogs });
    await v.waitForTimeout(3_000);

    const base = `http://127.0.0.1:${driver.ports.http}`;
    const json = async <T>(url: string): Promise<T> => {
      const res = await fetch(base + url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return (await res.json()) as T;
    };
    const studies = await json<unknown>("/api/studies").catch(() => null);
    void studies;
    const study = spawnSync(PY, ["-I", "-c", "import sys,glob,os;from pydicom import dcmread;print(dcmread(sorted(glob.glob(os.path.join(sys.argv[1],'*.dcm')))[0]).StudyInstanceUID)", dir], { encoding: "utf8" }).stdout.trim();
    const series = await json<{ seriesInstanceUid: string; modality: string }[]>(`/api/studies/${study}/series`);
    const rt: string[] = [];
    for (const se of series.filter((x) => x.modality === "RTSTRUCT")) {
      for (const ins of await json<{ sopInstanceUid: string }[]>(`/api/studies/${study}/series/${se.seriesInstanceUid}/instances`)) {
        const res = await fetch(`${base}/api/studies/${study}/series/${se.seriesInstanceUid}/instances/${ins.sopInstanceUid}/file`);
        const file = path.join(OUT, `rt${rt.length}.dcm`);
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        rt.push(file);
      }
    }
    const verify = `
import sys, json, glob, os
from pydicom import dcmread
images = {}
for f in glob.glob(os.path.join(sys.argv[1], "*.dcm")):
    ds = dcmread(f)
    images[ds.SOPInstanceUID] = (ds.SeriesInstanceUID, ds.FrameOfReferenceUID)
out = []
for f in sys.argv[2:]:
    ds = dcmread(f)
    listed = [(fr.FrameOfReferenceUID, s.SeriesInstanceUID, i.ReferencedSOPInstanceUID)
              for fr in ds.ReferencedFrameOfReferenceSequence for st in fr.RTReferencedStudySequence
              for s in st.RTReferencedSeriesSequence for i in s.ContourImageSequence]
    bad = [u for fr, se, u in listed if images[u] != (se, fr)]
    contours = [c.ContourImageSequence[0].ReferencedSOPInstanceUID for r in ds.ROIContourSequence for c in r.ContourSequence]
    out.append({"rois": len(ds.StructureSetROISequence), "bad": len(bad), "series": sorted({images[u][0] for u in contours})})
print(json.dumps(out))
`;
    const res = spawnSync(PY, ["-I", "-c", verify, dir, ...rt], { encoding: "utf8" });
    if (res.status !== 0) throw new Error(`python が失敗: ${res.stderr}`);
    const got = JSON.parse(res.stdout) as { rois: number; bad: number; series: string[] }[];
    check(got.length === 2 && got.every((g) => g.rois === 1), "★ RTSTRUCT が 2 つでき、ROI が 1 つずつ", got);
    check(got.every((g) => g.bad === 0), "★ 参照する画像・シリーズ・座標系が一致する", got.map((g) => g.bad));
    check(new Set(got.flatMap((g) => g.series)).size === 2, "★ 2 つの輪郭は、それぞれ描いたシリーズを参照する", got.map((g) => g.series));
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failed}`);
  process.exit(failed || !passed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
