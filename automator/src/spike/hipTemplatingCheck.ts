/*
 * 人工股関節テンプレートのプラグイン（非公開リポジトリ。id は vis-hip-templating）の実機検証スパイク（実 Electron）。
 * 合成の骨盤正面 X 線（hipTemplatingGen.py。球と円柱を点線源から投影。真値は立体の寸法と位置）を取り込み、実アプリで
 * 開く → 校正 → 目印 → テンプレート → 保存（DICOM SR）→ SR を読み戻す → CSV → 開き直す → 外部 AI クライアント向けの読み取りツール、を通す。
 * 1 回目は既定のまま（何も入力しない）で見る。
 *
 * 実行（専用ポート・前景。プラグインは先に `npm run build` で ui.js を作る）:
 *   cd automator && HIP_PLUGIN_DIR=<プラグインのリポジトリ> timeout 1500 npx tsx src/spike/hipTemplatingCheck.ts
 * プラグインが無ければ「未達」と書いて終了コード 2（合格にはしない）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { openViewerWith } from "./crossPointHelpers.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const { check, summary } = createChecker();
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "hip-templating-check");
const PLUGIN_ID = "vis-hip-templating";
const PLUGIN_DIR = process.env.HIP_PLUGIN_DIR ?? "";
const TOOL = `plugin__${PLUGIN_ID}__hip_templating_get_result`;

type Px = [number, number];
interface SeriesTruth {
  seriesUid: string; sopUid: string; mirror: boolean;
  px: Record<string, Px>; subjectPx: Record<string, Px>;
  markerWidthPx: number; headWidthPx: number; headSide: "R" | "L";
  trochDistanceMm: { R: number; L: number }; legLengthDifferenceMm: number; inclinationDeg: number; femoralOffsetMm: number;
}
interface Truth {
  patientId: string; patientName: string; studyUid: string;
  geometry: { sid: number; hipZ: number; offZ: number; imagerPixelSpacing: number; magnificationAtHip: number; magnificationAtOff: number };
  markerDiameterMm: number; headDiameterMm: number; series: Record<string, SeriesTruth>;
  bone?: { seriesUid: string; sopUid: string; source: string; markerCenterPx: Px; markerWidthPx: number; headR: { px: Px; diameterMm: number }; headL: { px: Px; diameterMm: number }; trochR: { px: Px }; trochL: { px: Px } };
}

const tid = (v: Page, id: string) => v.locator(`[data-testid="${id}"]`);
const near = (a: number, b: number, tol: number) => Number.isFinite(a) && Math.abs(a - b) <= tol;
const attr = async (v: Page, id: string, name: string): Promise<string> => (await tid(v, id).first().getAttribute(name)) ?? "";
/** 計測の表の 1 項目（値は丸める前、単位つき）。 */
async function m(v: Page, key: string, side: "R" | "L" | "all"): Promise<{ value: number; unit: string; text: string }> {
  const id = `hip-m-${key}-${side}`;
  if ((await tid(v, id).count()) === 0) return { value: Number.NaN, unit: "", text: "(なし)" };
  const raw = await attr(v, id, "data-value");
  return { value: raw === "" ? Number.NaN : Number(raw), unit: await attr(v, id, "data-unit"), text: await tid(v, id).innerText() };
}
const mmPerPx = async (v: Page): Promise<number> => Number((await attr(v, "hip-cal-text", "data-mm-per-px")) || Number.NaN);
const calMethod = (v: Page): Promise<string> => attr(v, "hip-cal-text", "data-method");
const statusOf = async (v: Page): Promise<{ kind: string; text: string }> => ({ kind: await attr(v, "hip-status", "data-kind"), text: await tid(v, "hip-status").innerText() });

/** 画像の座標（画素）を、画面の座標へ。 */
async function toPage(v: Page, p: Px): Promise<Px> {
  const box = (await tid(v, "hip-view").boundingBox())!;
  const s = Number(await attr(v, "hip-view", "data-scale"));
  return [box.x + p[0] * s + Number(await attr(v, "hip-view", "data-ox")), box.y + p[1] * s + Number(await attr(v, "hip-view", "data-oy"))];
}
async function clickImage(v: Page, p: Px): Promise<void> {
  const [x, y] = await toPage(v, p);
  await v.mouse.click(x, y);
  await v.waitForTimeout(120);
}
async function openPlugin(v: Page): Promise<void> {
  await v.getByTestId("viewer2d-menu-plugins").click();
  const item = v.getByTestId(`plugin-item-${PLUGIN_ID}`);
  await item.waitFor({ state: "visible", timeout: 10_000 });
  await item.click();
  await tid(v, "hip-root").waitFor({ state: "visible", timeout: 15_000 });
  await tid(v, "hip-cal-text").waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(800);
}
/** 球のマーカーの輪郭の上に 3 点を置く（輪郭の位置は、球の中心の投影と、接線の幾何から求めた幅）。 */
async function placeMarker(v: Page, s: SeriesTruth): Promise<void> {
  await tid(v, "hip-cal-method").selectOption("marker");
  await tid(v, "hip-marker-place").click();
  const c = s.px.markerCenter;
  const r = s.markerWidthPx / 2;
  for (const deg of [20, 140, 260]) await clickImage(v, [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)]);
  await v.waitForTimeout(300);
}
/** 涙痕間線と左右の小転子の先端を、被写体の右・左の名前どおりに置く。 */
async function placePelvisLandmarks(v: Page, s: SeriesTruth): Promise<void> {
  await tid(v, "hip-lm-teardrop-place").click();
  await clickImage(v, s.subjectPx.teardropR);
  await clickImage(v, s.subjectPx.teardropL);
  await tid(v, "hip-lm-trochR-place").click();
  await clickImage(v, s.subjectPx.trochR);
  await tid(v, "hip-lm-trochL-place").click();
  await clickImage(v, s.subjectPx.trochL);
}
async function applyMagnification(v: Page, mag: number, spacing?: number): Promise<void> {
  await tid(v, "hip-cal-method").selectOption("magnification");
  if (spacing !== undefined) await tid(v, "hip-mag-spacing").fill(String(spacing));
  await tid(v, "hip-mag-value").fill(String(mag));
  await tid(v, "hip-mag-apply").click();
  await v.waitForTimeout(300);
}
/** 置いたテンプレートを、基準点が target（画像の画素）に来るまでドラッグする。 */
async function dragTemplateTo(v: Page, shapeId: string, target: Px): Promise<Px> {
  const shape = tid(v, shapeId);
  const pos = (await shape.getAttribute("data-pos"))!.split(",").map(Number) as Px;
  // 掴む点: 図形の中で、実際にその図形に当たる点を探す（へこんだ輪郭では、外接する四角の中心が図形の外になる）
  const grab = (await shape.evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let iy = 1; iy < 12; iy++) for (let ix = 1; ix < 12; ix++) {
      const x = r.left + (r.width * ix) / 12;
      const y = r.top + (r.height * iy) / 12;
      if (document.elementFromPoint(x, y) === el) return [x, y];
    }
    return null;
  })) as Px | null;
  if (!grab) throw new Error(`掴める点が無い: ${shapeId}`);
  const from = await toPage(v, pos);
  const to = await toPage(v, target);
  await v.mouse.move(grab[0], grab[1]);
  await v.mouse.down();
  await v.mouse.move(grab[0] + (to[0] - from[0]) / 2, grab[1] + (to[1] - from[1]) / 2, { steps: 6 });
  await v.mouse.move(grab[0] + to[0] - from[0], grab[1] + to[1] - from[1], { steps: 6 });
  await v.mouse.up();
  await v.waitForTimeout(300);
  return (await tid(v, shapeId).getAttribute("data-pos"))!.split(",").map(Number) as Px;
}
/** 窓の画像（canvas）の、画像の座標 p の明るさ（0〜255）。 */
async function brightnessAt(v: Page, p: Px): Promise<number> {
  const [x, y] = await toPage(v, p);
  return v.evaluate(([px, py]) => {
    const c = document.querySelector('[data-testid="hip-view"] canvas') as HTMLCanvasElement;
    const r = c.getBoundingClientRect();
    return c.getContext("2d")!.getImageData(Math.round(px - r.left), Math.round(py - r.top), 1, 1).data[0];
  }, [x, y]);
}
function findFiles(): string[] {
  const root = path.join(DESKTOP_RUN_DATA_DIR, "data", "dicom");
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}
const SR_DUMP = `
import json, sys, pydicom
ds = pydicom.dcmread(sys.argv[1])
nums, texts = [], []
def walk(items, path):
    for it in items:
        name = it.ConceptNameCodeSequence[0].CodeMeaning if "ConceptNameCodeSequence" in it else ""
        if it.ValueType == "NUM":
            mv = it.MeasuredValueSequence[0]
            quals = [c.ConceptCodeSequence[0].CodeMeaning if "ConceptCodeSequence" in c else str(c.get("TextValue", "")) for c in it.get("ContentSequence", [])]
            nums.append({"name": name, "value": float(mv.NumericValue), "unit": mv.MeasurementUnitsCodeSequence[0].CodeValue, "quals": quals, "path": path})
        elif it.ValueType == "TEXT":
            texts.append({"name": name, "text": str(it.TextValue)})
        if "ContentSequence" in it:
            walk(it.ContentSequence, path + [name])
walk(ds.ContentSequence, [])
print(json.dumps({"modality": ds.Modality, "charset": str(ds.get("SpecificCharacterSet", "")), "study": ds.StudyInstanceUID, "nums": nums, "texts": texts}, ensure_ascii=False))
`;

async function main(): Promise<void> {
  if (!PLUGIN_DIR || !fs.existsSync(path.join(PLUGIN_DIR, "ui.js")) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log(`未達: プラグインが無い（${PLUGIN_DIR}/ui.js）。HIP_PLUGIN_DIR を指定し、先に npm run build すること。`);
    process.exit(2);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  const truthPath = path.join(OUT_DIR, "truth.json");
  // 骨の見た目のシリーズは、骨の地図（プラグインのリポジトリにある）があるときだけ作る
  const boneMap = process.env.HIP_BONE_MAP ?? path.join(PLUGIN_DIR, "assets", "bone-thickness.npz");
  const hasBone = fs.existsSync(boneMap);
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "hipTemplatingGen.py"), genDir, truthPath, ...(hasBone ? [boneMap] : [])], { stdio: "inherit" });
  const truth = JSON.parse(fs.readFileSync(truthPath, "utf8")) as Truth;
  const G = truth.geometry;
  const hipMmPerPx = G.imagerPixelSpacing / G.magnificationAtHip;
  const PX = hipMmPerPx; // 1 画素ぶんの長さ（mm）。許容の単位

  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const userData = path.join(OUT_DIR, `userdata-${Date.now()}`);
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: false, pluginTools: [] }));

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  const shots: { w: number; h: number }[] = [];
  await d.start();
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());
    const filesBefore = new Set(findFiles());

    const openSeries = async (desc: string): Promise<Page> => {
      // ビューアを閉じた後・SR が増えた後は、シリーズの一覧が畳まれていることがある。出ていなければ検査を選び直す
      await mainPage.bringToFront();
      const row = mainPage.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first();
      if (!(await row.isVisible().catch(() => false))) {
        await mainPage.waitForTimeout(1500);
        if (!(await row.isVisible().catch(() => false))) await selectFirstStudy(mainPage, createStepRecorder());
      }
      const v = await openViewerWith(d, desc);
      await v.evaluate("window.__notices = []; window.alert = function (m) { window.__notices.push(String(m)); };");
      return v;
    };
    const noticesOf = async (v: Page): Promise<string[]> => (await v.evaluate("window.__notices")) as string[];
    const shot = async (v: Page, name: string): Promise<void> => {
      const file = path.join(OUT_DIR, name);
      await v.screenshot({ path: file });
      const b = fs.readFileSync(file);
      shots.push({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
    };

    // ---------------------------------------------------------------- HIP-CAL
    const S = truth.series["HIP-CAL"];
    let v = await openSeries("HIP-CAL");
    const size = (await v.evaluate("({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio })")) as { width: number; height: number; dpr: number };

    console.log("\n[1] 既定のまま開く（何も入力しない）");
    await openPlugin(v);
    check(/診断機器ではありません/.test(await tid(v, "hip-disclaimer").innerText()), "窓の上部に「診断機器ではありません」");
    check((await calMethod(v)) === "none", "既定は「校正なし」", await tid(v, "hip-cal-text").innerText());
    check(await tid(v, "hip-cup-add").isDisabled(), "校正するまで、テンプレートは置けない");
    check((await tid(v, "hip-m-none").count()) === 1, "計測はまだ無い");
    const hostSpacingCal = await attr(v, "hip-root", "data-host-spacing");
    console.log(`  記録: 本体が返す画素間隔（Imager Pixel Spacing だけを持つ画像）= ${hostSpacingCal}`);
    const bright = { marker: await brightnessAt(v, S.px.markerCenter), bg: await brightnessAt(v, [20, 20]) };
    check(bright.marker > bright.bg + 40, "画像が窓に描かれ、球は背景より明るい", bright);
    await shot(v, "1-default.png");
    await tid(v, "hip-cal-method").selectOption("attribute");
    check((await tid(v, "hip-attr-apply").isDisabled()) && /Pixel Spacing がありません/.test(await tid(v, "hip-attr-info").innerText()), "Pixel Spacing の無い画像では、属性からの校正は選べず理由が出る（負例）", await tid(v, "hip-attr-info").innerText());
    await tid(v, "hip-cal-method").selectOption("none");

    console.log("\n[2] 校正なしで目印を置く: 長さは画素で出る");
    await placePelvisLandmarks(v, S);
    const lldPx = await m(v, "legLengthDifference", "all");
    const wantPx = S.legLengthDifferenceMm / hipMmPerPx;
    check(lldPx.unit === "px" && near(lldPx.value, wantPx, 1.5), `脚長差は画素で出る（真値を画素に直すと ${wantPx.toFixed(1)} 画素）`, lldPx);
    check((await v.locator('[data-testid^="hip-m-"][data-unit="mm"]').count()) === 0, "校正なしの間、mm の値は 1 つも出ない（負例）");

    console.log("\n[3] 球のマーカーで校正する（球は股関節と同じ高さ）");
    await placeMarker(v, S);
    check((await calMethod(v)) === "marker", "球のマーカーで校正された", await tid(v, "hip-cal-text").innerText());
    const k1 = await mmPerPx(v);
    check(near(k1, hipMmPerPx, hipMmPerPx * 0.01), `mm/画素は、股関節の高さの値 ${hipMmPerPx.toFixed(4)} の ±1%`, k1);
    const lld = await m(v, "legLengthDifference", "all");
    check(lld.unit === "mm" && near(lld.value, S.legLengthDifferenceMm, 1.5 * PX), `脚長差（右 − 左）は真値 ${S.legLengthDifferenceMm.toFixed(2)} mm（許容 1.5 画素ぶん）`, lld);
    const dR = await m(v, "trochDistance", "R");
    const dL = await m(v, "trochDistance", "L");
    check(near(dR.value, S.trochDistanceMm.R, 1.5 * PX) && near(dL.value, S.trochDistanceMm.L, 1.5 * PX), `涙痕間線から小転子までは真値（右 ${S.trochDistanceMm.R.toFixed(2)}・左 ${S.trochDistanceMm.L.toFixed(2)} mm）`, { dR, dL });
    await tid(v, "hip-marker-diameter").fill("30");
    await tid(v, "hip-marker-diameter").dispatchEvent("change");
    await v.waitForTimeout(300);
    const dRwrong = await m(v, "trochDistance", "R");
    check(near(dRwrong.value / dR.value, 30 / 25, 0.001), "球の直径を 30 mm と誤って入れると、値が 30/25 倍にずれる（負例）", { before: dR.value, after: dRwrong.value });
    await tid(v, "hip-marker-diameter").fill("25");
    await tid(v, "hip-marker-diameter").dispatchEvent("change");
    await v.waitForTimeout(300);

    console.log("\n[4] テンプレートを置く");
    await tid(v, "hip-lm-canalL-place").click();
    await clickImage(v, S.subjectPx.canalL1);
    await clickImage(v, S.subjectPx.canalL2);
    await tid(v, "hip-side").selectOption("L");
    await tid(v, "hip-cup-size").selectOption("52");
    await tid(v, "hip-cup-add").click();
    await v.waitForTimeout(300);
    const posL = await dragTemplateTo(v, "hip-shape-cup-L", S.subjectPx.headL);
    check(Math.hypot(posL[0] - S.subjectPx.headL[0], posL[1] - S.subjectPx.headL[1]) <= 1.5, "カップをドラッグして、球（骨頭の代わり）の中心に置ける", { posL, want: S.subjectPx.headL });
    // 描いた輪郭の外径を画面から測る（受入条件: 仕様 ± 0.5 mm）
    const drawn = await v.evaluate(() => {
      const pts = (document.querySelector('[data-testid="hip-shape-cup-L"]')!.getAttribute("points") ?? "").split(" ").map((p) => p.split(",").map(Number));
      let span = 0;
      for (const a of pts) for (const b of pts) span = Math.max(span, Math.hypot(a[0] - b[0], a[1] - b[1]));
      return span;
    });
    const scale = Number(await attr(v, "hip-view", "data-scale"));
    const drawnMm = (drawn / scale) * k1;
    check(near(drawnMm, 52, 0.5), "描いたカップの外径は 52 mm ± 0.5 mm", drawnMm);
    check(near(drawn / scale, S.headWidthPx, 2), `描いたカップの幅が、画像の 52 mm の球の影の幅（${S.headWidthPx.toFixed(1)} 画素）と 2 画素以内で合う`, drawn / scale);
    const off = await m(v, "femoralOffset", "L");
    check(off.unit === "mm" && near(off.value, S.femoralOffsetMm, 2 * PX), `大腿骨オフセット（左）は真値 ${S.femoralOffsetMm.toFixed(2)} mm（許容 2 画素ぶん）`, off);
    check(near((await m(v, "cupDiameter", "L")).value, 52, 1e-9), "カップの外径の欄は 52 mm");
    // 右側: 傾けた円板（開口面の代わり）の長軸に、カップの開口面の線を合わせる
    await tid(v, "hip-side").selectOption("R");
    await tid(v, "hip-cup-add").click();
    await v.waitForTimeout(300);
    await dragTemplateTo(v, "hip-shape-cup-R", S.subjectPx.headR);
    const a = S.px.diskLong1;
    const b = S.px.diskLong2;
    let rot = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    if (rot > 90) rot -= 180;
    if (rot <= -90) rot += 180;
    await tid(v, "hip-rot-cup-R").fill(rot.toFixed(2));
    await tid(v, "hip-rot-cup-R").dispatchEvent("change");
    await v.waitForTimeout(300);
    const incl = await m(v, "inclination", "R");
    check(incl.unit === "deg" && near(incl.value, S.inclinationDeg, 0.5), `傾斜角（右）は真値 ${S.inclinationDeg.toFixed(2)} 度 ± 0.5`, incl);
    await tid(v, "hip-rot-cup-R").fill((rot + 5).toFixed(2));
    await tid(v, "hip-rot-cup-R").dispatchEvent("change");
    await v.waitForTimeout(300);
    const incl5 = await m(v, "inclination", "R");
    check(near(Math.abs(incl5.value - incl.value), 5, 0.02), "カップを 5 度回すと、傾斜角が 5 度変わる", { before: incl.value, after: incl5.value });
    await tid(v, "hip-rot-cup-R").fill(rot.toFixed(2));
    await tid(v, "hip-rot-cup-R").dispatchEvent("change");
    await tid(v, "hip-side").selectOption("L");
    await tid(v, "hip-stem-size").selectOption("3");
    await tid(v, "hip-stem-add").click();
    await v.waitForTimeout(300);
    const stemPos = await dragTemplateTo(v, "hip-shape-stem-L", S.subjectPx.headL);
    check(Math.hypot(stemPos[0] - S.subjectPx.headL[0], stemPos[1] - S.subjectPx.headL[1]) <= 1.5, "ステムをドラッグして、骨頭の中心（球の中心）に置ける", { stemPos, want: S.subjectPx.headL });
    check(near((await m(v, "stemLength", "L")).value, 140, 1e-9), "ステムの長さの欄は 140 mm（#3）");
    check(/汎用・製品ではありません/.test(await tid(v, "hip-placed-cup-L").innerText()), "置いたテンプレートの名前に「汎用・製品ではありません」");
    await shot(v, "2-planned.png");

    console.log("\n[5] 外部 AI 向けのツール: 公開前と、保存前");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "受け口が待ち受けている");
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "hip-check-client");
    await mcp.init();
    const hidden = await mcp.call(TOOL, {});
    check(hidden.isError && /unknown-tool/.test(hidden.text), "公開していない間は unknown-tool（負例）", hidden.text);
    const exposed = await mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean; error?: string }> } }).graphyDesktop.setMcp(p), { pluginTools: [PLUGIN_ID] });
    check(exposed.ok, "環境設定からプラグインのツールを公開できる", exposed);
    const empty = await mcp.call(TOOL, {});
    const emptyData = (empty.json as { data?: { ok?: boolean; found?: boolean } } | null)?.data;
    check(!empty.isError && emptyData?.ok === true && emptyData?.found === false, "保存前は「結果なし」", empty.text);

    console.log("\n[6] 保存（DICOM SR）");
    await applyMagnification(v, 0.5);
    const err = await statusOf(v);
    check(err.kind === "error" && /1 以上/.test(err.text) && (await calMethod(v)) === "marker", "拡大率に 1 未満を入れると、窓の中に理由が出て、校正は変わらない（負例）", err);
    await shot(v, "3-error.png");
    await tid(v, "hip-cal-method").selectOption("marker");
    await tid(v, "hip-save").click();
    const dialog = v.locator('[data-testid="plugin-save-confirm"]');
    await dialog.waitFor({ state: "visible", timeout: 15_000 });
    await shot(v, "4-save-confirm.png");
    await v.getByTestId("plugin-save-cancel").click();
    await v.waitForTimeout(800);
    const cancelled = await statusOf(v);
    check(cancelled.kind === "info" && /取り消しました/.test(cancelled.text), "本体の確認で取り消すと、窓の中に「取り消しました」", cancelled);
    check(findFiles().filter((f) => !filesBefore.has(f)).length === 0 && /まだ保存していません/.test(await tid(v, "hip-last-saved").innerText()), "取り消したときは、SR も入力も保存されない（負例）");
    await tid(v, "hip-save").click();
    await dialog.waitFor({ state: "visible", timeout: 15_000 });
    await v.getByTestId("plugin-save-confirm-button").click();
    await v.waitForFunction(() => document.querySelector('[data-testid="hip-status"]')?.getAttribute("data-kind") === "ok", undefined, { timeout: 30_000 });
    check(/保存しました/.test((await statusOf(v)).text), "保存の結果が、窓の中の状態の行に出る", await statusOf(v));
    check(/最後の保存/.test(await tid(v, "hip-last-saved").innerText()), "「最後の保存」の時刻が出る");
    await shot(v, "5-saved.png");
    await v.waitForTimeout(2500);
    const added = findFiles().filter((f) => !filesBefore.has(f));
    check(added.length === 1, "保管庫に新しいファイルが 1 件入る", added.length);
    const screen = {
      lld: (await m(v, "legLengthDifference", "all")).value, incl: (await m(v, "inclination", "R")).value, off: (await m(v, "femoralOffset", "L")).value,
      dR: (await m(v, "trochDistance", "R")).value, k: await mmPerPx(v),
    };
    if (added.length === 1) {
      fs.copyFileSync(added[0], path.join(OUT_DIR, "saved-sr.dcm"));
      const sr = JSON.parse(execFileSync("python3", ["-I", "-c", SR_DUMP, added[0]], { encoding: "utf8" })) as {
        modality: string; charset: string; study: string; nums: { name: string; value: number; unit: string; quals: string[]; path: string[] }[]; texts: { name: string; text: string }[];
      };
      fs.writeFileSync(path.join(OUT_DIR, "saved-sr.json"), JSON.stringify(sr, null, 2));
      const num = (re: RegExp, pathRe?: RegExp) => sr.nums.find((n) => re.test([n.name, ...n.quals].join(" | ")) && (!pathRe || pathRe.test(n.path.join(" | "))));
      check(sr.modality === "SR" && sr.study === truth.studyUid, "読み戻した文書は SR で、同じ検査に入っている", { modality: sr.modality });
      const nLld = num(/Leg length difference/);
      const nIncl = num(/inclination/i);
      const nOff = num(/Femoral offset/);
      const nCup = sr.nums.filter((n) => /Cup outer diameter/.test([n.name, ...n.quals].join(" | ")));
      check(!!nLld && near(nLld.value, screen.lld, 0.006) && nLld.unit === "mm", "SR の脚長差は画面の値と同じ（mm、負の値もそのまま）", nLld);
      check(!!nIncl && near(nIncl.value, screen.incl, 0.006) && nIncl.unit === "deg", "SR の傾斜角は画面の値と同じ（deg）", nIncl);
      check(!!nOff && near(nOff.value, screen.off, 0.006) && nOff.unit === "mm", "SR の大腿骨オフセットは画面の値と同じ（mm）", nOff);
      check(nCup.length === 2 && nCup.every((n) => n.value === 52 && n.unit === "mm"), "SR にカップの外径 52 mm が左右 2 つ", nCup);
      const allText = sr.texts.map((t) => `${t.name}: ${t.text}`).join("\n");
      check(allText.includes(`${screen.k.toFixed(4)} mm/画素`) && /球のマーカー/.test(allText), "SR の文に、校正の方法と mm/画素が日本語のまま読める", sr.texts.find((t) => /球のマーカー/.test(t.text)));
      check(/診断機器ではありません/.test(allText) && !/\?{3,}/.test(allText), "SR の文に注意書きがあり、文字化け（??? の並び）が無い");
      check(/ISO_IR 192/.test(sr.charset), "SR の文字コードは UTF-8（ISO_IR 192）", sr.charset);
    }
    check((await noticesOf(v)).length === 0, "ここまで、操作を止めるダイアログ（alert）は 1 回も出ていない", await noticesOf(v));

    console.log("\n[7] CSV");
    // 書き出す中身を取り出す（ファイルの保存ダイアログは開かない）
    await v.evaluate(`(function () {
      window.__csv = null;
      var orig = URL.createObjectURL;
      URL.createObjectURL = function (b) {
        b.arrayBuffer().then(function (buf) { window.__csvHead = Array.from(new Uint8Array(buf).slice(0, 3)); return b.text(); }).then(function (t) { window.__csv = t; });
        return orig.call(URL, b);
      };
      HTMLAnchorElement.prototype.click = function () { window.__csvName = this.download; };
    })()`);
    await tid(v, "hip-csv").click();
    await v.waitForFunction("window.__csv !== null", undefined, { timeout: 10_000 });
    const csv = (await v.evaluate("window.__csv")) as string;
    fs.writeFileSync(path.join(OUT_DIR, "export.csv"), csv);
    const csvLine = (re: RegExp) => csv.split("\r\n").find((l) => re.test(l)) ?? "";
    const lldCell = Number(csvLine(/^脚長差/).split(",")[2]);
    const head = (await v.evaluate("window.__csvHead")) as number[];
    check(head.join(",") === "239,187,191" && near(lldCell, screen.lld, 0.006) && /,mm,/.test(csvLine(/^脚長差/)), "CSV の脚長差の値の欄が、画面の値と同じ（mm）", csvLine(/^脚長差/));
    check(/球のマーカー/.test(csvLine(/^校正/)) && /診断機器ではありません/.test(csv), "CSV に校正の方法と注意書きがある", csvLine(/^校正/));
    check(![truth.patientId, truth.patientName, truth.studyUid, S.sopUid].some((x) => csv.includes(x)), "CSV に患者 ID・氏名・UID が 0 件");

    console.log("\n[8] 読み取りツール（保存後）");
    const got = await mcp.call(TOOL, {});
    const wrap = got.json as { untrusted?: boolean; source?: string; data?: Record<string, any> } | null;
    const data = wrap?.data ?? {};
    check(!got.isError && wrap?.untrusted === true && wrap?.source === `plugin:${PLUGIN_ID}`, "ツールが通り、結果に untrusted と source が付く", { untrusted: wrap?.untrusted, source: wrap?.source });
    const tm = (key: string, side: string | null) => (data.measurements ?? []).find((x: any) => x.key === key && x.side === side);
    check(data.found === true && data.calibration?.method === "marker" && near(data.calibration?.mmPerPixel, screen.k, 1e-9), "校正の方法と mm/画素が画面と同じ", data.calibration);
    check(near(tm("legLengthDifference", null)?.value, screen.lld, 0.006) && near(tm("inclination", "R")?.value, screen.incl, 0.006) && near(tm("femoralOffset", "L")?.value, screen.off, 0.006), "脚長差・傾斜角・オフセットが画面と同じ", data.measurements);
    check((data.templates ?? []).length === 3 && (data.templates ?? []).every((t: any) => t.source === "builtin"), "置いたテンプレート 3 つ（汎用）が返る", data.templates);
    const secrets = [truth.patientId, truth.patientName, truth.studyUid, S.seriesUid, S.sopUid];
    check(secrets.every((s) => s.length >= 3 && !got.text.includes(s)), "結果に患者 ID・氏名・UID が 0 件", { kinds: secrets.length });
    const audit = fs.existsSync(path.join(userData, "mcp-audit.jsonl")) ? fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8") : "";
    check(audit.includes("hip_templating_get_result") && secrets.every((s) => !audit.includes(s) && !mcp!.stderr.includes(s)), "監査ログにツール名が残り、患者の値は 0 件");

    console.log("\n[9] 開き直すと、保存した入力が戻る");
    await v.close();
    v = await openSeries("HIP-CAL");
    await openPlugin(v);
    check((await calMethod(v)) === "marker" && near(await mmPerPx(v), screen.k, 1e-9), "校正が戻る");
    check(near((await m(v, "legLengthDifference", "all")).value, screen.lld, 1e-9) && near((await m(v, "inclination", "R")).value, screen.incl, 1e-9) && near((await m(v, "femoralOffset", "L")).value, screen.off, 1e-9), "計測が保存の前と同じ値で戻る");
    check((await v.locator('[data-testid^="hip-shape-"]').count()) === 3 && /最後の保存/.test(await tid(v, "hip-last-saved").innerText()), "置いたテンプレート 3 つと「最後の保存」が戻る");
    await shot(v, "6-reopened.png");
    await v.close();

    // ---------------------------------------------------------------- HIP-OFF
    console.log("\n[10] 球のマーカーが股関節と違う高さにある画像");
    const O = truth.series["HIP-OFF"];
    v = await openSeries("HIP-OFF");
    await openPlugin(v);
    await placePelvisLandmarks(v, O);
    await placeMarker(v, O);
    const ratio = G.magnificationAtHip / G.magnificationAtOff;
    const offR = await m(v, "trochDistance", "R");
    check(near(offR.value, O.trochDistanceMm.R * ratio, 1.5 * PX), `涙痕間線から右の小転子までは、幾何から予測した値 ${(O.trochDistanceMm.R * ratio).toFixed(2)} mm（真値の ${ratio.toFixed(4)} 倍）になる`, offR);
    check(Math.abs(offR.value - O.trochDistanceMm.R) > 6 * PX, `このとき真値 ${O.trochDistanceMm.R.toFixed(2)} mm からは 6 画素ぶん以上ずれている（球の高さの違いが寸法の誤差になる）`, offR.value - O.trochDistanceMm.R);
    check(/高さ/.test(await tid(v, "hip-sec-cal").innerText()), "校正の欄に、球の高さの注意が出ている");
    await shot(v, "7-marker-off-plane.png");
    await applyMagnification(v, Number(G.magnificationAtHip.toFixed(4)));
    const fixedR = await m(v, "trochDistance", "R");
    check((await calMethod(v)) === "magnification" && near(fixedR.value, O.trochDistanceMm.R, 1.5 * PX), "股関節の高さの拡大率を手で入れると、真値に戻る", fixedR);
    check(near(Number(await tid(v, "hip-mag-spacing").inputValue()), G.imagerPixelSpacing, 1e-9), "検出器面の画素間隔の欄は、画像の属性（Imager Pixel Spacing）の値が入っている", await tid(v, "hip-mag-spacing").inputValue());
    await v.close();

    // ---------------------------------------------------------------- HIP-SWAP
    console.log("\n[11] 左右を入れ替えた配置");
    const W = truth.series["HIP-SWAP"];
    v = await openSeries("HIP-SWAP");
    await openPlugin(v);
    await placePelvisLandmarks(v, W);
    await applyMagnification(v, Number(G.magnificationAtHip.toFixed(4)));
    const lldW = await m(v, "legLengthDifference", "all");
    check(near(lldW.value, W.legLengthDifferenceMm, 1.5 * PX) && Math.sign(lldW.value) === -Math.sign(S.legLengthDifferenceMm), `脚長差の符号が反転する（真値 ${W.legLengthDifferenceMm.toFixed(2)} mm）`, lldW);
    await v.close();

    // ---------------------------------------------------------------- HIP-GEOM
    console.log("\n[12] 校正済みと書かれた画像（Pixel Spacing と校正の種別あり、白黒は MONOCHROME1）");
    const Gm = truth.series["HIP-GEOM"];
    v = await openSeries("HIP-GEOM");
    await shot(v, "8-geom-viewer.png");
    await openPlugin(v);
    const hostSpacingGeom = await attr(v, "hip-root", "data-host-spacing");
    console.log(`  記録: 本体が返す画素間隔（Pixel Spacing と Imager Pixel Spacing の両方を持つ画像）= ${hostSpacingGeom}`);
    const brightG = { marker: await brightnessAt(v, Gm.px.markerCenter), bg: await brightnessAt(v, [20, 20]), invert: await tid(v, "hip-invert").isChecked() };
    console.log(`  記録: MONOCHROME1 の画像の、窓での明るさ = ${JSON.stringify(brightG)}`);
    await tid(v, "hip-cal-method").selectOption("attribute");
    check(await tid(v, "hip-attr-apply").isEnabled(), "校正の種別（GEOMETRY）がある画像では、属性からの校正を選べる", await tid(v, "hip-attr-info").innerText());
    await tid(v, "hip-attr-apply").click();
    await v.waitForTimeout(300);
    check((await calMethod(v)) === "attribute" && near(await mmPerPx(v), hipMmPerPx, 1e-6), `属性の値 ${hipMmPerPx.toFixed(4)} mm/画素で校正される`, await tid(v, "hip-cal-text").innerText());
    await placePelvisLandmarks(v, Gm);
    const gR = await m(v, "trochDistance", "R");
    check(near(gR.value, Gm.trochDistanceMm.R, 1.5 * PX), "涙痕間線から右の小転子までは真値", gR);
    await shot(v, "9-geom-plugin.png");
    check((await noticesOf(v)).length === 0, "操作を止めるダイアログ（alert）は出ていない");
    await v.close();

    console.log("\n[13] 骨の形の画像（見た目の確認用）と、利用者の輪郭データ");
    if (hasBone && truth.bone) {
      const B = truth.bone;
      v = await openSeries("HIP-BONE");
      await openPlugin(v);
      await placeMarker(v, { px: { markerCenter: B.markerCenterPx }, markerWidthPx: B.markerWidthPx } as unknown as SeriesTruth);
      check((await calMethod(v)) === "marker" && near(await mmPerPx(v), hipMmPerPx, hipMmPerPx * 0.01), "骨の画像でも、球のマーカーで校正できる（股関節の高さの値の ±1%）", await mmPerPx(v));
      const bad = path.join(OUT_DIR, "user-bad.json");
      fs.writeFileSync(bad, JSON.stringify({ format: "graphy-hip-template", version: 1, unit: "inch", templates: [] }));
      await tid(v, "hip-user-file").setInputFiles(bad);
      await v.waitForTimeout(500);
      const badStatus = await statusOf(v);
      check(badStatus.kind === "error" && (await tid(v, "hip-user-select").locator("option").count()) === 0, "単位が mm でない輪郭データは、理由を出して読み込まない（負例）", badStatus);
      const r = 23;
      const arc = Array.from({ length: 19 }, (_, i) => [Number((-r * Math.cos((i * Math.PI) / 18)).toFixed(3)), Number((-r * Math.sin((i * Math.PI) / 18)).toFixed(3))]);
      const good = path.join(OUT_DIR, "user-good.json");
      fs.writeFileSync(good, JSON.stringify({ format: "graphy-hip-template", version: 1, unit: "mm", templates: [{ id: "check-cup-46", name: "Check cup", kind: "cup", sizeLabel: "46 mm", diameterMm: 46, outline: arc, center: [0, 0], opening: [[-r, 0], [r, 0]] }] }));
      await tid(v, "hip-user-file").setInputFiles(good);
      await v.waitForTimeout(500);
      check((await tid(v, "hip-user-select").locator("option").count()) === 1 && (await statusOf(v)).kind !== "error", "形式どおりの輪郭データは読み込まれ、一覧に出る", await statusOf(v));
      await tid(v, "hip-side").selectOption("L");
      await tid(v, "hip-user-add").click();
      await v.waitForTimeout(300);
      const posB = await dragTemplateTo(v, "hip-shape-cup-L", B.headL.px);
      check(Math.hypot(posB[0] - B.headL.px[0], posB[1] - B.headL.px[1]) <= 1.5 && near((await m(v, "cupDiameter", "L")).value, 46, 1e-9), "読み込んだカップ（46 mm）を、左の骨頭に置ける", posB);
      console.log(`  記録（目安。真値ではない）: 骨頭に球を当てはめた直径は 右 ${B.headR.diameterMm.toFixed(1)}・左 ${B.headL.diameterMm.toFixed(1)} mm`);
      await tid(v, "hip-stem-size").selectOption("3");
      await tid(v, "hip-stem-add").click();
      await v.waitForTimeout(300);
      const stemB = await dragTemplateTo(v, "hip-shape-stem-L", B.headL.px);
      check(Math.hypot(stemB[0] - B.headL.px[0], stemB[1] - B.headL.px[1]) <= 1.5, "汎用のステムを、左の骨頭に置ける", stemB);
      await tid(v, "hip-lm-trochR-place").click();
      await clickImage(v, B.trochR.px);
      await tid(v, "hip-lm-trochL-place").click();
      await clickImage(v, B.trochL.px);
      // 左の髄腔の軸の 2 点は、置いたステムの図形の上（図形に当たる点）に置く
      const onStem = (await tid(v, "hip-shape-stem-L").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit: number[][] = [];
        for (const fy of [0.55, 0.8]) for (let ix = 1; ix < 40; ix++) {
          const x = r.left + (r.width * ix) / 40;
          const y = r.top + Math.min(r.height * fy, window.innerHeight - r.top - 40);
          if (document.elementFromPoint(x, y) === el) { hit.push([x, y]); break; }
        }
        return hit;
      })) as number[][];
      await tid(v, "hip-lm-canalL-place").click();
      for (const [x, y] of onStem) { await v.mouse.click(x, y); await v.waitForTimeout(120); }
      check(onStem.length === 2 && (await attr(v, "hip-lm-canalL-state", "data-set")) === "true", "点を置く途中は、置いてあるステムの図形の上でも点が置ける", { onStem });
      await tid(v, "hip-fit").click();
      await v.waitForTimeout(400);
      const panelOverflow = await tid(v, "hip-panel").evaluate((el) => {
        const right = el.getBoundingClientRect().left + el.clientWidth;
        const wide = Array.from(el.querySelectorAll("*")).filter((c) => c.getBoundingClientRect().right > right + 1)
          .map((c) => `${c.tagName}[${c.getAttribute("data-testid") ?? ""}] +${Math.round(c.getBoundingClientRect().right - right)} "${(c.textContent ?? "").slice(0, 20)}"`);
        return { overflow: el.scrollWidth - el.clientWidth, wide: wide.slice(0, 8) };
      });
      check(panelOverflow.overflow <= 0, "右のパネルに横スクロールが出ない", panelOverflow);
      await shot(v, "10-bone.png");
      check((await noticesOf(v)).length === 0, "操作を止めるダイアログ（alert）は出ていない");
      await v.close();
    } else {
      console.log("未達（前提待ち）: 骨の地図（assets/bone-thickness.npz）が無いので、骨の形の画像での確認は行っていない。");
    }

    console.log("\n[14] 画像の大きさ");
    check(size.dpr === 1 && shots.length === (hasBone ? 10 : 9) && shots.every((s) => s.w === size.width && s.h === size.height), `撮影した画像は ${hasBone ? 10 : 9} 枚とも窓と同じ大きさ（${size.width}×${size.height}、拡大率 ${size.dpr}）`, shots);
    fs.writeFileSync(path.join(OUT_DIR, "facts.json"), JSON.stringify({ hostSpacing: { imagerOnly: hostSpacingCal, both: hostSpacingGeom }, monochrome1: brightG, monochrome2: bright }, null, 2));
    console.log("\n未達（前提待ち）: 実際の臨床の骨盤正面 X 線での確認（手元に無い）。CSV のファイルへの書き出し（保存ダイアログ）は通していない。");
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  process.exit(summary() > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
