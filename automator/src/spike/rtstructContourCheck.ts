/*
 * RTSTRUCT の輪郭 5 種の読み込みと、複数シリーズの書き出しの実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/rtstructContourCheck.ts
 *        （pydicom のある Python が要る: GRAPHY_TEST_PYTHON、既定は python）
 *
 *   1. XOR は穴のある塗り、点と開いた線は注釈、非共面の線は種別と件数を出して読まない。
 *   2. 書き出して読み戻すと、同じ種別・同じ座標になる（往復）。
 *   3. 2 シリーズの ROI を 1 回で書き出すと、参照シリーズの項目が 2 つになり、画像が混ざらない。
 *   4. 複数フレームの画像: 輪郭はフレーム番号（無ければ位置）で決まるフレームに入り、書き出しは番号を書く。
 *      決められない輪郭は置かず、構造ごとの結果の窓に件数と理由を出す。
 *   5. 患者座標の無い複数フレームの画像: 輪郭はどれも置かず、理由を出す。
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

/** RTSTRUCT を読み込み、通知と結果の窓の文を返す（出なかった方は ""）。窓は撮ってから閉じる。 */
async function importRt(v: Page, shot: string): Promise<{ toast: string; result: string; states: string[] }> {
  await v.getByRole("button", { name: "RT ⬆" }).click();
  const dialog = v.getByTestId("rt-result-dialog");
  const toast = v.getByText(/RTSTRUCT から/).first();
  await dialog.or(toast).first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
  await v.waitForTimeout(1500);
  const out = { toast: "", result: "", states: [] as string[] };
  if (await toast.isVisible()) out.toast = (await toast.textContent()) ?? "";
  if (await dialog.count()) {
    out.result = await dialog.innerText();
    out.states = await v.getByTestId("rt-result-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-state") ?? ""));
    await v.screenshot({ path: path.join(OUT, `${shot}.png`) });
    await v.getByTestId("rt-result-close").click();
  }
  return out;
}

/** 表示中の並びの番号 → 塗りの画素数（選ばれている塗りの ROI）。 */
async function sliceCounts(v: Page): Promise<Record<number, number>> {
  const c = (await v.evaluate("window.__graphyDebug.getSegCounts()")) as { slices: { index: number; counts: Record<string, number> }[] } | null;
  return Object.fromEntries((c?.slices ?? []).map((s) => [s.index, Object.values(s.counts).reduce((a, b) => a + b, 0)]));
}

interface FrameSource { dir: string; study: string; series: string; sop: string; rtSeries: string }
interface FrameSynth { pos: FrameSource & { frames: number }; nopos: FrameSource; areas: Record<string, number> }

const FRAME_DUMP = `
import sys, json, pydicom
d = pydicom.dcmread(sys.argv[1])
names = {r.ROINumber: r.ROIName for r in d.StructureSetROISequence}
out = []
for r in d.ROIContourSequence:
    for c in r.ContourSequence:
        im = c.ContourImageSequence[0]
        n = im.get("ReferencedFrameNumber")
        out.append({"name": str(names[r.ReferencedROINumber]), "type": c.ContourGeometricType, "z": float(c.ContourData[2]),
                    "frame": None if n is None else int(n), "sop": im.ReferencedSOPInstanceUID})
st = d.ReferencedFrameOfReferenceSequence[0].RTReferencedStudySequence[0]
listed = [i.get("ReferencedFrameNumber") for s in st.RTReferencedSeriesSequence for i in s.ContourImageSequence]
listed = [None if n is None else ([int(n)] if isinstance(n, int) else [int(x) for x in n]) for n in listed]
print(json.dumps({"contours": out, "listed": listed}))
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
    const first = await importRt(v, "1-result");
    check(first.states.join(",") === "imported,imported,notImported" && first.result.includes("点・線の ROI 2 件") && first.result.includes("OPEN_NONPLANAR 1") && !first.result.includes("表示中のシリーズにありません"), "構造 2・点と線 2・非共面 1", first);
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

    await multiframe(d, api);
  } finally {
    await d.stop();
  }
}

/** 4・5: 複数フレームの画像。 */
async function multiframe(d: WebDriver, api: <T>(p: string) => Promise<T>): Promise<void> {
  const dataDir = path.join(OUT, "frames");
  const gen = spawnSync(py, ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "rtFrameSynth.py"), dataDir], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const synth = JSON.parse(gen.stdout) as FrameSynth;

  /** DB を空にして files を取り込み、画像のシリーズを 2D で開いて ROI マネージャを出す。 */
  async function open(files: string[], seriesText: RegExp): Promise<Page> {
    // ビューアの窓は同じ名前で再利用されるので、前の段の窓を閉じてから開く
    for (const p of d.page.context().pages()) if (p !== d.page) await p.close();
    await resetDb(d.ports.http);
    const imported = await importPaths(d.ports.http, files);
    check((imported as { failed?: number }).failed === 0, "取り込みに失敗が無い", imported);
    await d.page.reload();
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: seriesText }).first().click();
    await d.page.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), () => true, 30_000);
    await v.setViewportSize({ width: 1400, height: 900 });
    v.on("dialog", (dlg) => { console.log(`  dialog: ${dlg.message()}`); void dlg.accept().catch(() => {}); });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(4000);
    if (!(await v.getByRole("button", { name: "RT ⬆" }).isVisible())) {
      await v.getByText("ROI ツール", { exact: true }).click();
      await v.getByText(/ROI マネージャ/).first().click();
    }
    return v;
  }
  const { pos, nopos, areas } = synth;
  // フレーム 1 が並びの最後（上の面）
  const want = { 1: areas["4"], 2: areas["3"], 3: areas["2"], 4: areas["1"] };
  const rtSeriesOf = async (study: string) =>
    (await api<Series[]>(`/api/studies/${study}/series`)).filter((s) => s.modality === "RTSTRUCT").map((s) => s.seriesInstanceUid);
  const files = (dir: string) => fs.readdirSync(dir).map((f) => path.join(dir, f));

  console.log("\n[4] 複数フレームの CT（位置あり）");
  let v = await open(files(pos.dir), /enhanced CT/);
  const res = await importRt(v, "4-result");
  check(res.states.join(",") === "partial,notImported,imported", "結果の窓: 一部・取り込まない・取り込み", res);
  check(/1 個の輪郭: どのフレームのものか決められません/.test(res.result) && /2 個の輪郭: どのフレームのものか決められません/.test(res.result), "決められない輪郭の件数と理由", res.result);
  const got = await sliceCounts(v);
  check(JSON.stringify(got) === JSON.stringify(want), "塗りがそれぞれのフレームに入る（番号 2 枚・位置 2 枚）", { got, want });
  // 画面でも、それぞれのフレームに塗りが出ることを撮る
  const tile = (await v.getByTestId("series-viewer-root").first().boundingBox())!;
  await v.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
  for (let z = 1; z <= pos.frames; z++) {
    for (let i = 0; i < 20 && (await v.getByText(new RegExp(`^Z ${z}/${pos.frames}$`)).count()) === 0; i++) {
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(300);
    }
    await v.waitForTimeout(1500);
    await v.screenshot({ path: path.join(OUT, `4-z${z}.png`), clip: { x: tile.x, y: tile.y, width: tile.width, height: 500 } });
  }

  await v.getByTestId("roi-mgr-export-rt").click();
  await toastText(v, /RTSTRUCT を保存しました/);
  const added = (await rtSeriesOf(pos.study)).filter((u) => u !== pos.rtSeries);
  check(added.length === 1, "RTSTRUCT が 1 件増える", added);
  const inst = await api<{ sopInstanceUid: string }[]>(`/api/studies/${pos.study}/series/${added[0]}/instances`);
  const exported = path.join(OUT, "frames-exported.dcm");
  const file = await fetch(`http://127.0.0.1:${d.ports.http}/api/instances/${inst[0].sopInstanceUid}/file`);
  fs.writeFileSync(exported, Buffer.from(await file.arrayBuffer()));
  const dump = spawnSync(py, ["-c", FRAME_DUMP, exported], { encoding: "utf8" });
  if (dump.status !== 0) throw new Error(dump.stderr);
  const tags = JSON.parse(dump.stdout) as { contours: { name: string; type: string; z: number; frame: number | null; sop: string }[]; listed: (number[] | null)[] };
  const pairs = tags.contours.map((c) => `${c.name}:${c.type}:${c.frame}:${Number(c.z.toFixed(3))}`).sort();
  const wantPairs = [
    ...[1, 2, 3, 4].map((f) => `Mixed:CLOSED_PLANAR:${f}:${(5 - f) * 2}`),
    "Marks:POINT:2:6",
    "Marks:OPEN_PLANAR:4:2",
  ].sort();
  check(JSON.stringify(pairs) === JSON.stringify(wantPairs), "書き出した輪郭のフレーム番号と面の位置（pydicom）", pairs);
  check(tags.contours.every((c) => c.sop === pos.sop), "参照する SOP は元のファイル");
  check(JSON.stringify(tags.listed) === "[[1,2,3,4]]", "参照シリーズの項目にも番号の一覧", tags.listed);

  console.log("  書き出したものを読み戻す");
  v = await open([...files(pos.dir).filter((f) => !f.endsWith("struct.dcm")), exported], /enhanced CT/);
  const again = await importRt(v, "4-again-result");
  check(!again.result && again.toast.includes("構造を ROI として復元しました") && again.toast.includes("点・線の ROI 2 件"), "全部読めたときは通知だけ", again);
  const back = await sliceCounts(v);
  check(JSON.stringify(back) === JSON.stringify(want), "往復で同じフレームの同じ画素数", { back, want });

  console.log("\n[5] 患者座標の無い複数フレームの画像");
  v = await open(files(nopos.dir), /US cine/);
  const none = await importRt(v, "5-result");
  check(none.states.join(",") === "notImported,notImported", "2 構造とも取り込まない", none);
  check(/2 個の輪郭: 画像に位置の記録が無い/.test(none.result) && /1 個の輪郭: どのフレームのものか決められません/.test(none.result), "理由が出る", none.result);
  const empty = await sliceCounts(v);
  check(Object.keys(empty).length === 0, "塗りは作られない", empty);
  await v.screenshot({ path: path.join(OUT, "5-nopos.png") });
}

main().then(() => process.exit(summary() > 0 ? 1 : 0)).catch((e) => { console.error(e); process.exit(2); });
