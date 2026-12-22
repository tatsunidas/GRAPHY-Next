/*
 * 3D ビューアの中心線を、Virtual endoscopy ウィンドウへ経路として渡して開く、の実アプリ検査（Electron・実マウス）。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… timeout 1500 npx tsx src/spike/virtualEndoFrom3dCheck.ts
 *
 * 曲がった空気の管の合成 CT。管の中心の曲線は式で決め、その上の点を 3D ビューアへ中心線として置く（検査用の入口）。
 *  - 3D ビューアに、内視鏡の入口（手動内視鏡経路・▶ 内視鏡）が無い
 *  - 中心線を選んで［Virtual endoscopy で開く］→ 別のウィンドウが開き、同じ点列の経路が足されて、内視鏡がその上（式の曲線 ±1.5 mm）で始まる
 *  - 開いたまま、もう 1 本渡すと、経路が 1 本増える（今の経路は変わらない）
 *  - 渡した経路は自動で保存され、ウィンドウを開き直しても 2 回は足されない
 *  - 3D ビューアの中心線は残っている
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { exitWithGeomError, exitWithSummary } from "./computeSpikeShared.js";
import { N, count, dist, endoAttr, position, ready, rotation, rows, toWorld, type Case, type V3 } from "./virtualEndoShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "virtual-endo-from3d");
const RADIUS = 5;
const A = (t: number): V3 => [-30 + 60 * t, 14 * Math.sin(2 * Math.PI * t), 14 * Math.sin(Math.PI * t) - 7];
const DA = Array.from({ length: 1201 }, (_, i) => A(i / 1200));
const LEN = DA.reduce((s, p, i) => (i === 0 ? 0 : s + dist(p, DA[i - 1])), 0);
const C: Case = { name: "tube", extra: [], rot: rotation(0, 0), shift: [10, -20, 30] };
const PTS = Array.from({ length: 13 }, (_, i) => toWorld(C, A(i / 12)));
const HALF = PTS.slice(0, 7);
const off = (w: V3) => Math.min(...DA.map((p) => dist(toWorld(C, p), w)));

interface Res { id: string; status: "合格" | "失敗" | "未達"; label: string }
const items: Res[] = [];
function ok(cond: boolean, id: string, label: string, detail?: unknown): void {
  items.push({ id, status: cond ? "合格" : "失敗", label });
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : ` — 実測 ${JSON.stringify(detail)}`}`);
}
function gen(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  const spheres = Array.from({ length: 241 }, (_, i) => ({ c: A(i / 240), r: RADIUS, v: -1000 }));
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-sphere-ct-phantom.py"), dir, "--spheres", JSON.stringify(spheres), "--n", String(N), "--bg", "40", "--shift", C.shift.join(","), "--patient-id", "PH-VE3"], { stdio: "inherit" });
}
interface Row { active: boolean; n: number; name: string }
const pathRows = async (v: Page): Promise<Row[]> =>
  (await v.evaluate(`[...document.querySelectorAll('[data-testid^="ve-paths-row-"]')].map(function(r, i){ var nm = document.querySelector('[data-testid="ve-paths-name-' + i + '"]'); return { active: r.dataset.active === "1", n: Number(r.dataset.n), name: nm ? nm.textContent : "" }; })`)) as Row[];
const addCenterline = async (v3: Page, pts: V3[]) => (await v3.evaluate(`window.__graphyDebug.addViewer3dCenterline(${JSON.stringify(pts)})`)) as string | null;
const savedPaths = async (port: number, seriesUid: string): Promise<{ points: V3[] }[]> => {
  const r = await fetch(`http://127.0.0.1:${port}/api/endo-paths?seriesUid=${encodeURIComponent(seriesUid)}`);
  if (r.status !== 200) return [];
  const j = (await r.json()) as { json: string };
  return (JSON.parse(j.json) as { paths: { points: V3[] }[] }).paths;
};

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const d = new DesktopDriver();
  await d.start();
  try {
    const main = d.page;
    const dir = path.join(OUT, "phantom");
    gen(dir);
    await resetDb(d.ports.http);
    await main.evaluate("localStorage.setItem('graphy.update.skipVersion', '9.9.9'); localStorage.setItem('graphy.locale','ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [dir]);
    ok(imp.imported === N && imp.failed === 0, "import", `合成 CT ${N} 枚を取り込めた`, imp);
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
    await selectFirstStudy(main, createStepRecorder());

    console.log("\n[3D ビューア]");
    const v3 = await d.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    v3.on("pageerror", (e) => console.log(`  [pageerror:3d] ${e.message.slice(0, 200)}`));
    await v3.locator('[data-testid="viewer3d-mode-mip"]').waitFor({ timeout: 300_000 });
    await v3.waitForTimeout(3000);
    const body0 = await v3.locator("body").innerText();
    ok((await v3.getByTestId("scene3d-endopath-toggle").count()) === 0 && !/手動内視鏡経路/.test(body0), "no-manual-path", "3D ビューアに「手動内視鏡経路」が無い");
    const id1 = await addCenterline(v3, PTS);
    ok(!!id1, "centerline", "式の曲線の上の 13 点を、中心線として 3D のシーンに置けた（前提）", id1);
    await v3.getByTestId(`scene3d-row-${id1}`).click();
    await v3.waitForTimeout(400);
    const body1 = await v3.locator("body").innerText();
    ok((await v3.getByTestId("scene3d-open-virtualendo").count()) === 1 && !/▶ 内視鏡/.test(body1), "open-button", "中心線を選ぶと［Virtual endoscopy で開く］が出る（「▶ 内視鏡」は無い）");
    await v3.screenshot({ path: path.join(OUT, "1-viewer3d.png") });
    // 行の文字は種別（「中心線」）と連結するので、名前は title から読む
    const name1 = (await v3.getByTestId(`scene3d-row-${id1}`).getAttribute("title")) ?? "";

    console.log("\n[Virtual endoscopy で開く]");
    const v = await d.waitForNewPage(() => v3.getByTestId("scene3d-open-virtualendo").click(), (u) => u.includes("#virtualendo"));
    v.on("pageerror", (e) => console.log(`  [pageerror] ${e.message.slice(0, 200)}`));
    await ready(v);
    for (let i = 0; i < 100 && (await pathRows(v)).length < 2; i++) await v.waitForTimeout(100);
    await v.waitForTimeout(1200);
    let r = await pathRows(v);
    const got = await rows(v);
    ok(r.length === 2 && r[1].active && r[1].n === PTS.length && got.length === PTS.length && got.every((p, i) => dist(p, PTS[i]) < 0.01), "handed", "同じ点列（13 点・0.01 mm 以内）の経路が足されて、選択中になる", { r, n: got.length });
    ok(name1.length > 0 && r[1]?.name === name1, "named", "経路に、3D のシーンの中心線と同じ名前が付く", { path: r[1]?.name, centerline: name1 });
    const notice = (await v.getByTestId("ve-paths-notice").count()) ? await v.getByTestId("ve-paths-notice").innerText() : "";
    ok(/3D ビューアの中心線/.test(notice) && notice.includes(`${PTS.length} 点`), "notice", "足したことを知らせる（点数つき）", notice);
    const len = await endoAttr(v, "data-length");
    ok((await endoAttr(v, "data-active")) === 1 && Math.abs(len / LEN - 1) < 0.04, "endo-starts", `内視鏡がその経路で始まり、長さが式の長さ（${LEN.toFixed(1)} mm ±4%）`, len);
    const offs: number[] = [];
    for (const val of ["200", "500", "800"]) {
      await v.getByTestId("ve-endo-slider").fill(val);
      await v.waitForTimeout(500);
      offs.push(off(await position(v)));
    }
    ok(offs.every((o) => o < 1.5), "on-curve", "内視鏡の位置（3 か所）が、管の式の曲線の上（±1.5 mm）", offs);
    await v.screenshot({ path: path.join(OUT, "2-virtual-endo.png") });
    const seriesUid = (await v.evaluate(`JSON.parse(localStorage.getItem("graphy-virtualendo-ctx")).series.seriesInstanceUid`)) as string;
    ok((await v.evaluate(`JSON.parse(localStorage.getItem("graphy-virtualendo-ctx")).importPath === undefined`)) === true, "consumed", "受け取った経路は、起動の受け渡しから消してある");

    console.log("\n[開いたまま、もう 1 本]");
    const id2 = await addCenterline(v3, HALF);
    await v3.getByTestId(`scene3d-row-${id2}`).click();
    await v3.waitForTimeout(300);
    await v3.getByTestId("scene3d-open-virtualendo").click();
    for (let i = 0; i < 100 && (await pathRows(v)).length < 3; i++) await v.waitForTimeout(100);
    await v.waitForTimeout(600);
    r = await pathRows(v);
    ok(r.length === 3 && r[2].active && r[2].n === HALF.length && r[1].n === PTS.length, "second", "ウィンドウを開いたまま渡すと、経路が 1 本増える（前の経路は変わらない。読み直しは起きない）", r);
    ok((await count(v)) === HALF.length, "second-active", "足した経路が選択中になる");

    console.log("\n[保存と、開き直し]");
    await v.waitForTimeout(2500);
    const saved = await savedPaths(d.ports.http, seriesUid);
    ok(saved.length === 3 && saved[1].points.length === PTS.length && saved[1].points.every((p, i) => dist(p, PTS[i]) < 0.01), "saved", "渡した経路が自動で保存されている（保存先を HTTP で読む）", saved.map((p) => p.points.length));
    await v.close();
    await main.waitForTimeout(800);
    const again = await d.waitForNewPage(async () => {
      await main.getByTestId("mainscreen-menu-image").click();
      await main.getByTestId("menu-item-virtualendo").click();
    }, (u) => u.includes("#virtualendo"));
    await ready(again);
    await again.waitForTimeout(2000);
    const r2 = await pathRows(again);
    ok(r2.length === 3 && r2.map((x) => x.n).join(",") === `0,${PTS.length},${HALF.length}`, "reopen", "メイン画面から開き直すと、保存した 3 本が戻る（同じ経路が 2 回は足されない）", r2);
    await again.close();

    const still = (await v3.evaluate(`[...document.querySelectorAll('[data-testid^="scene3d-row-"]')].length`)) as number;
    ok(still === 2, "centerline-kept", "3D ビューアのシーンに、中心線 2 本が残っている", still);
    await v3.close();
  } finally {
    await d.stop().catch(() => undefined);
  }
  const n = (s: Res["status"]) => items.filter((x) => x.status === s).length;
  console.log(`\n${n("合格")} 合格 / ${n("失敗")} 失敗 / ${n("未達")} 未達`);
  exitWithSummary({ name: "VirtualEndoFrom3d", passed: n("合格"), failures: items.filter((x) => x.status === "失敗").map((x) => x.id), unreached: items.filter((x) => x.status === "未達").map((x) => x.id) });
}

main().catch((e) => exitWithGeomError("VirtualEndoFrom3d", e));
