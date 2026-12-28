/*
 * 放射線治療の画面（RT Plan の一覧・RT Image・線量の重ね合わせ・DVH）の実機検証。合成データを取り込んで操作する。
 * 真値は解析式（中心 (20,-10,0) mm・最大 60 Gy・σ = 28 mm のガウス分布）。
 *
 * 実行:  cd automator && npx tsx src/spike/rtScreensCheck.ts
 *        （pydicom のある Python が要る: GRAPHY_TEST_PYTHON、既定は python）
 * 前提: backend/target/graphy-next-backend.jar があること。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { WebDriver } from "../driver/webDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "rt-screens-check");
const DATA = path.join(OUT, "phantom");
const { check, summary } = createChecker();

const SIGMA = 28;
const MAX = 60;
const CENTER = [20, -10];
const CT = { spacing: 2.5, origin: -158.75, size: 128, slices: 40, z0: -48.75, dz: 2.5 };
const DOSE_VOXEL = 3;

const port = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

/** 開いている 2D ビューアのタイルへ、左の一覧のシリーズをドロップする。 */
async function drop(v: Page, label: string): Promise<void> {
  const tile = v.getByTestId("series-viewer-root").first();
  const box = (await tile.boundingBox())!;
  await v.getByText(label).first().dragTo(tile, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
  await v.waitForTimeout(3000);
}

/** path の d（CT の画素 index）を mm にする。 */
async function isodoseMm(v: Page, level: number): Promise<[number, number][]> {
  const d = (await v.locator(`[data-testid="dose-isodose"] path[data-level="${level}"]`).getAttribute("d")) ?? "";
  const n = (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < n.length; i += 2) out.push([CT.origin + n[i] * CT.spacing, CT.origin + n[i + 1] * CT.spacing]);
  return out;
}

async function main(): Promise<void> {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const py = process.env.GRAPHY_TEST_PYTHON ?? "python";
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-rt-phantom.py"), DATA], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const d = new WebDriver(
    { http: port("GRAPHY_AUTOMATOR_HTTP_PORT", 18710), scp: port("GRAPHY_AUTOMATOR_SCP_PORT", 18711), vite: port("GRAPHY_AUTOMATOR_VITE_PORT", 18713) },
    { viewport: { width: 1400, height: 900 }, locale: "ja-JP" },
  );
  await d.start();
  try {
    await resetDb(d.ports.http);
    const imported = await importPaths(d.ports.http, [DATA]);
    check((imported as { failed?: number }).failed === 0, "取り込みに失敗が無い", imported);
    await d.page.reload();
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await d.page.getByTestId("search-allperiod-chip").click();
    await d.page.getByTestId("search-submit-button").click();
    await d.page.locator('[data-testid^="study-row-"]').first().click();
    console.log("[0] RT Plan はプレビュー欄に一覧で出る");
    await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: /RT Plan/ }).first().click();
    const plan = d.page.getByTestId("rtplan-panel");
    await plan.getByTestId("rtplan-summary").waitFor({ state: "visible", timeout: 30_000 });
    const summaryText = (await plan.getByTestId("rtplan-summary").textContent()) ?? "";
    check(/分割回数 30/.test(summaryText) && /ビーム 2/.test(summaryText) && /211\.1/.test(summaryText), "分割 30・ビーム 2・MU の合計 211.1", summaryText);
    check((await plan.getByTestId("rtplan-beam").count()) === 2, "ビームの行が 2 本");
    check((await d.page.getByTestId("series-non-image-notice").count()) === 0, "「画像ではない」の案内は出さない");
    await plan.getByTestId("rtplan-open-0").click();
    check(((await plan.getByTestId("rtplan-control-points").textContent()) ?? "").includes("112.4"), "制御点の累積 MU が 112.4 で終わる");
    await d.page.screenshot({ path: path.join(OUT, "0-rtplan.png") });

    console.log("\n[0b] RT Image はアイソセンタ面の長さで出る");
    const dock = d.page.getByTestId("preview-dock-body");
    const openImage = async (name: RegExp) => {
      await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: name }).first().click();
      await dock.getByTestId("rtimage-info").waitFor({ state: "visible", timeout: 30_000 });
      await d.page.waitForTimeout(2000);
      return (await dock.getByTestId("rtimage-info").textContent()) ?? "";
    };
    const info = await openImage(/Portal image \(synthetic\)/);
    check(info.includes("0.533") && info.includes("SID 1500") && info.includes("SAD 1000") && info.includes("ガントリー 0°"), "画素 0.533 mm・SID・SAD・ガントリー", info);
    check((await dock.locator('[data-testid^="orientation-marker-"]').count()) === 0, "向きの記号は出さない");
    // 四角（画素 139 個 = 74.1 mm）の画面上の幅を、スケールバーの長さで mm にする。
    const bar = dock.getByTestId("scale-bar");
    const label = (await bar.textContent()) ?? "";
    const barMm = Number(/[\d.]+/.exec(label)?.[0]) * (/cm/.test(label) ? 10 : 1);
    const barPx = (await bar.boundingBox())!.width;
    const squarePx = await dock.locator("canvas").first().evaluate((c) => {
      const cv = c as HTMLCanvasElement;
      const copy = document.createElement("canvas");
      copy.width = cv.width;
      copy.height = cv.height;
      const g = copy.getContext("2d")!;
      g.drawImage(cv, 0, 0);
      const row = g.getImageData(0, Math.floor(cv.height / 2), cv.width, 1).data;
      let n = 0;
      for (let i = 0; i < row.length; i += 4) if (row[i] > 200) n++;
      return (n * cv.getBoundingClientRect().width) / cv.width;
    });
    const widthMm = (squarePx / barPx) * barMm;
    check(Math.abs(widthMm - 139 * (0.8 * 1000) / 1500) < 3, "四角の幅が 74.1 mm（±3）", { label, barPx, squarePx, widthMm });
    await d.page.screenshot({ path: path.join(OUT, "0b-rtimage.png") });
    // 操作パネルを閉じると画像が高くなる。装置の条件が右上の文字と重ならないことを見る。
    await d.page.getByTestId("series-controls-toggle").first().click();
    await d.page.waitForTimeout(1500);
    const overlap = await dock.evaluate((el) => {
      const info = el.querySelector('[data-testid="rtimage-info"]')!.getBoundingClientRect();
      const top = el.querySelector('[data-testid="corner-text-tr"]')?.getBoundingClientRect();
      return { found: !!top, gap: top ? info.top - top.bottom : 0 };
    });
    check(overlap.found && overlap.gap >= 0, "装置の条件が右上の文字と重ならない", overlap);
    await d.page.screenshot({ path: path.join(OUT, "0b-rtimage-closed.png") });
    await d.page.getByTestId("series-controls-toggle").first().click();
    const noSid = await openImage(/Portal image no SID/);
    check(noSid.includes("長さは測れません"), "SID が無ければ測れないと出す", noSid);
    const noSidBar = (await dock.getByTestId("scale-bar").count()) ? ((await dock.getByTestId("scale-bar").textContent()) ?? "") : "";
    check(!/mm|cm/.test(noSidBar), "SID が無ければ mm の目盛りを出さない", noSidBar);
    await d.page.screenshot({ path: path.join(OUT, "0b-rtimage-nosid.png") });

    await d.page.locator('[data-testid^="series-row-"]').filter({ hasText: /CT planning/ }).first().click();
    await d.page.waitForTimeout(2500);
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), () => true, 30_000);
    await v.setViewportSize({ width: 1400, height: 900 });
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);
    const tile = v.getByTestId("series-viewer-root").first();
    const box = (await tile.boundingBox())!;
    await v.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 45; i++) { await v.mouse.wheel(0, -100); await v.waitForTimeout(40); }
    for (let i = 0; i < 20; i++) { await v.mouse.wheel(0, 100); await v.waitForTimeout(80); }
    await v.waitForTimeout(1500);
    const sliceText = (await v.getByText(/^Z \d+\/40$/).first().textContent()) ?? "";
    const k = Number(/Z (\d+)\//.exec(sliceText)?.[1]) - 1;
    const z = CT.z0 + k * CT.dz;
    check(Math.abs(z) < 5, "線量の中心に近いスライスを表示している", { sliceText, z });

    console.log("\n[0c] 線量は単独では開かない");
    const tilesBefore = await v.getByTestId("series-viewer-root").count();
    await v.getByText(/#3 RTDOSE/).first().locator('xpath=following::button[normalize-space()="+" or normalize-space()="＋"][1]').click();
    await v.getByText("線量（RT Dose）は単独では開きません").waitFor({ state: "visible", timeout: 5000 });
    check((await v.getByTestId("series-viewer-root").count()) === tilesBefore, "タイルは増えず、理由を出す");

    console.log("\n[1] CT に線量をドロップすると、既定のまま色の重ねと等線量線 3 本が出る");
    await drop(v, "RT Dose (synthetic)");
    if ((await v.getByTestId("dose-control-bar").count()) === 0) {
      await v.getByTestId("series-controls-toggle").first().click();
      await v.waitForTimeout(1500);
    }
    check((await v.getByTestId("dose-control-bar").count()) === 1, "線量の操作欄が出た");
    check((await v.getByTestId("fusion-blend").count()) === 0, "画像の Fusion の操作欄は出ない");
    check((await v.getByTestId("dose-wash").count()) === 1, "色の重ねがある");
    check((await v.locator('[data-testid="dose-isodose"] path').count()) === 3, "等線量線が 3 本");
    const legend = (await v.getByTestId("dose-legend").textContent()) ?? "";
    // 格子の画素の中心は線量の中心から x・y に 0.5 mm、z に 1.5 mm ずれるので、格子の最大は 60 より小さい。
    const gridMax = (MAX * Math.exp(-(0.5 ** 2 + 0.5 ** 2 + 1.5 ** 2) / (2 * SIGMA * SIGMA))).toFixed(1);
    check(legend.includes("Gy") && legend.includes(`基準 100% = ${gridMax}`), `凡例の基準が格子の最大 ${gridMax} Gy`, legend);
    const painted = await v.getByTestId("dose-wash").evaluate((c) => {
      const cv = c as HTMLCanvasElement;
      const data = cv.getContext("2d")!.getImageData(0, 0, cv.width, cv.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
      return n;
    });
    // 下限 10%（6 Gy）の半径は σ·√(2 ln 10)。この断面の面積を画素数にする。
    const rCut = Math.sqrt(2 * SIGMA * SIGMA * Math.log(10) - z * z);
    const expected = (Math.PI * rCut * rCut) / CT.spacing ** 2;
    check(Math.abs(painted - expected) / expected < 0.1, "色が塗られた面積が下限 10% の円に一致（±10%）", { painted, expected });
    await v.screenshot({ path: path.join(OUT, "1-overlay.png") });

    console.log("\n[2] 等線量線の半径が解析値に一致（線量の 1 画素以内）");
    for (const level of [95, 90, 50]) {
      const r = Math.sqrt(2 * SIGMA * SIGMA * Math.log(100 / level) - z * z);
      const pts = await isodoseMm(v, level);
      const worst = pts.length ? Math.max(...pts.map(([x, y]) => Math.abs(Math.hypot(x - CENTER[0], y - CENTER[1]) - r))) : Infinity;
      check(worst <= DOSE_VOXEL, `${level}% の半径 ${r.toFixed(1)} mm`, { points: pts.length, worst });
    }

    console.log("\n[3] カーソルの線量");
    const wash = (await v.getByTestId("dose-wash").boundingBox())!;
    const at = (mm: number) => (mm - CT.origin + CT.spacing / 2) / (CT.size * CT.spacing);
    await v.mouse.move(wash.x + wash.width * at(CENTER[0]), wash.y + wash.height * at(CENTER[1]));
    await v.waitForTimeout(800);
    const body = (await v.locator("body").textContent()) ?? "";
    const m = /([\d.]+) Gy \((\d+)%\)/.exec(body);
    const truth = MAX * Math.exp(-(z * z) / (2 * SIGMA * SIGMA));
    check(!!m && Math.abs(Number(m[1]) - truth) < 1, "中心の値と割合が出る", { shown: m?.[0], truth });

    console.log("\n[4] 線と色を消せる");
    await v.getByTestId("dose-level-90").click();
    await v.waitForTimeout(500);
    check((await v.locator('[data-testid="dose-isodose"] path').count()) === 2, "90% を消すと 2 本");
    await v.getByTestId("dose-wash-toggle").uncheck();
    await v.waitForTimeout(500);
    check((await v.getByTestId("dose-wash").count()) === 0, "色の重ねを消せる");
    await v.getByTestId("dose-remove").click();
    await v.waitForTimeout(1000);
    check((await v.getByTestId("dose-isodose").count()) === 0 && (await v.getByTestId("dose-legend").count()) === 0, "外すと線と凡例が消える");

    console.log("\n[5] 負例: 重ねられない線量は理由を出す");
    for (const [label, reason] of [["Dose other frame of reference", "rtdose.frameOfReferenceMismatch"], ["Dose uneven frames", "rtdose.unevenFrames"]]) {
      await drop(v, label);
      const msg = v.getByTestId("dose-overlay-message");
      check((await msg.count()) === 1 && (await msg.getAttribute("data-reason")) === reason, `${label}: ${reason}`, await msg.allTextContents());
      check((await v.getByTestId("dose-isodose").count()) === 0, `${label}: 線は描かない`);
      await v.screenshot({ path: path.join(OUT, `5-${reason}.png`) });
      await v.getByTestId("dose-remove").click();
      await v.waitForTimeout(800);
    }

    console.log("\n[6] 負例: RT Image は重ねない");
    await drop(v, "Portal image (synthetic)");
    check((await v.getByTestId("fusion-blend").count()) === 0 && (await v.getByTestId("dose-control-bar").count()) === 0, "重ね合わせが作られない");

    console.log("\n[7] DVH（構造は RTSTRUCT を読み込む）");
    await v.getByText("ROI ツール", { exact: true }).click();
    await v.getByText(/ROI マネージャ/).first().click();
    await v.getByRole("button", { name: "RT ⬆" }).click();
    await v.getByTestId("roi-mgr-dvh").waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(1500);
    await v.getByTestId("roi-mgr-dvh").click();
    await v.getByTestId("dvh-table").waitFor({ state: "visible", timeout: 60_000 });
    const row = async (name: string) => {
      const cells = await v.getByTestId("dvh-row").filter({ hasText: name }).locator("td").allTextContents();
      return { cells, volume: Number(cells[1]), min: Number(cells[2]), mean: Number(cells[3]), max: Number(cells[4]), d95: Number(cells[5]) };
    };
    // PTV は線量の中心に置いた半径 28 mm の球。輪郭は CT の画素（2.5 mm）の境界になるので幅を持たせる。
    const R = 28;
    const dose = (r: number) => MAX * Math.exp(-(r * r) / (2 * SIGMA * SIGMA));
    let meanTruth = 0;
    for (let i = 0; i < 2000; i++) { const r = ((i + 0.5) * R) / 2000; meanTruth += (3 * dose(r) * r * r) / (R * R * R) * (R / 2000); }
    const ptv = await row("PTV");
    const volumeTruth = ((4 / 3) * Math.PI * R ** 3) / 1000;
    check(Math.abs(ptv.volume - volumeTruth) / volumeTruth < 0.05, `PTV の体積 ${volumeTruth.toFixed(1)} mL（±5%）`, ptv.cells);
    check(Math.abs(ptv.mean - meanTruth) < 1, `PTV の平均 ${meanTruth.toFixed(1)} Gy（±1）`, ptv.cells);
    const d95 = dose(R * Math.cbrt(0.95));
    check(Math.abs(ptv.d95 - d95) < 1.5, `PTV の D95 ${d95.toFixed(1)} Gy（±1.5）`, ptv.cells);
    check(Math.abs(ptv.max - dose(Math.sqrt(2.75))) < 0.2, "PTV の最大が格子の最大", ptv.cells);
    check((await v.getByTestId("dvh-curve").count()) === 2, "曲線が 2 本");
    // 線量格子は z = ±51 mm で、脊髄の輪郭（±50 mm）を覆う。
    check(!((await v.getByTestId("dvh-table").textContent()) ?? "").includes("一部が線量の外"), "格子の中の構造は「線量の外」と出さない");
    await v.getByTestId("dvh-metric-kind").selectOption("V");
    await v.getByTestId("dvh-metric-value").fill("45");
    await v.getByTestId("dvh-metric-add").click();
    // 45 Gy 以上は半径 σ√(2 ln(60/45)) の球。
    const v45 = ((SIGMA * Math.sqrt(2 * Math.log(MAX / 45))) / R) ** 3 * 100;
    const shown = Number((await row("PTV")).cells[6]);
    check(Math.abs(shown - v45) < 4, `PTV の V45Gy ${v45.toFixed(1)}%（±4）`, shown);
    await v.screenshot({ path: path.join(OUT, "7-dvh.png") });
    await v.getByTestId("dvh-dose").selectOption({ label: "Dose other frame of reference" });
    await v.getByTestId("dvh-message").waitFor({ state: "visible", timeout: 30_000 });
    check((await v.getByTestId("dvh-message").getAttribute("data-reason")) === "rtdose.frameOfReferenceMismatch", "基準座標系の違う線量は計算しない");
    check((await v.getByTestId("dvh-table").count()) === 0, "表は出ない");
    await v.getByTestId("dvh-close").click();
    check((await v.getByTestId("dvh-dialog").count()) === 0, "閉じる");
  } finally {
    await d.stop();
  }
}

main().then(() => summary()).catch((e) => { console.error(e); process.exit(1); });
