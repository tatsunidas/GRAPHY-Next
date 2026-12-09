/*
 * 「表示を DICOM（SC）として保存」の実アプリ検査。
 *
 * 画面のプレビュー（PNG）を控えて［保存］し、保管庫のファイルを backend から取り出して pydicom で読み、画素が一致するかを見る。
 * 画面に見えているタイルを別に撮って突き合わせる（四隅の文字・方位・スケール・ROI・Fusion の重ね）。各チェックを外すと、その場所だけが変わること（正例と負例）、
 * BurnedInAnnotation・PixelSpacing（既知の長さを測って比べる）、シリーズが 1 本・1 枚ずつ増えることを見る。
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
refpath = sys.argv[3] if len(sys.argv) > 3 else None
a = ds.pixel_array.astype(int)
img = Image.open(sys.argv[2]).convert("RGBA")
bg = Image.new("RGBA", img.size, (0, 0, 0, 255)); bg.alpha_composite(img)
p = np.asarray(bg.convert("RGB")).astype(int)
same = a.shape == p.shape
colored = (a.max(axis=2) - a.min(axis=2)) > 40
ref = ds.get("SourceImageSequence")
screen = None
tl = None
if refpath:
    r = Image.open(refpath).convert("RGB")
    ra = np.asarray(r).astype(int)
    if ra.shape == a.shape:
        dd = np.abs(a - ra).max(axis=2) > 48
        screen = float(dd.mean())
        rb = ra[2:52, 2:230].max(axis=2); ab = a[2:52, 2:230].max(axis=2)
        lit = rb > 150
        tl = float(((ab < 80) & lit).sum() / max(1, lit.sum()))
    else:
        screen = -1.0
ps = [float(x) for x in ds.PixelSpacing] if "PixelSpacing" in ds else None
print(json.dumps({
  "screenDiff": screen, "tlDiff": tl, "ps": ps,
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
  screenDiff: number | null; tlDiff: number | null; ps: number[] | null;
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
async function saveAndRead(v: Page, study: string, name: string, screen?: string): Promise<Saved & { seriesNumber: number | null; seriesUid: string }> {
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
  const r = spawnSync(py, ["-I", "-c", COMPARE, dcm, png, ...(screen ? [screen] : [])], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  const saved = JSON.parse(r.stdout) as Saved;
  console.log(`  ${name}: ${JSON.stringify(saved)}`);
  check(saved.sop === "1.2.840.10008.5.1.4.1.1.7" && saved.charset === "ISO_IR 192", `${name}: Secondary Capture・UTF-8`);
  check(saved.maxDiff === 0, `${name}: 画素がプレビューと 1 画素も違わない`, { maxDiff: saved.maxDiff, a: saved.shape, p: saved.previewShape });
  check(saved.nonBlack > 1000, `${name}: 画像が写っている（真っ黒でない）`, saved.nonBlack);
  return { ...saved, seriesNumber: added[0].seriesNumber, seriesUid: added[0].seriesInstanceUid };
}

/** 画面のタイル（画像の領域）を、ダイアログを開く前に撮る。 */
async function shootScreen(v: Page, name: string): Promise<string> {
  await v.mouse.move(2, 2);
  await v.waitForTimeout(400);
  const file = path.join(OUT, `${name}-screen.png`);
  await v.getByTestId(HOST).screenshot({ path: file });
  return file;
}

const PAIR = `
import json, sys
import numpy as np, pydicom
a = pydicom.dcmread(sys.argv[1]).pixel_array.astype(int)
b = pydicom.dcmread(sys.argv[2]).pixel_array.astype(int)
if a.shape != b.shape:
    print(json.dumps({"same": False, "shapes": [list(a.shape), list(b.shape)]})); sys.exit(0)
d = np.abs(a - b).max(axis=2) > 0
h, w = d.shape
c = d[h // 4: h * 3 // 4, w // 4: w * 3 // 4]
print(json.dumps({"same": True, "diff": int(d.sum()), "central": int(c.sum())}))
`;
function pair(a: string, b: string): { same: boolean; diff: number; central: number; shapes?: unknown } {
  const r = spawnSync(py, ["-I", "-c", PAIR, path.join(OUT, `${a}.dcm`), path.join(OUT, `${b}.dcm`)], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

const BAR = `
import json, sys
import numpy as np, pydicom
a = pydicom.dcmread(sys.argv[1]).pixel_array.astype(int)
m = (np.abs(a[..., 0] - 255) < 40) & (np.abs(a[..., 1] - 235) < 40) & (np.abs(a[..., 2] - 59) < 60)
best = 0
for row in m:
    run = 0
    for x in row:
        run = run + 1 if x else 0
        if run > best: best = run
print(best)
`;
/** SC の中の、黄色い横線（スケールバー）の最長の長さ（画素）。 */
function barRun(dcm: string): number {
  const r = spawnSync(py, ["-I", "-c", BAR, dcm], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return parseInt(r.stdout.trim(), 10);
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

    console.log("\n[1] 既定のまま（ROI なし）。四隅の文字つき・画面と一致");
    const screen1 = await shootScreen(v, "1-default");
    await openDialog(v);
    for (const id of ["text", "orient"]) check(await v.getByTestId(`save-sc-include-${id}`).isChecked(), `${id} は既定でオン`);
    check(!(await v.getByTestId("save-sc-include-colorbar").isChecked()), "カラーバーは既定でオフ");
    check((await v.getByTestId("save-sc-text-warn").count()) === 1, "四隅の文字をオンにすると匿名化では消えない旨を出す");
    check(await v.getByTestId("save-sc-include-roi").isDisabled(), "ROI が無ければ「含める」は使えない");
    check((await v.getByTestId("save-sc-destination").count()) === 0, "自動返送がオフなら送り先の注意は出ない");
    const s1 = await saveAndRead(v, study, "1-default", screen1);
    check(s1.desc === "GRAPHY SC", "説明は既定の GRAPHY SC", s1.desc);
    check(s1.hasRef, "元画像の参照がある", s1);
    check(s1.burned === "YES", "四隅の文字つきなので BurnedInAnnotation=YES", s1.burned);
    check(s1.screenDiff !== null && s1.screenDiff >= 0 && s1.screenDiff < 0.01, "保存画像は、画面に見えているタイルと一致する（相違 1% 未満）", s1.screenDiff);
    console.log(`  1-default: PixelSpacing=${JSON.stringify(s1.ps)}`);
    check(s1.seriesNumber === (source.seriesNumber ?? 0) + 1000, "シリーズ番号は元 + 1000", { s: s1.seriesNumber, src: source.seriesNumber });

    console.log("\n[2] 反転・90°回転・矩形 ROI → 含める／外す、日本語の説明");
    await v.getByTestId("toolbar-rotate").click();
    await v.getByTestId("toolbar-invert").click();
    await v.waitForTimeout(800);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    await dragOnCanvasHost(v, HOST, 100, 80, 0, 10, { fracX: 0.4, fracY: 0.4 });
    await v.waitForTimeout(1500);
    const screen2 = await shootScreen(v, "2-with-roi");
    await openDialog(v);
    check(await v.getByTestId("save-sc-include-roi").isChecked(), "ROI があれば既定で含める");
    await v.getByTestId("save-sc-description").fill("計測の記録（回転・反転）");
    const s2 = await saveAndRead(v, study, "2-with-roi", screen2);
    check(s2.screenDiff !== null && s2.screenDiff >= 0 && s2.screenDiff < 0.01, "回転・反転・ROI つきでも画面と一致する", s2.screenDiff);
    check(s2.desc === "計測の記録（回転・反転）", "日本語の説明が読み戻しで一致", s2.desc);
    check(s2.colored > 100, "ROI の線と計測の文字が画素に入っている", s2.colored);
    await openDialog(v);
    await v.getByTestId("save-sc-include-roi").click();
    const s3 = await saveAndRead(v, study, "3-without-roi");
    check(s2.colored - s3.colored > 100, "外すと ROI の画素が減る（負例）", { with: s2.colored, without: s3.colored });

    console.log("\n[2b] 四隅の文字・方位とスケールを外す → その場所だけが変わる（負例）。BurnedInAnnotation");
    await openDialog(v);
    await v.getByTestId("save-sc-include-text").click();
    check((await v.getByTestId("save-sc-text-warn").count()) === 0, "四隅の文字を外すと警告は消える");
    const s2c = await saveAndRead(v, study, "2c-no-text");
    check(s2c.burned !== "YES", "四隅の文字なしは BurnedInAnnotation=YES にしない", s2c.burned);
    const pText = pair("2-with-roi", "2c-no-text");
    check(pText.same && pText.diff > 200 && pText.central === 0, "四隅の文字を外すと、四隅だけが変わる（中央は不変）", pText);
    // 突き合わせの検出力: 四隅の文字を外した保存は、画面（文字あり）との相違が大きくなる。
    const neg = spawnSync(py, ["-I", "-c", COMPARE, path.join(OUT, "2c-no-text.dcm"), path.join(OUT, "2c-no-text.png"), screen2], { encoding: "utf8" });
    const negTl = (JSON.parse(neg.stdout) as Saved).tlDiff ?? 0;
    check((s2.tlDiff ?? 1) < 0.4 && negTl > 0.9, "画面の左上の文字が保存画像に「欠けている割合」: 文字ありは小さく、無しは大きい（負例）", { missingWith: s2.tlDiff, missingWithout: negTl });
    await openDialog(v);
    await v.getByTestId("save-sc-include-orient").click();
    const s2d = await saveAndRead(v, study, "2d-no-orient");
    const pOri = pair("2-with-roi", "2d-no-orient");
    check(pOri.same && pOri.diff > 50 && pOri.central === 0, "方位・スケールを外すと、辺と左下だけが変わる（中央は不変）", pOri);
    check(s2d.burned === "YES", "四隅の文字が残っていれば YES のまま", s2d.burned);

    console.log("\n[2c] カラーバー（画面で出しているときだけ選べる）");
    await openDialog(v);
    check(await v.getByTestId("save-sc-include-colorbar").isDisabled(), "画面にカラーバーが無ければ選べない");
    await v.getByTestId("save-sc-cancel").click();
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-scalebar").click();
    await v.waitForTimeout(1500);
    const hostW = Math.round((await v.getByTestId(HOST).boundingBox())!.width);
    const panelShot = path.join(OUT, "2e-colorbar-screen.png");
    await v.mouse.move(2, 2);
    await v.locator("[data-graphy-image-panel]").first().screenshot({ path: panelShot });
    await openDialog(v);
    check(await v.getByTestId("save-sc-include-colorbar").isEnabled(), "カラーバーを出していれば選べる");
    check(!(await v.getByTestId("save-sc-include-colorbar").isChecked()), "既定はオフ");
    await v.getByTestId("save-sc-include-colorbar").click();
    const s2e = await saveAndRead(v, study, "2e-colorbar", panelShot);
    check(s2e.shape[1] === hostW + 56, "カラーバーの列（56px）が右に足される", { w: s2e.shape[1], host: hostW });
    check(s2e.screenDiff !== null && s2e.screenDiff >= 0 && s2e.screenDiff < 0.01, "カラーバーつきも画面（画像＋バー）と一致する", s2e.screenDiff);
    await openDialog(v);
    const s2f = await saveAndRead(v, study, "2f-bar-off-default");
    check(s2f.shape[1] === hostW, "既定（オフ）ではバーの幅は足されない", s2f.shape);
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-scalebar").click();
    await v.waitForTimeout(1000);

    console.log("\n[2d] PixelSpacing を、画面のスケールバー（別経路で算出）と突き合わせる");
    const barLabel = async () => (await v.getByTestId("scale-bar").innerText()).trim();
    const mmOf = (l: string) => { const m = /^([\d.]+)\s*(mm|cm)$/.exec(l); return m ? parseFloat(m[1]) * (m[2] === "cm" ? 10 : 1) : NaN; };
    const lab1 = await barLabel();
    await openDialog(v);
    const s8 = await saveAndRead(v, study, "8-spacing");
    const run1 = barRun(path.join(OUT, "8-spacing.dcm"));
    check(s8.ps !== null && Math.abs(s8.ps[0] - s8.ps[1]) < 1e-9, "CT・断層・縦横一致 → PixelSpacing を書く", s8.ps);
    check(s8.ps !== null && Math.abs(mmOf(lab1) / s8.ps[1] - run1) <= 2, "スケールバー（${lab1}）の画素数と PixelSpacing が整合（差 2 画素以内）".replace("${lab1}", lab1), { label: lab1, run: run1, expect: s8.ps ? mmOf(lab1) / s8.ps[1] : null });
    for (let i = 0; i < 4; i++) await v.getByTestId("viewer-zoom-in-btn").click();
    await v.waitForTimeout(1500);
    const lab2 = await barLabel();
    await openDialog(v);
    const s8b = await saveAndRead(v, study, "8b-spacing-zoomed");
    const run2 = barRun(path.join(OUT, "8b-spacing-zoomed.dcm"));
    check(s8.ps !== null && s8b.ps !== null && Math.abs(s8b.ps[1] / s8.ps[1] - 1 / Math.pow(1.2, 4)) < 0.08, "約 2 倍に拡大すると画素間隔は約半分になる", { before: s8.ps, after: s8b.ps });
    check(s8b.ps !== null && Math.abs(mmOf(lab2) / s8b.ps[1] - run2) <= 2, `拡大後もスケールバー（${lab2}）と整合`, { label: lab2, run: run2 });
    await v.getByTestId("toolbar-fit").click();
    await v.waitForTimeout(800);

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
    check(s4.colored - s4b.colored > 1000, "隠した塗りは画素に入らない（隠す前より大きく減る）", { shown: s4.colored, hidden: s4b.colored });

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

    console.log("\n[7] Fusion も保存できる（回転・拡大・合成モード）");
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
    await v.waitForTimeout(2500);
    await v.getByTestId("toolbar-rotate").click();
    await v.getByTestId("viewer-zoom-in-btn").click();
    await v.waitForTimeout(2000);
    const fsStudy = (await json<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const screen7 = await shootScreen(v, "7-fusion");
    await openDialog(v);
    const s7 = await saveAndRead(v, study === fsStudy ? fsStudy : fsStudy, "7-fusion", screen7);
    check(s7.screenDiff !== null && s7.screenDiff >= 0 && s7.screenDiff < 0.02, "Fusion（回転・拡大）も画面と一致する", s7.screenDiff);
    check(s7.colored > 300, "前景の色が画素に入っている（重ねが写る）", s7.colored);
    const noFusion = await v.getByTestId(HOST).locator("canvas").count();
    console.log(`  host 内の canvas: ${noFusion}`);
    await v.getByTestId("fusion-blend").selectOption("difference");
    await v.waitForTimeout(2500);
    const screen7b = await shootScreen(v, "7b-fusion-diff");
    await openDialog(v);
    const s7b = await saveAndRead(v, fsStudy, "7b-fusion-diff", screen7b);
    check(s7b.screenDiff !== null && s7b.screenDiff >= 0 && s7b.screenDiff < 0.02, "Fusion の差分の合成も画面と一致する", s7b.screenDiff);
    // 合成モードを変えると画面の高さが変わる（案内の行が出る）ので、画素の位置は比べず、色と明るさの分布で見る。
    check(Math.abs(s7.nonBlack - s7b.nonBlack) > 300 || Math.abs(s7.colored - s7b.colored) > 50, "合成モードを変えると、画像の中身が変わる（負例）", { n: [s7.nonBlack, s7b.nonBlack], c: [s7.colored, s7b.colored] });
    await v.close();

    console.log("\n[8] 投影像（DX）には PixelSpacing を書かない");
    await resetDb(d.ports.http);
    console.log(`  import: ${JSON.stringify(await importFixtureCategory(d.ports.http, "cxr-dx"))}`);
    await d.page.reload({ waitUntil: "domcontentloaded" });
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    await d.page.waitForTimeout(1500);
    await d.page.locator('[data-testid^="series-row-"]').first().click();
    await d.page.waitForTimeout(1000);
    v = await openViewer(d);
    const dxStudy = (await json<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    await openDialog(v);
    const sdx = await saveAndRead(v, dxStudy, "9-dx");
    check(sdx.ps === null, "DX には PixelSpacing を書かない（面の実寸ではない）", sdx.ps);
  } finally {
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

void main();
