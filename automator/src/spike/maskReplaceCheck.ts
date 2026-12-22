/*
 * ROI マネージャの「画素置換…」を実アプリで確かめるスパイク（`fw/roi-manager-design.md`）。
 *
 * 実行:  cd automator && timeout 900 npx tsx src/spike/maskReplaceCheck.ts
 *
 * 合成データは `scripts/make-mask-replace-phantom.py`（画素値は式、箱の欠けは 1 枚）。出力は API から取り出し、
 * `scripts/check-mask-replace.py` が式と突き合わせる（アプリの計算は使わない）。
 *
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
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

const OUT = process.env.REPLACE_OUT ?? path.join(AUTOMATOR_ROOT, ".results", "mask-replace-check");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const PH = path.join(OUT, "phantom");
const py = (script: string, args: string[]) => execFileSync("python3", [path.join(AUTOMATOR_ROOT, "scripts", script), ...args]).toString();
py("make-mask-replace-phantom.py", [PH]);
py("make-pet-suv-phantom.py", [path.join(PH, "pt")]);
// 体重を足した版。backend は体重の無い PT の派生を保存しない（SUV が計算できないため）。
execFileSync("python3", ["-c", `
import glob,os,sys,pydicom
from pydicom.uid import generate_uid
st,se=generate_uid(),generate_uid()
os.makedirs(sys.argv[2])
for p in sorted(glob.glob(sys.argv[1]+"/*.dcm")):
    d=pydicom.dcmread(p); d.PatientWeight=70; d.PatientID="WT-PHANTOM"
    d.StudyInstanceUID,d.SeriesInstanceUID=st,se
    d.SOPInstanceUID=d.file_meta.MediaStorageSOPInstanceUID=generate_uid()
    d.save_as(os.path.join(sys.argv[2],os.path.basename(p)))
`, path.join(PH, "pt"), path.join(PH, "pt-weight")]);

const { check, summary } = createChecker();
const driver = new WebDriver({ http: 18590, scp: 18591, vite: 18593 }, { viewport: { width: 1600, height: 900 }, locale: "ja-JP" });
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

interface Slice { z: number; region: number; x: [number, number] | null; y: [number, number] | null; other: number; refOk: boolean; positionOk: boolean }
interface Report { count: number; sopClass: string; imageType: string[]; derivation: string; description: string; window: number[] | null; padding: boolean; slices: Slice[] }
const verify = (dir: string, src: string, side: string, value: number, fill: string): Report =>
  JSON.parse(py("check-mask-replace.py", [dir, src, side, String(value), fill])) as Report;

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

async function threshold(v: Page, lower: string, upper: string): Promise<void> {
  const box = await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox();
  await v.mouse.click(box!.x + 5, box!.y + 5);
  await v.getByTestId("viewer2d-menu-roiTools").click();
  await v.getByRole("button", { name: /^しきい値/ }).first().click();
  await v.waitForTimeout(1_500);
  for (const [id, val] of [["threshold-lower", lower], ["threshold-upper", upper]]) {
    await v.getByTestId(id).fill(val);
    await v.getByTestId(id).press("Enter");
  }
  await v.getByTestId("threshold-scope-all").click();
  await v.waitForTimeout(4_000);
  await v.getByTestId("threshold-commit").click();
  await v.waitForTimeout(2_000);
}

const painted = (v: Page) => v.locator('[data-testid="roi-row"][data-kind="painted"]');
async function openReplace(v: Page): Promise<void> {
  await v.getByTestId("roi-mgr-replace").click();
  await v.getByTestId("replace-dialog").waitFor();
  await v.getByTestId("replace-side-outside").or(v.getByTestId("replace-refusal")).waitFor({ timeout: 60_000 });
}
async function run(v: Page): Promise<string> {
  await v.getByTestId("replace-run").click();
  await v.getByTestId("replace-result").filter({ hasText: /作りました|できません/ }).waitFor({ timeout: 120_000 });
  return v.getByTestId("replace-result").innerText();
}

try {
  await driver.start();
  await waitForMainScreenReady(driver.page, 60_000);

  // ── CT: 塗り ROI、欠け 1 枚 ──
  let v = await openCase(path.join(PH, "ct"));
  const src = path.join(PH, "ct");
  await threshold(v, "3500", "4500");
  await openRoiManager(v);
  check((await painted(v).count()) === 1, "塗り ROI が 1 件");
  check(await v.getByTestId("roi-mgr-replace").isDisabled(), "ROI を選ぶまで［画素置換…］は押せない");
  await painted(v).nth(0).getByTestId("roi-row-select").check();
  await openReplace(v);
  check((await v.getByTestId("replace-value").inputValue()) === "", "置換値は空欄");
  const gapText = await v.getByTestId("replace-gap-count").innerText();
  check(/スライスが (\d+) 枚/.exec(gapText)?.[1] === "1", "欠けは 1 枚", gapText);
  check((await v.getByTestId("replace-preview-10").count()) === 1, "欠けは #10 のプレビュー");
  await v.getByTestId("replace-value-air").click();
  check(await v.getByTestId("replace-run").isDisabled(), "埋め方を選ぶまで作成できない");
  await v.getByTestId("replace-value").fill("0.5");
  await v.getByTestId("replace-fill-or").check();
  check(await v.getByTestId("replace-run").isDisabled(), "小数は拒否");
  await v.getByTestId("replace-value-air").click();

  for (const fill of ["or", "shape", "none"] as const) {
    await v.getByTestId(`replace-fill-${fill}`).check();
    await v.waitForTimeout(500);
    await v.screenshot({ path: path.join(OUT, `dialog-${fill}.png`) });
    const msg = await run(v);
    check(/（20 枚）/.test(msg), `${fill}: 20 枚できたと表示`, msg);
    const r = verify(await takeNewSeries(`ct-${fill}`), src, "outside", -1000, fill);
    const at = (z: number) => r.slices[z];
    check(r.count === 20 && r.slices.every((s) => s.other === 0 && s.refOk && s.positionOk), `${fill}: 画素は元の値か −1000 だけ。参照と位置が 1 対 1`, r.slices.filter((s) => s.other || !s.refOk));
    check([0, 1, 2, 3, 15, 19].every((z) => at(z).region === 0), `${fill}: 範囲の外は全面が置換値`);
    check([4, 5, 8].every((z) => at(z).region === 400 && at(z).x![0] === 10 && at(z).x![1] === 30), `${fill}: 手前は箱 [10,30) が残る`, at(4));
    check([10, 14].every((z) => at(z).region === 400 && at(z).x![0] === 20 && at(z).x![1] === 40), `${fill}: 後は箱 [20,40) が残る`, at(10));
    const gap = at(9);
    if (fill === "or") check(gap.region === 600 && gap.x![0] === 10 && gap.x![1] === 40, "OR: 欠けは [10,40) の 600 画素", gap);
    if (fill === "shape") check(gap.region > 340 && gap.region <= 400 && gap.x![0] === 15 && gap.x![1] === 35, "形状補間: 欠けは [15,35) の約 400 画素", gap);
    if (fill === "none") check(gap.region === 0, "埋めない: 欠けは全面が置換値", gap);
    check(!r.padding && r.imageType.join("\\") === "DERIVED\\SECONDARY\\AXIAL" && r.window?.[0] === 1500, `${fill}: 属性（ImageType・窓・パディングなし）`, [r.imageType, r.window]);
    check(/outside ROI/.test(r.derivation) && /-1000 HU/.test(r.derivation), `${fill}: 説明`, r.derivation);
    check(r.description === "CT phantom (ROI 外 = -1000 HU)", `${fill}: 日本語のシリーズ名が化けない`, r.description);
  }
  // 内側
  await v.getByTestId("replace-side-inside").check();
  await v.getByTestId("replace-fill-none").check();
  await run(v);
  const inside = verify(await takeNewSeries("ct-inside"), src, "inside", -1000, "none");
  check(inside.slices.every((s) => s.other === 0) && inside.slices[4].region === 400 && inside.slices[9].region === 0 && inside.slices[0].region === 0,
    "内側: 箱だけが置換値になる", [inside.slices[4], inside.slices[9]]);
  await v.getByTestId("replace-close").click();

  // ThickSlab 中は拒否
  await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").check();
  await v.waitForTimeout(3_000);
  let alertText = "";
  v.once("dialog", (d) => { alertText = d.message(); void d.accept(); });
  await v.getByTestId("roi-mgr-replace").click();
  await v.waitForTimeout(1_000);
  check(/ThickSlab/.test(alertText) && (await v.getByTestId("replace-dialog").count()) === 0, "ThickSlab 中は理由を出して開かない", alertText);
  await v.close();
  // 作ったシリーズを開き直して、中身のあるスライスを見る（先のビューアは閉じてある）
  {
    const main = driver.page;
    await main.reload();
    await waitForMainScreenReady(main, 60_000);
    await dismissStartupDialogs(main);
    await main.getByTestId("search-allperiod-chip").click();
    await main.getByTestId("search-submit-button").click();
    await main.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    await main.locator('[data-testid^="series-row-"]', { hasText: "ROI 外" }).first().click({ timeout: 20_000 });
    const made = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    await made.locator('[data-testid="viewer2d-canvas-host"] canvas').first().waitFor({ timeout: 60_000 });
    await made.locator('input[type="range"][max="19"]').fill("4");
    await made.waitForTimeout(3_000);
    await made.screenshot({ path: path.join(OUT, "made-series.png") });
    await made.close();
  }

  // ── 図形 ROI（矩形）と、全スライス指定 ──
  v = await openCase(path.join(PH, "ct"));
  await v.getByTestId("viewer2d-menu-roi").click();
  await v.getByRole("button", { name: /矩形 ROI/ }).first().click();
  const box = (await v.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
  const side = Math.min(box.width, box.height);
  await v.mouse.move(box.x + box.width / 2 - side * 0.2, box.y + box.height / 2 - side * 0.2);
  await v.mouse.down();
  await v.mouse.move(box.x + box.width / 2 + side * 0.1, box.y + box.height / 2 + side * 0.15, { steps: 8 });
  await v.mouse.up();
  await openRoiManager(v);
  const shape = v.locator('[data-testid="roi-row"]').first();
  if (await v.getByTestId("roi-mgr-replace").isDisabled()) await shape.click();
  await openReplace(v);
  check((await v.getByTestId("replace-gaps").count()) === 0, "1 枚の図形 ROI に欠けは無い");
  await v.getByTestId("replace-value-air").click();
  await run(v);
  const one = verify(await takeNewSeries("shape-one"), src, "outside", -1000, "none");
  const kept = one.slices.filter((s) => s.region > 0);
  check(kept.length === 1 && one.slices.every((s) => s.other === 0), "作成スライス 1 枚だけが残る", kept);
  await v.screenshot({ path: path.join(OUT, "shape-roi.png") });
  await v.getByTestId("replace-close").click();
  await shape.getByTitle("属性編集").click();
  await v.getByRole("checkbox", { name: "all" }).first().check();
  await v.getByRole("button", { name: "保存", exact: true }).click();
  await v.waitForTimeout(1_000);
  await v.screenshot({ path: path.join(OUT, "zall-slice1.png") });
  await v.locator('input[type="range"][max="19"]').fill("15");
  await v.waitForTimeout(1_500);
  await v.screenshot({ path: path.join(OUT, "zall-slice16.png") });
  await openReplace(v);
  await v.getByTestId("replace-value-air").click();
  await run(v);
  const all = verify(await takeNewSeries("shape-all"), src, "outside", -1000, "none");
  check(all.slices.every((s) => s.other === 0 && s.region > 0 && JSON.stringify([s.x, s.y]) === JSON.stringify([kept[0]?.x, kept[0]?.y])),
    "全スライス指定: どのスライスも同じ矩形が残る", [kept[0], all.slices[0], all.slices[19]]);
  await v.close();

  // ── Enhanced CT ──
  v = await openCase(path.join(PH, "ect"));
  await threshold(v, "3500", "4500");
  await openRoiManager(v);
  await painted(v).nth(0).getByTestId("roi-row-select").check();
  await openReplace(v);
  await v.getByTestId("replace-value-air").click();
  await run(v);
  const e = verify(await takeNewSeries("ect"), path.join(PH, "ect"), "outside", -1000, "none");
  check(e.count === 6 && e.sopClass === "1.2.840.10008.5.1.4.1.1.2", "Enhanced の元 → 通常の CT Image Storage 6 枚", [e.count, e.sopClass]);
  check(e.slices.every((s) => s.other === 0 && s.refOk) && e.slices[2].region === 400 && e.slices[0].region === 0, "画素と、フレーム番号つきの参照", e.slices);
  await v.close();

  // ── PET: 校正した単位で入れ、Bq/mL で保存 ──
  const doseAtScan = 5.0e6 * 2 ** (-3600 / 6586.2);
  const preparePet = async (folder: string): Promise<number> => {
    v = await openCase(path.join(PH, folder));
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("menu-suv").click();
    await v.getByTestId("suv-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await v.getByTestId("suv-type").selectOption("pid");
    await v.getByTestId("suv-apply").click();
    await v.getByTestId("suv-dialog").waitFor({ state: "hidden", timeout: 10_000 });
    await v.waitForTimeout(1_500);
    await v.screenshot({ path: path.join(OUT, `pet-calibrated-${folder}.png`) }); // 置換の操作より前の表示
    // %ID/cc = Bq/mL ÷ 撮像時の投与量 × 100（投与 1 時間後、18F）
    const pid = (bq: number) => (bq / doseAtScan) * 100;
    await threshold(v, pid(1500).toFixed(5), pid(2500).toFixed(5));
    await openRoiManager(v);
    await painted(v).nth(0).getByTestId("roi-row-select").check();
    await openReplace(v);
    await v.getByTestId("replace-value").fill("0.01");
    check((await v.getByTestId("replace-rounded").count()) === 1, "PET: 保存単位で丸めることを表示");
    await v.screenshot({ path: path.join(OUT, "dialog-pet.png") });
    return doseAtScan;
  };
  await preparePet("pt");
  check(/PatientWeight/.test(await run(v)) && (await listSeries()).length === known.size, "PET: 体重が無いと理由を出して保存しない");
  await v.close();
  await preparePet("pt-weight");
  console.log("pet result:", await run(v));
  const dir = await takeNewSeries("pt");
  const petCheck = JSON.parse(execFileSync("python3", ["-c", `
import glob,json,sys,pydicom,numpy as np
d=[pydicom.dcmread(p) for p in glob.glob(sys.argv[1]+"/*.dcm")]
v=np.stack([x.pixel_array*float(x.RescaleSlope)+float(x.RescaleIntercept) for x in d])
print(json.dumps({"units":str(d[0].Units),"mode":float(np.median(v)),"max":float(v.max()),"target":int(np.isclose(v,2000,atol=1).sum())}))
`, dir]).toString()) as { units: string; mode: number; max: number; target: number };
  const expected = (0.01 / 100) * doseAtScan;
  check(petCheck.units === "BQML" && Math.abs(petCheck.mode - expected) < 0.5, `PET: 置換値は Bq/mL の ${expected.toFixed(2)} で保存`, petCheck);
  const sphere = Number(execFileSync("python3", ["-c", `
import glob,sys,pydicom,numpy as np
print(sum(int((pydicom.dcmread(p).pixel_array*2==2000).sum()) for p in glob.glob(sys.argv[1]+"/*.dcm")))
`, path.join(PH, "pt")]).toString());
  check(sphere > 400 && Math.abs(petCheck.max - 2000) < 1 && petCheck.target === sphere, `PET: ROI 内は元の Bq/mL（2000）のまま ${sphere} 画素`, petCheck);
  await v.close();

  // ── 対象外モダリティ ──
  v = await openCase(path.join(PH, "ot"));
  await threshold(v, "3500", "4500").catch(() => undefined);
  await openRoiManager(v);
  if (await painted(v).count()) {
    await painted(v).nth(0).getByTestId("roi-row-select").check();
    await openReplace(v);
    check((await v.getByTestId("replace-refusal").count()) === 1 && (await v.getByTestId("replace-run").isDisabled()), "OT は理由を出して作らせない");
  } else {
    console.log("未達: OT で塗り ROI を作れず、対象外の表示は単体テストのみ");
  }
  console.log("未達: Windows・macOS、実データ、web モード、3D（VR）での見た目");
} finally {
  const failed = summary();
  await driver.stop();
  process.exitCode = failed ? 1 : 0;
}
