/*
 * RTSTRUCT の輪郭 5 種の読み込みと、複数シリーズの書き出しの実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/rtstructContourCheck.ts
 *        （pydicom のある Python が要る: GRAPHY_TEST_PYTHON、既定は python）
 *
 *   1. XOR は穴のある塗り、点と開いた線は注釈、非共面の線は種別と件数を出して読まない。
 *   2. 書き出して読み戻すと、同じ種別・同じ座標になる（往復）。
 *   3. 2 シリーズの ROI を 1 回で書き出すと、参照シリーズの項目が 2 つになり、画像が混ざらない。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { WebDriver } from "../driver/webDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "rtstruct-contour-check");
const DATA = path.join(OUT, "phantom");
const { check, summary } = createChecker();
const py = process.env.GRAPHY_TEST_PYTHON ?? "python";
const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

type Contour = { referencedSopInstanceUid: string; points: number[]; geometricType: string };
type Roi = { name: string; contours: Contour[] };
type Series = { seriesInstanceUid: string; modality: string; seriesNumber: number };

const DUMP = `
import sys, json, pydicom
d = pydicom.dcmread(sys.argv[1])
st = d.ReferencedFrameOfReferenceSequence[0].RTReferencedStudySequence[0]
print(json.dumps({
  "manufacturer": d.Manufacturer,
  "series": [{"uid": s.SeriesInstanceUID, "sops": [i.ReferencedSOPInstanceUID for i in s.ContourImageSequence]} for s in st.RTReferencedSeriesSequence],
  "contourSops": [c.ContourImageSequence[0].ReferencedSOPInstanceUID for r in d.ROIContourSequence for c in r.ContourSequence],
}))
`;

async function toastText(v: Page, pattern: RegExp): Promise<string> {
  const t = v.getByText(pattern).first();
  await t.waitFor({ state: "visible", timeout: 30_000 });
  return (await t.textContent()) ?? "";
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-rt-phantom.py"), DATA, "contours"], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const d = new WebDriver(
    { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18710), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18711), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18713) },
    { viewport: { width: 1400, height: 900 }, locale: "ja-JP" },
  );
  await d.start();
  const api = async <T>(p: string): Promise<T> => {
    const r = await fetch(`http://127.0.0.1:${d.ports.http}${p}`);
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return (await r.json()) as T;
  };
  try {
    await resetDb(d.ports.http);
    const imported = await importPaths(d.ports.http, [DATA]);
    check((imported as { failed?: number }).failed === 0, "取り込みに失敗が無い", imported);
    await d.page.reload();
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: /CT planning/ }).first().click();
    await d.page.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), () => true, 30_000);
    await v.setViewportSize({ width: 1400, height: 900 });
    v.on("dialog", (dlg) => { console.log(`  dialog: ${dlg.message()}`); void dlg.accept().catch(() => {}); });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    const study = (await api<{ studyInstanceUid: string }[]>("/api/studies"))[0].studyInstanceUid;
    const seriesOf = () => api<Series[]>(`/api/studies/${study}/series`);
    const rtSeries = async () => (await seriesOf()).filter((s) => s.modality === "RTSTRUCT").map((s) => s.seriesInstanceUid);
    const source = (await rtSeries())[0];
    const read = (uid: string) => api<Roi[]>(`/api/dicom/rtstruct?study=${study}&series=${uid}`);
    const original = await read(source);

    console.log("[1] 読み込み");
    await v.getByText("ROI ツール", { exact: true }).click();
    await v.getByText(/ROI マネージャ/).first().click();
    await v.getByRole("button", { name: "RT ⬆" }).click();
    const loaded = await toastText(v, /RTSTRUCT から/);
    check(loaded.includes("2 個の構造") && loaded.includes("点・線の ROI 2 件") && loaded.includes("OPEN_NONPLANAR 1") && !loaded.includes("参照スライス"), "構造 2・点と線 2・非共面 1", loaded);
    await v.waitForTimeout(2500);
    await v.screenshot({ path: path.join(OUT, "1-imported.png") });
    // 輪郭のあるスライス（21 番目）へ移して、画像の上に点・線が指定の色で出ることを見る。
    const tileBox = (await v.getByTestId("series-viewer-root").first().boundingBox())!;
    await v.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
    for (let i = 0; i < 60 && (await v.getByText(/^Z 21\/40$/).count()) === 0; i++) {
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(150);
    }
    await v.waitForTimeout(2000);
    check((await v.getByText(/^Z 21\/40$/).count()) === 1, "21 番目のスライスを表示");
    const green = await v.locator('[data-testid="series-viewer-root"] svg [stroke="rgb(0, 255, 0)"]').count();
    check(green >= 2, "点と線が構造の色（緑）で描かれる", green);
    await v.screenshot({ path: path.join(OUT, "1b-slice21.png") });

    console.log("\n[2] 書き出して読み戻す");
    await v.getByTestId("roi-mgr-export-rt").click();
    await toastText(v, /RTSTRUCT を保存しました/);
    const exported = (await rtSeries()).filter((u) => u !== source);
    check(exported.length === 1, "RTSTRUCT が 1 件増える", exported);
    const back = await read(exported[0]);
    const all = back.flatMap((r) => r.contours.map((c) => ({ ...c, name: r.name })));
    const want = original.flatMap((r) => r.contours.map((c) => ({ ...c, name: r.name })));
    for (const type of ["POINT", "OPEN_PLANAR"]) {
      const a = want.find((c) => c.geometricType === type)!;
      const b = all.find((c) => c.geometricType === type);
      const worst = b && b.points.length === a.points.length ? Math.max(...a.points.map((x, i) => Math.abs(x - b.points[i]))) : Infinity;
      check(!!b && b.name === "Marks" && worst < 0.01 && b.referencedSopInstanceUid === a.referencedSopInstanceUid, `${type} の名前・座標・参照画像が同じ`, { worst, b });
    }
    // 塗りは画素の境界の輪郭になる。外周と穴の 2 本で、範囲は元の正方形から 1 画素（2.5 mm）以内。
    const rings = all.filter((c) => c.name === "Donut");
    const spans = rings.map((c) => {
      const xs = c.points.filter((_, i) => i % 3 === 0);
      return Math.max(...xs) - Math.min(...xs);
    }).sort((p, q) => p - q);
    check(rings.length === 2 && Math.abs(spans[0] - 24) <= 2.5 && Math.abs(spans[1] - 60) <= 2.5, "XOR の穴が残る（外周 60 mm・穴 24 mm）", spans);

    console.log("\n[3] 2 シリーズを 1 回で書き出す");
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("viewer2d-menu-layout").click();
    await v.getByTestId("layout-cols-2").click();
    await v.waitForTimeout(1500);
    const tile2 = v.getByTestId("series-viewer-root").nth(1);
    const second = v.getByText(/#10 CT/).first();
    if ((await v.getByTestId("series-viewer-root").count()) < 2) {
      await second.locator('xpath=following::button[normalize-space()="+" or normalize-space()="＋"][1]').click();
    } else {
      await second.dragTo(tile2);
    }
    await v.waitForTimeout(4000);
    check((await v.getByTestId("series-viewer-root").count()) === 2, "タイルが 2 つ");
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /^楕円 ROI$/ }).first().click();
    await v.waitForTimeout(500);
    const box = (await v.getByTestId("series-viewer-root").nth(1).boundingBox())!;
    await v.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await v.mouse.down();
    await v.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55, { steps: 10 });
    await v.mouse.up();
    await v.waitForTimeout(2500);
    await v.screenshot({ path: path.join(OUT, "3-two-series.png") });
    const before = await rtSeries();
    await v.getByTestId("roi-mgr-export-rt").click();
    await v.waitForTimeout(4000);
    const added = (await rtSeries()).filter((u) => !before.includes(u));
    check(added.length === 1, "同じ基準座標系なので 1 ファイル", added);
    const inst = await api<{ sopInstanceUid: string }[]>(`/api/studies/${study}/series/${added[0]}/instances`);
    const file = path.join(OUT, "two-series.dcm");
    const res = await fetch(`http://127.0.0.1:${d.ports.http}/api/instances/${inst[0].sopInstanceUid}/file`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const dump = spawnSync(py, ["-c", DUMP, file], { encoding: "utf8" });
    if (dump.status !== 0) throw new Error(dump.stderr);
    const tags = JSON.parse(dump.stdout) as { manufacturer: string; series: { uid: string; sops: string[] }[]; contourSops: string[] };
    const sopsBySeries = new Map<string, Set<string>>();
    for (const s of (await seriesOf()).filter((x) => x.modality === "CT")) {
      const list = await api<{ sopInstanceUid: string }[]>(`/api/studies/${study}/series/${s.seriesInstanceUid}/instances`);
      sopsBySeries.set(s.seriesInstanceUid, new Set(list.map((i) => i.sopInstanceUid)));
    }
    check(tags.series.length === 2, "参照シリーズの項目が 2 つ", tags.series.map((s) => s.sops.length));
    check(tags.series.every((s) => s.sops.length > 0 && s.sops.every((u) => sopsBySeries.get(s.uid)?.has(u))), "各項目の画像は、そのシリーズのものだけ");
    const listed = new Set(tags.series.flatMap((s) => s.sops));
    check(tags.contourSops.length > 0 && tags.contourSops.every((u) => listed.has(u)), "輪郭の参照画像が項目に載っている");
    check(!!tags.manufacturer, "機器の製造者がある", tags.manufacturer);
  } finally {
    await d.stop();
  }
}

main().then(() => process.exit(summary() > 0 ? 1 : 0)).catch((e) => { console.error(e); process.exit(2); });
