/*
 * 2D タイルの断面の向き切替（原画像・軸位・冠状・矢状）の実機検証スパイク。
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18290 GRAPHY_AUTOMATOR_SCP_PORT=18291 GRAPHY_AUTOMATOR_VITE_PORT=18293 \
 *     timeout 900 npx tsx src/spike/reformatTileCheck.ts
 *
 * 検査用データは `reformatGen.py` で**毎回 UID を新しく**作る。正解は 3D 形状（患者座標 LPS mm の球 2 個）で、
 * 画面の画像から測った球の重心（表示中の画像の IPP・IOP・画素間隔から患者座標へ）と突き合わせる。
 *
 *   1. RF-CT（CT・非対称の球・RescaleIntercept=-1024）: 原画像の重心が正解と一致（生成と測定の健全性）。
 *      軸位・冠状・矢状それぞれで、球を通る面へ送り、重心が正解と 1.5mm 以内。値の範囲が [-1000, 900]（校正の二重適用なし）。
 *      向きを替えても深さ（位置）が保たれる／原画像へ戻ると元のスライス。W/L は持ち越す。
 *   2. 排他・ガード: 断面中は ROI を作れない（原画像では作れる＝正の対照）、ThickSlab は使えない、逆に ThickSlab 中は無効＋理由。
 *   3. 形式: RF-VSRAD-TL（Enhanced MR・1 SOP=1 フレーム・最上位にも幾何）は有効で重心が一致。RF-VSRAD（幾何が機能グループのみ）・RF-ONE・RF-XA・RF-CTT・RF-RGB は理由つきで無効（押せない）。
 *   4. MCP: set_viewer_orientation（許可オフで出ない・オンで通る・画面と get_viewer_state の一致・undo・使えない形式は reformat-unavailable）。
 *
 * 前提: backend jar（今のビルド）・frontend の依存・desktop の electron・desktop/mcp/run.cjs（npm run build:mcp）・python3 + pydicom。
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
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "reformat-tile-check");
const TOL_MM = 1.5;

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

interface Probe {
  imageId: string;
  reformatted: boolean;
  rows: number;
  columns: number;
  ipp: number[] | null;
  iop: number[] | null;
  min: number;
  max: number;
  mean: number;
  hotCount: number;
  hotCentroidWorld: number[] | null;
  corner: number;
}
interface Manifest {
  patientId: string;
  series: Record<string, string>;
  grid: { cols: number; rows: number; nz: number; psCol: number; psRow: number; dz: number; x0: number; y0: number };
  spheres: { name: string; c: number[]; r: number; hu: number }[];
}

const probe = (p: Page, thr = 300): Promise<Probe | null> => p.evaluate(`window.__graphyDebug.getDisplayedImageProbe(${thr})`) as Promise<Probe | null>;
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const normalOf = (iop: number[]): number[] => [
  iop[1] * iop[5] - iop[2] * iop[4],
  iop[2] * iop[3] - iop[0] * iop[5],
  iop[0] * iop[4] - iop[1] * iop[3],
];
const depthOf = (pr: Probe): number => {
  const n = normalOf(pr.iop!);
  return pr.ipp![0] * n[0] + pr.ipp![1] * n[1] + pr.ipp![2] * n[2];
};

async function setZ(p: Page, z: number): Promise<void> {
  await p.getByTestId("dim-slider-z").fill(String(z));
  await p.waitForTimeout(700);
}
async function getZ(p: Page): Promise<number> {
  return Number(await p.getByTestId("dim-slider-z").inputValue());
}
async function ensureControls(p: Page): Promise<void> {
  if (!(await p.getByTestId("reformat-row").isVisible().catch(() => false))) {
    await p.getByTestId("series-controls-toggle").click().catch(() => {});
    await p.waitForTimeout(400);
  }
}
async function pickOrientation(p: Page, o: "native" | "axial" | "coronal" | "sagittal"): Promise<void> {
  await ensureControls(p);
  await p.getByTestId(`reformat-${o}`).click();
  if (o === "native") await p.getByTestId("reformat-badge").waitFor({ state: "detached", timeout: 15_000 });
  else await p.getByTestId("reformat-badge").waitFor({ state: "visible", timeout: 60_000 });
  await p.waitForTimeout(900);
}
const wlOf = async (p: Page) => ((await p.evaluate(`window.__graphyDebug.getViewportProperties()`)) as Array<{ windowLevel: { center: number; width: number } | null }>)[0]?.windowLevel ?? null;

/** 球を通る面（法線方向の深さが target）へ、スライダーで送る。k は 2 点の深さから求める。 */
async function goToDepth(p: Page, world: number[], thr = 300): Promise<{ k: number; pr: Probe }> {
  const k0 = await getZ(p);
  const a = (await probe(p, thr))!;
  // 面の法線は向きごとに違う（矢状は -X）ので、目標の深さは「面の法線と球の中心の内積」で求める。
  const nrm = normalOf(a.iop!);
  const target = world[0] * nrm[0] + world[1] * nrm[1] + world[2] * nrm[2];
  const next = k0 > 0 ? k0 - 1 : k0 + 1;
  await setZ(p, next);
  const b = (await probe(p, thr))!;
  const step = depthOf(b) - depthOf(a); // k が next-k0 動いたときの深さの差
  const perK = step / (next - k0);
  const k = Math.round(k0 + (target - depthOf(a)) / perK);
  await setZ(p, k);
  return { k: await getZ(p), pr: (await probe(p, thr))! };
}

async function openSeries(d: DesktopDriver, desc: string): Promise<Page> {
  const mainPage = d.page;
  const row = mainPage.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await row.click();
  const viewer = await d.waitForNewPage(
    () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
    (url) => url.includes("2dviewer"),
  );
  await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
  await viewer.waitForTimeout(2500);
  await ensureControls(viewer);
  return viewer;
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  const genDir = path.join(OUT_DIR, "data");
  fs.rmSync(genDir, { recursive: true, force: true });
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "reformatGen.py"), genDir, manifestPath], { stdio: "inherit" });
  const M = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
  const [S1, S2] = M.spheres;

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [genDir]);
    const mainPage = d.page;
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await selectFirstStudy(mainPage, createStepRecorder());

    // ── 1. RF-CT ──────────────────────────────────────────────────
    console.log("\n[1] RF-CT: 原画像・軸位・冠状・矢状（球の位置を患者座標で突き合わせる）");
    let v = await openSeries(d, "RF-CT");
    for (const o of ["native", "axial", "coronal", "sagittal"] as const) {
      check(await v.getByTestId(`reformat-${o}`).isEnabled(), `ボタン「${o}」が押せる`);
    }
    check((await v.getByTestId("reformat-badge").count()) === 0, "原画像のときは「再構成」バッジが出ない");
    await setZ(v, Math.round(S1.c[2] / M.grid.dz));
    const nat = (await probe(v))!;
    check(!nat.reformatted && !!nat.hotCentroidWorld && dist(nat.hotCentroidWorld, S1.c) <= TOL_MM, "原画像: 球 S1 の重心が正解の位置（生成と測定の健全性）", { got: nat.hotCentroidWorld, want: S1.c });
    check(Math.abs(nat.min - -1000) < 0.5 && Math.abs(nat.max - 900) < 0.5, "原画像: 値の範囲が [-1000, 900]（RescaleIntercept=-1024 が 1 回だけ当たる）", [nat.min, nat.max]);
    const zNative = await getZ(v);
    const wl0 = await wlOf(v);
    await v.screenshot({ path: path.join(OUT_DIR, "ct-native.png") });

    await pickOrientation(v, "axial");
    const ax = (await probe(v))!;
    check(ax.reformatted, "軸位: 表示中の画像が断面（graphy-reformat:）");
    check(!!ax.hotCentroidWorld && dist(ax.hotCentroidWorld, S1.c) <= TOL_MM, "軸位: 切り替えた直後に、球 S1 の重心が正解の位置（深さが保たれる）", { got: ax.hotCentroidWorld, want: S1.c });
    check(Math.abs(ax.min - -1000) < 0.5 && ax.max <= 900.5 && ax.max > 800, "軸位: 値の範囲が [-1000, 〜900]（校正を二重に当てていない）", [ax.min, ax.max]);
    const badge = await v.getByTestId("reformat-badge").innerText();
    check(/再構成/.test(badge) && /軸位/.test(badge) && /\d+\/\d+/.test(badge), "バッジ「再構成: 軸位（補間）k/N」", badge);
    const wlAx = await wlOf(v);
    check(!!wl0 && !!wlAx && wl0.center === wlAx.center && wl0.width === wlAx.width, "W/L が持ち越される", { wl0, wlAx });
    await v.screenshot({ path: path.join(OUT_DIR, "ct-axial.png") });

    await pickOrientation(v, "coronal");
    const co0 = (await probe(v))!;
    check(co0.reformatted && co0.rows !== nat.rows, "冠状: 断面に切り替わった（行数が原画像と違う）", [co0.rows, nat.rows]);
    const co = await goToDepth(v, S1.c);
    check(!!co.pr.hotCentroidWorld && dist(co.pr.hotCentroidWorld, S1.c) <= TOL_MM, "冠状: 球 S1 を通る面で、重心が正解の位置", { got: co.pr.hotCentroidWorld, want: S1.c });
    check(Math.abs(co.pr.min - -1000) < 0.5 && co.pr.max > 800 && co.pr.max <= 900.5, "冠状: 値の範囲が [-1000, 〜900]", [co.pr.min, co.pr.max]);
    await v.screenshot({ path: path.join(OUT_DIR, "ct-coronal.png") });

    await pickOrientation(v, "sagittal");
    const sa = await goToDepth(v, S1.c);
    check(!!sa.pr.hotCentroidWorld && dist(sa.pr.hotCentroidWorld, S1.c) <= TOL_MM, "矢状: 球 S1 を通る面で、重心が正解の位置", { got: sa.pr.hotCentroidWorld, want: S1.c });
    await v.screenshot({ path: path.join(OUT_DIR, "ct-sagittal.png") });

    // S2 は別の深さにある: 矢状で S1 の面には載らない（面が本当に動く／位置が取り違えられていない）。
    check(sa.pr.hotCount > 0 && dist(sa.pr.hotCentroidWorld!, S2.c) > 10, "矢状: S1 の面に S2 は載っていない（非対称）");

    // 深さの保持: 矢状 → 冠状 で、冠状の深さは直前に居た冠状の位置（S1.y）を覚えていない（P の法線成分だけ替わる）が、
    // 矢状で動かした x は保たれ、冠状の面でも S1.x の位置に球が出る（面内の位置が P に従う）。
    await pickOrientation(v, "coronal");
    const co2 = (await probe(v))!;
    check(!!co2.hotCentroidWorld && Math.abs(co2.hotCentroidWorld[1] - S1.c[1]) <= M.grid.psRow + 0.1, "矢状→冠状: 位置 P が保たれ、冠状の面も S1 を通る", { got: co2.hotCentroidWorld, want: S1.c });
    await pickOrientation(v, "native");
    const back = (await probe(v))!;
    check(!back.reformatted && (await getZ(v)) === zNative, "原画像へ戻ると、元のスライスに戻る", { z: await getZ(v), zNative });
    check(!!back.hotCentroidWorld && dist(back.hotCentroidWorld, S1.c) <= TOL_MM, "戻った原画像で球 S1 が見える");
    const wlBack = await wlOf(v);
    check(!!wl0 && !!wlBack && wl0.center === wlBack.center && wl0.width === wlBack.width, "原画像へ戻っても W/L は同じ");
    check((await v.getByTestId("reformat-badge").count()) === 0, "原画像へ戻るとバッジが消える");

    // ── 2. 排他・ガード ──────────────────────────────────────────
    console.log("\n[2] 排他・ガード（ROI・ThickSlab）");
    const anns = async () => ((await v.evaluate(`window.__graphyDebug.getAnnotationCanvasPoints()`)) as unknown[]).length;
    const drawRect = async () => {
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
      await v.waitForTimeout(250);
      const host = v.getByTestId("viewer2d-canvas-host");
      const box = (await host.boundingBox())!;
      await v.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
      await v.evaluate(`(function(){var c=document.querySelector('[data-testid="viewer2d-canvas-host"] canvas');var r=c.getBoundingClientRect();
        function f(t,x,y,b){var o={bubbles:true,cancelable:true,composed:true,clientX:r.left+x,clientY:r.top+y,button:0,buttons:b};
          c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));}
        var x0=r.width*0.4,y0=r.height*0.4;f("pointermove",x0,y0,0);f("pointerdown",x0,y0,1);for(var i=1;i<=8;i++)f("pointermove",x0+i*12,y0+i*9,1);f("pointerup",x0+96,y0+72,0);})()`);
      await v.waitForTimeout(800);
    };
    await drawRect();
    check((await anns()) === 1, "正の対照: 原画像では ROI を描ける", await anns());
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /^(ROI を全消去|Clear ROIs)$/ }).first().click();
    await v.waitForTimeout(600);
    // 検査の前提（機能の要件ではない）。全消去の後に何か残る環境でも、断面で「増えない」ことは基準線との差で見る。
    console.log(`  [info] 原画像の ROI 全消去のあとに残った注釈: ${await anns()} 件（断面の検査は、この件数を基準に増減を見る）`);
    await pickOrientation(v, "coronal");
    const annBase = await anns();
    await drawRect();
    check((await anns()) === annBase, "断面では ROI を作れない（描いた前後で件数が増えない）", { before: annBase, after: await anns() });
    const toastTxt = await v.locator("body").innerText();
    check(/断面（再構成）の表示中は ROI/.test(toastTxt), "断面では、理由の toast が出る");
    check(await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").isDisabled(), "断面の表示中は ThickSlab のチェックが無効");
    await pickOrientation(v, "native");
    await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").check();
    await v.waitForTimeout(900);
    check(await v.getByTestId("reformat-coronal").isDisabled(), "ThickSlab 中は断面のボタンが押せない");
    const why = await v.getByTestId("reformat-unavailable").innerText().catch(() => "");
    check(/ThickSlab/.test(why), "無効の理由が出ている（ThickSlab）", why);
    await v.getByText("ThickSlab", { exact: true }).locator("xpath=..").locator("input").uncheck();
    await v.waitForTimeout(700);
    check(await v.getByTestId("reformat-coronal").isEnabled(), "ThickSlab を戻すと、再び押せる");
    await v.close();

    // ── 3. 形式 ──────────────────────────────────────────────────
    console.log("\n[3] 形式: Enhanced MR の 1 SOP=1 フレーム（VSRAD 型）、それ以外は理由つきで無効");
    // 最上位にも向き・位置がある形は、SOP クラスが Enhanced でも通常のスタックと同じに有効（SOP クラス・NumberOfFrames で決めない）。
    v = await openSeries(d, "RF-VSRAD-TL");
    const vEnabled = await v.getByTestId("reformat-coronal").isEnabled();
    check(vEnabled, "VSRAD 型（最上位にも幾何あり）: 断面のボタンが押せる（Enhanced の SOP クラスでも 1 枚 1 スライスなら有効）");
    if (vEnabled) {
      await setZ(v, Math.round(S1.c[2] / M.grid.dz));
      await pickOrientation(v, "coronal");
      const vc = await goToDepth(v, S1.c, 1600); // MR の値は HU+1000（体部 1030・S1 1900）。閾値 1600 で S1 だけ
      check(!!vc.pr.hotCentroidWorld && dist(vc.pr.hotCentroidWorld, S1.c) <= TOL_MM, "VSRAD 型: 冠状で球 S1 の重心が正解の位置", { got: vc.pr.hotCentroidWorld, want: S1.c });
      await v.screenshot({ path: path.join(OUT_DIR, "vsrad-tl-coronal.png") });
    }
    await v.close();
    // 向き・位置が機能グループの中にだけある標準の形: バックエンドのレイアウトに向きが入らない（既存の制約）ので、
    // 押す前に理由つきで無効にする（押してから汎用エラーにしない）。
    v = await openSeries(d, "RF-VSRAD");
    check(await v.getByTestId("reformat-coronal").isDisabled(), "VSRAD 型（機能グループのみ）: 押せない");
    const fgWhy = await v.getByTestId("reformat-unavailable").innerText().catch(() => "");
    check(/向き・位置/.test(fgWhy), "VSRAD 型（機能グループのみ）: 「向き・位置が読めない」の理由が出ている", fgWhy);
    await v.close();
    const negatives: Array<[string, RegExp]> = [
      ["RF-ONE", /1 枚|スライス/],
      ["RF-XA", /空間|マルチフレーム|動画|スライス/],
      ["RF-CTT", /時相/],
      ["RF-RGB", /形式|モダリティ|CT\/MR/],
    ];
    for (const [desc, why] of negatives) {
      const nv = await openSeries(d, desc);
      const dis = await nv.getByTestId("reformat-axial").isDisabled().catch(() => true);
      const reason = await nv.getByTestId("reformat-unavailable").innerText().catch(() => "");
      const hidden = (await nv.getByTestId("reformat-row").count()) === 0;
      check(dis || hidden, `${desc}: 断面のボタンが押せない（または出ない）`, { dis, hidden });
      if (!hidden) check(why.test(reason), `${desc}: 無効の理由が出ている`, reason);
      check((await nv.getByTestId("reformat-badge").count()) === 0, `${desc}: 断面にならない`);
      await nv.close();
    }

    // ── 4. MCP ───────────────────────────────────────────────────
    console.log("\n[4] MCP: set_viewer_orientation");
    v = await openSeries(d, "RF-CT");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "受け口が待ち受けている");
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "reformat-check");
    await mcp.init();
    const names = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    check(!(await names()).includes("set_viewer_orientation"), "既定（表示操作の許可オフ）: ツールが一覧に出ない");
    const denied = await mcp.call("set_viewer_orientation", { orientation: "coronal" });
    check(denied.isError && /control-disabled/.test(denied.text), "オフで呼ぶと control-disabled", denied.text);
    check(!(await probe(v))!.reformatted, "オフでは画面が変わらない");
    prefs(true);
    check((await names()).includes("set_viewer_orientation"), "オン: ツールが一覧に出る");
    const st0 = (await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] };
    check(st0.tiles[0].orientation === "native" && st0.tiles[0].reformatAvailable === true, "get_viewer_state: orientation=native・reformatAvailable=true", st0.tiles[0]);
    const r1 = await mcp.call("set_viewer_orientation", { orientation: "coronal" });
    check(!r1.isError, "set_viewer_orientation(coronal) が通る", r1.text);
    await v.getByTestId("reformat-badge").waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(800);
    const st1 = (await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] };
    check(st1.tiles[0].orientation === "coronal" && (await probe(v))!.reformatted, "画面（断面）と get_viewer_state の向きが一致", st1.tiles[0]);
    check(/冠状/.test(await v.getByTestId("reformat-badge").innerText()), "画面のバッジも冠状");
    check(JSON.stringify(st1).includes(M.patientId) === false && !/RFTEST/.test(JSON.stringify(st1)), "状態に患者の値が 0 件");
    const bad = await mcp.call("set_viewer_orientation", { orientation: "oblique" });
    check(bad.isError && /bad-arg/.test(bad.text), "未知の向きは符号で拒否", bad.text);
    const un = await mcp.call("undo_viewer_action", {});
    check(!un.isError, "undo が通る", un.text);
    await v.getByTestId("reformat-badge").waitFor({ state: "detached", timeout: 15_000 });
    check(!(await probe(v))!.reformatted, "undo で原画像に戻る（画面）");
    check(((await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] }).tiles[0].orientation === "native", "undo 後の状態も native");
    await v.close();
    v = await openSeries(d, "RF-ONE");
    const r2 = await mcp.call("set_viewer_orientation", { orientation: "axial" });
    check(r2.isError && /reformat-unavailable/.test(r2.text), "使えない形式（1 枚）は reformat-unavailable", r2.text);
    check((await v.getByTestId("reformat-badge").count()) === 0, "そのとき画面は変わらない");
    const st2 = (await mcp.call("get_viewer_state")).json as { tiles: Record<string, unknown>[] };
    check(st2.tiles[0].reformatAvailable === false, "get_viewer_state: reformatAvailable=false", st2.tiles[0]);
    await v.close();
  } finally {
    mcp?.close?.();
    await d.stop();
  }

  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  for (const f of failures) console.log(`  - ${f}`);
  console.log(`スクリーンショット: ${OUT_DIR}`);
  process.exit(failures.length ? 1 : 0);
}

void main();
