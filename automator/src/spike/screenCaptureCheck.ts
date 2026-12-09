/*
 * 「表示を DICOM（SC）として保存」の実アプリ検査。
 *
 * 画面のプレビュー（PNG）を控えて［保存］し、保管庫のファイルを backend から取り出して pydicom で読み、画素が一致するかを見る。
 * ROI を含める／外すで画素が変わること（正例と負例）、シリーズが 1 本・1 枚ずつ増えること、Fusion では開かないことも見る。
 *
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 500 npx tsx src/spike/screenCaptureCheck.ts
 * 前提: backend jar、fixture ct-basic、python3（pydicom・numpy・Pillow）。患者情報を含むデータは使わない。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { dragOnCanvasHost } from "../common/pointerDrag.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importFixtureCategory, importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "screen-capture");
const HOST = "viewer2d-canvas-host";
const py = process.env.GRAPHY_TEST_PYTHON ?? "python3";
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

/** 保存されたファイルとプレビューを比べ、属性と色つき画素の数を返す。 */
const COMPARE = `
import io, json, sys
import numpy as np, pydicom
from PIL import Image
ds = pydicom.dcmread(sys.argv[1])
a = ds.pixel_array.astype(int)
img = Image.open(sys.argv[2]).convert("RGBA")
bg = Image.new("RGBA", img.size, (0, 0, 0, 255)); bg.alpha_composite(img)
p = np.asarray(bg.convert("RGB")).astype(int)
same = a.shape == p.shape
colored = (a.max(axis=2) - a.min(axis=2)) > 40
ref = ds.get("SourceImageSequence")
print(json.dumps({
  "sop": str(ds.SOPClassUID), "desc": str(ds.SeriesDescription), "charset": str(ds.SpecificCharacterSet),
  "shape": list(a.shape), "previewShape": list(p.shape),
  "maxDiff": int(np.abs(a - p).max()) if same else -1,
  "colored": int(colored.sum()), "nonBlack": int((a.sum(axis=2) > 30).sum()),
  "burned": str(ds.get("BurnedInAnnotation", "")), "hasRef": ref is not None,
  "refSop": str(ref[0].ReferencedSOPInstanceUID) if ref is not None else "",
  "spacing": "PixelSpacing" in ds,
}))
`;

interface Saved {
  sop: string; desc: string; charset: string; shape: number[]; previewShape: number[]; maxDiff: number;
  colored: number; nonBlack: number; burned: string; hasRef: boolean; refSop: string; spacing: boolean;
}

let base = "";
const json = async <T>(url: string): Promise<T> => {
  const r = await fetch(base + url);
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return (await r.json()) as T;
};
type Series = { seriesInstanceUid: string; seriesNumber: number | null };
type Inst = { sopInstanceUid: string };
const seriesOf = (study: string) => json<Series[]>(`/api/studies/${study}/series`);

const openDialog = async (v: Page): Promise<void> => {
  await v.getByTestId("viewer2d-menu-image").click();
  await v.getByTestId("viewer2d-image-save-sc").click();
  await v.getByTestId("save-sc-dialog").waitFor({ timeout: 15_000 });
  await v.waitForFunction(() => !(document.querySelector('[data-testid="save-sc-save"]') as HTMLButtonElement).disabled, null, { timeout: 15_000 });
};

/** いま開いているダイアログで保存し、保管庫のファイルとプレビューを比べる。 */
async function saveAndRead(v: Page, study: string, name: string): Promise<Saved & { seriesNumber: number | null; seriesUid: string }> {
  const preview = (await v.getByTestId("save-sc-preview").getAttribute("src"))!;
  const png = path.join(OUT, `${name}.png`);
  fs.writeFileSync(png, Buffer.from(preview.slice(preview.indexOf(",") + 1), "base64"));
  await v.screenshot({ path: path.join(OUT, `${name}-dialog.png`) });
  const before = await seriesOf(study);
  await v.getByTestId("save-sc-save").click();
  await v.getByTestId("save-sc-dialog").waitFor({ state: "detached", timeout: 30_000 });
  const after = await seriesOf(study);
  const added = after.filter((s) => !before.some((b) => b.seriesInstanceUid === s.seriesInstanceUid));
  check(added.length === 1, `${name}: 同じ検査にシリーズが 1 本増える`, { before: before.length, after: after.length });
  const instances = await json<Inst[]>(`/api/studies/${study}/series/${added[0].seriesInstanceUid}/instances`);
  check(instances.length === 1, `${name}: 画像は 1 枚`, instances.length);
  const res = await fetch(`${base}/api/instances/${instances[0].sopInstanceUid}/file`);
  if (!res.ok) throw new Error(`file → HTTP ${res.status}`);
  const dcm = path.join(OUT, `${name}.dcm`);
  fs.writeFileSync(dcm, Buffer.from(await res.arrayBuffer()));
  const r = spawnSync(py, ["-I", "-c", COMPARE, dcm, png], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const saved = JSON.parse(r.stdout) as Saved;
  console.log(`  ${name}: ${JSON.stringify(saved)}`);
  check(saved.sop === "1.2.840.10008.5.1.4.1.1.7" && saved.charset === "ISO_IR 192", `${name}: Secondary Capture・UTF-8`);
  check(saved.maxDiff === 0, `${name}: 画素がプレビューと 1 画素も違わない`, { maxDiff: saved.maxDiff, a: saved.shape, p: saved.previewShape });
  check(saved.nonBlack > 1000, `${name}: 画像が写っている（真っ黒でない）`, saved.nonBlack);
  return { ...saved, seriesNumber: added[0].seriesNumber, seriesUid: added[0].seriesInstanceUid };
}

async function openViewer(d: DesktopDriver): Promise<Page> {
  const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(3000);
  return v;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  try {
    base = `http://localhost:${d.ports.http}`;
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(d.ports.http, "ct-basic"))}`);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    let v = await openViewer(d);
    const study = (await json<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const source = (await seriesOf(study))[0];

    console.log("\n[1] 既定のまま（ROI なし）");
    await openDialog(v);
    check(await v.getByTestId("save-sc-include-roi").isDisabled(), "ROI が無ければ「含める」は使えない");
    check((await v.getByTestId("save-sc-destination").count()) === 0, "自動返送がオフなら送り先の注意は出ない");
    const s1 = await saveAndRead(v, study, "1-default");
    check(s1.desc === "GRAPHY SC", "説明は既定の GRAPHY SC", s1.desc);
    check(s1.hasRef && !s1.spacing && s1.burned !== "YES", "元画像の参照があり、画素間隔と焼き込み YES は無い", s1);
    check(s1.seriesNumber === (source.seriesNumber ?? 0) + 1000, "シリーズ番号は元 + 1000", { s: s1.seriesNumber, src: source.seriesNumber });
    check(s1.colored === 0, "ROI の無い白黒画像に色の画素は無い", s1.colored);

    console.log("\n[2] 反転・90°回転・矩形 ROI → 含める／外す、日本語の説明");
    await v.getByTestId("toolbar-rotate").click();
    await v.getByTestId("toolbar-invert").click();
    await v.waitForTimeout(800);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await dragOnCanvasHost(v, HOST, 100, 80, 0, 10, { fracX: 0.4, fracY: 0.4 });
    await v.waitForTimeout(1500);
    await openDialog(v);
    check(await v.getByTestId("save-sc-include-roi").isChecked(), "ROI があれば既定で含める");
    await v.getByTestId("save-sc-description").fill("計測の記録（回転・反転）");
    const s2 = await saveAndRead(v, study, "2-with-roi");
    check(s2.desc === "計測の記録（回転・反転）", "日本語の説明が読み戻しで一致", s2.desc);
    check(s2.colored > 100, "ROI の線と計測の文字が画素に入っている", s2.colored);
    await openDialog(v);
    await v.getByTestId("save-sc-include-roi").click();
    const s3 = await saveAndRead(v, study, "3-without-roi");
    check(s3.colored === 0, "外すと ROI の画素は入らない（負例）", s3.colored);

    console.log("\n[3] 主画面の一覧に出る");
    await d.page.getByTestId("search-submit-button").click();
    await d.page.waitForTimeout(1000);
    await d.page.locator(`[data-testid="study-row-${study}"]`).click();
    await d.page.waitForTimeout(1500);
    check(await d.page.locator(`[data-testid="series-row-${s2.seriesUid}"]`).count() === 1, "保存したシリーズの行がある");

    console.log("\n[4] 塗りの ROI は画像に写るか（含めるを外しても残る＝画像側に描かれる）");
    await v.getByTestId("toolbar-invert").click();
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI ブラシ|ROI Brush/ }).first().click();
    await v.waitForTimeout(500);
    const c = (await v.getByTestId(HOST).locator("canvas").first().boundingBox())!;
    await v.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.5, { steps: 5 });
    await v.mouse.down();
    await v.mouse.move(c.x + c.width * 0.56, c.y + c.height * 0.5, { steps: 10 });
    await v.mouse.up();
    await v.waitForTimeout(2500);
    await v.screenshot({ path: path.join(OUT, "4-paint-viewer.png") });
    await openDialog(v);
    if (await v.getByTestId("save-sc-include-roi").isChecked()) await v.getByTestId("save-sc-include-roi").click();
    const s4 = await saveAndRead(v, study, "4-paint");
    check(s4.colored > 20, "塗りが画素に入っている", s4.colored);
    // 画面の案内どおり、ROI マネージャで隠すと写らない（負例）。
    if (!(await v.getByTestId("roi-mgr-save").isVisible().catch(() => false))) {
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    }
    await v.locator('[data-testid="roi-row"][data-kind="painted"] [data-testid="roi-row-visible"]').first().click();
    await v.waitForTimeout(2000);
    await openDialog(v);
    if (await v.getByTestId("save-sc-include-roi").isChecked()) await v.getByTestId("save-sc-include-roi").click();
    const s4b = await saveAndRead(v, study, "4b-paint-hidden");
    check(s4b.colored === 0, "隠した塗りは画素に入らない", s4b.colored);

    console.log("\n[5] ThickSlab（MIP）の表示も保存できる");
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-slab-mip").hover();
    await v.getByRole("button", { name: /MIP（最大値投影|^MIP \(/ }).first().click();
    await v.waitForTimeout(2000);
    // このデータのスライス間隔では 5 mm は 1 枚ぶん（原画像）なので、束ねる厚さに変える。
    const slab = v.locator("select").filter({ hasText: "5.0 mm" }).first();
    console.log(`  厚さの候補: ${JSON.stringify(await slab.locator("option").allTextContents())}`);
    await slab.selectOption({ label: "20.0 mm" });
    await v.waitForTimeout(5000);
    await openDialog(v);
    const s5 = await saveAndRead(v, study, "5-thickslab");
    check(!s5.hasRef, "ThickSlab は元の 1 枚を特定できないので参照を書かない", s5.refSop);

    console.log("\n[6] 保存した SC を開いて表示する");
    await v.close();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.waitForTimeout(1500);
    if ((await d.page.locator(`[data-testid="series-row-${s2.seriesUid}"]`).count()) === 0) {
      await d.page.locator(`[data-testid="study-row-${study}"]`).click();
    }
    await d.page.locator(`[data-testid="series-row-${s2.seriesUid}"]`).click();
    await d.page.waitForTimeout(1000);
    v = await openViewer(d);
    await v.screenshot({ path: path.join(OUT, "6-reopened.png") });
    await v.close();

    console.log("\n[7] Fusion のタイルでは開かない");
    const phantom = path.join(OUT, "fusion-phantom");
    const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-fusion-calc-phantom.py"), phantom], { encoding: "utf8" });
    if (gen.status !== 0) throw new Error(gen.stderr);
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [phantom]);
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    await d.page.waitForTimeout(1500);
    await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: /CT background/ }).first().click();
    await d.page.waitForTimeout(1000);
    v = await openViewer(d);
    const tile = v.getByTestId("series-viewer-root").first();
    const box = (await tile.boundingBox())!;
    await v.getByText(/PT foreground/).first().dragTo(tile, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
    await v.getByTestId("fusion-blend").waitFor({ state: "visible", timeout: 30_000 });
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("viewer2d-image-save-sc").click();
    await v.waitForTimeout(800);
    check((await v.getByTestId("save-sc-dialog").count()) === 0, "Fusion ではダイアログを開かない");
    check((await v.getByText("Fusion 表示は、まだ SC に保存できません。").count()) === 1, "理由を出す");
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();
