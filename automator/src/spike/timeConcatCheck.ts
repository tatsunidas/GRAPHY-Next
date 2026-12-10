/*
 * 複数シリーズを時間方向（T 軸）に連結して開く機能の実機検証（Electron・実際の backend）。
 *
 * 実行:  cd automator && python3 scripts/make-time-concat-phantom.py <フォルダ> &&
 *        GRAPHY_AUTOMATOR_HTTP_PORT=19790 GRAPHY_AUTOMATOR_SCP_PORT=19791 GRAPHY_AUTOMATOR_VITE_PORT=19793 \
 *          npx tsx src/spike/timeConcatCheck.ts <フォルダ>
 *
 * 画素は 1 画像ごとに一様な値 1000*(phase+1) + 100*c + z（phase = 元のシリーズの番号 1,2,3 → 0,1,2）。表示中の画像の平均値から、
 * どのシリーズのどの C・Z が出ているかを読む（getDisplayedImageProbe）。
 *   1. 既定のまま（方向・並びに触れない）: 空間が通らないので時間が既定、並びは取得時刻の順（#2 → #3 → #1）、開ける。
 *   2. T・C・Z を動かして、表示の画素値が元のシリーズの値と一致する（C なし・C あり）。
 *   3. 負例: 条件を 1 つだけ壊したシリーズ 7 種は、理由を出して開けない（開かれない）。
 *   4. 並びを ↑↓ で変えると、T の対応が変わる。
 *   5. ROI は表示中の時相の元のシリーズに紐づく。
 *   6. 時間連結タイルから MPR・3D・Slicer を開くと、表示中の時相の元シリーズになる（開いたまま時相を変えても追従する）。
 *   7. MCP: go_to_phase（オフは拒否・範囲外は端・不正値は bad-arg・画面と一致）、get_viewer_state の phaseCount/phase、患者情報 0 件。
 *   8. 開く前後で元のデータは変わらない（取り込んだ件数と元ファイルのハッシュ）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "time-concat-check");
const PHANTOM = process.argv[2];
if (!PHANTOM) throw new Error("使い方はファイル先頭を参照");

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

const val = (phase: number, c: number, z: number) => 1000 * (phase + 1) + 100 * c + z;

function hashDir(dir: string): string {
  const h = crypto.createHash("sha256");
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (n.endsWith(".dcm")) h.update(n).update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
}

async function setRange(tile: Locator, selector: string, v: number): Promise<void> {
  await tile.locator(selector).first().evaluate((el, val) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, String(val));
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  }, v);
}
const T_SLIDER = '[data-testid^="dim-slider-other"]';
const C_SLIDER = '[data-testid="dim-slider-c"]';

/** 表示中の画像の平均値（一様な画像なので、そのまま符号化した値）。viewport は tile の並び。 */
async function shown(v: Page, vpIndex: number): Promise<number | null> {
  await v.waitForTimeout(500);
  const r = (await v.evaluate(`(function(){ var p = window.__graphyDebug.getDisplayedImageProbe(-1, ${vpIndex}); return p ? p.mean : null; })()`)) as number | null;
  return r === null ? null : Math.round(r);
}

async function tileCount(v: Page): Promise<number> {
  return v.locator('[data-testid="series-viewer-root"]').count();
}

async function pickSeries(v: Page, numbers: number[]): Promise<void> {
  const panel = v.getByTestId("left-panel");
  const clear = panel.getByRole("button", { name: /^(選択を解除|Clear selection)$/ });
  if (await clear.isVisible().catch(() => false)) await clear.click();
  const picks = panel.getByTestId("series-concat-pick");
  const n = await picks.count();
  const byNo = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const t = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
    const m = /^#(\d+)/.exec(t);
    if (m) byNo.set(Number(m[1]), i);
  }
  for (const no of numbers) {
    const i = byNo.get(no);
    if (i === undefined) throw new Error(`シリーズ #${no} が左パネルに無い`);
    await picks.nth(i).check();
    await v.waitForTimeout(150);
  }
}

async function openDialog(v: Page, numbers: number[]): Promise<Locator> {
  await pickSeries(v, numbers);
  await v.getByTestId("left-panel").getByTestId("series-concat-open").click();
  const dlg = v.getByTestId("open-concat-dialog");
  await dlg.waitFor({ state: "visible", timeout: 20_000 });
  await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
  await v.waitForTimeout(1500);
  return dlg;
}

async function violations(dlg: Locator): Promise<string[]> {
  return (await dlg.locator('[data-testid^="open-concat-violation-"]').evaluateAll((es) => es.map((e) => e.getAttribute("data-testid")!.replace("open-concat-violation-", "")))).sort();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);
  const hashBefore = hashDir(PHANTOM);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  let mcp: McpStdio | null = null;
  try {
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [PHANTOM]);
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const seriesList = async () => {
      const s = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesNumber: number; numberOfInstances: number }[];
      return s;
    };
    const before = await seriesList();
    const uidOf = (no: number) => before.find((s) => s.seriesNumber === no)!.seriesInstanceUid;
    check(before.length === 13, "ファントムの 13 シリーズが取り込まれた", before.length);

    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    const later = main.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    v.on("dialog", (dl) => void dl.accept());
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(2500);
    const tiles0 = await tileCount(v);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "time-concat-check");
    await mcp.init();

    // ── 1. 既定のまま（C あり）──
    console.log("\n[1] 既定のまま開く（C あり: #1 #2 #3）");
    let dlg = await openDialog(v, [1, 2, 3]);
    await v.screenshot({ path: path.join(OUT_DIR, "dialog-withc.png") });
    check(await dlg.getByTestId("open-concat-axis-t").isChecked(), "空間が通らないので、既定は時間");
    check((await dlg.getByTestId("open-concat-ok-time").count()) === 1, "「時間方向に連結できます」が出る", await dlg.getByTestId("open-concat-status").innerText());
    check(/取得日時/.test((await dlg.getByTestId("open-concat-order-source").textContent()) ?? ""), "並び順の出所は取得日時");
    const rows = (await dlg.getByTestId("open-concat-phase").allTextContents()).map((s) => /#(\d+)/.exec(s)?.[1]);
    check(JSON.stringify(rows) === JSON.stringify(["2", "3", "1"]), "並びは取得時刻の順（#2 → #3 → #1。シリーズ番号の順ではない）", rows);
    await dlg.getByTestId("open-concat-confirm").click();
    const banner = v.getByTestId("series-concat-banner");
    await banner.waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(2500);
    await v.screenshot({ path: path.join(OUT_DIR, "tile-withc-t0.png") });
    check(/時間連結/.test((await banner.textContent()) ?? ""), "バナーは「時間連結」", await banner.textContent());
    check((await tileCount(v)) === tiles0 + 1, "タイルが 1 つ増えた");
    const tile = v.locator('[data-testid="series-viewer-root"]').last();
    const vp = (await tileCount(v)) - 1;

    // ── 2. T・C・Z を動かして画素値を元のシリーズと突き合わせる ──
    console.log("\n[2] T・C・Z と表示の画素値");
    const timeOrder = [1, 2, 0]; // phase（#2, #3, #1）
    check((await tile.locator(T_SLIDER).count()) > 0 && (await tile.locator(C_SLIDER).count()) > 0, "T スライダーと C スライダーがある");
    const tmax = Number(await tile.locator(T_SLIDER).first().getAttribute("max"));
    check(tmax === 2, "T は 3 時相（max=2）", tmax);
    let bad = 0;
    const mism: unknown[] = [];
    for (let t = 0; t < 3; t++) {
      for (let c = 0; c < 2; c++) {
        await setRange(tile, T_SLIDER, t);
        await setRange(tile, C_SLIDER, c);
        for (const z of [0, 3]) {
          await mcp.call("noop").catch(() => undefined);
          bad += 0;
          const got = await shown(v, vp);
          // Z は UI の送りで合わせる（Z スライダー）
          void got;
        }
      }
    }
    // Z は MCP の go_to_slice（表示操作を許可したうえで）で動かす
    prefs(true);
    await v.locator('[data-testid="series-viewer-root"]').last().click({ position: { x: 10, y: 10 } });
    let n = 0;
    for (let t = 0; t < 3; t++) {
      for (let c = 0; c < 2; c++) {
        await setRange(tile, T_SLIDER, t);
        await setRange(tile, C_SLIDER, c);
        for (const z of [0, 1, 3]) {
          const r = await mcp.call("go_to_slice", { index: z });
          if (r.isError) { mism.push({ t, c, z, err: r.text }); bad++; continue; }
          const got = await shown(v, vp);
          const want = val(timeOrder[t], c, z);
          n++;
          if (got !== want) { bad++; mism.push({ t, c, z, got, want }); }
        }
      }
    }
    check(bad === 0 && n === 18, `表示の画素値が元のシリーズの (phase, c, z) の値と 18 点すべて一致`, { n, mism });
    await setRange(tile, T_SLIDER, 1);
    await setRange(tile, C_SLIDER, 1);
    await v.waitForTimeout(500);
    await v.screenshot({ path: path.join(OUT_DIR, "tile-withc-t1c1.png") });
    const tLabel = await tile.locator(T_SLIDER).first().evaluate((e) => e.parentElement?.textContent ?? "");
    check(/#3/.test(tLabel), "T スライダーに表示中の時相の名前（#3）が出る", tLabel);
    const cLabelOk = await tile.locator(C_SLIDER).first().evaluate((e) => e.parentElement?.textContent ?? "");
    check(/\S/.test(cLabelOk), "C スライダーの表示がある", cLabelOk);

    // ── 3. ROI は表示中の時相の元のシリーズに紐づく ──
    console.log("\n[3] ROI の紐づけ");
    prefs(true);
    const canvasHost = tile.locator('[data-testid="viewer2d-canvas-host"]');
    const box = await canvasHost.boundingBox();
    const drawRect = async (fx: number) => {
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
      await v.waitForTimeout(250);
      // 最後のタイル（連結タイル）の canvas に、合成イベントで描く
      await v.evaluate(`(function(fx){
        var hosts = document.querySelectorAll('[data-testid="viewer2d-canvas-host"] canvas');
        var canvas = hosts[hosts.length - 1];
        var r = canvas.getBoundingClientRect();
        var x0 = r.width * fx, y0 = r.height * 0.4;
        function fire(type, x, y, btns) {
          var c = { bubbles: true, cancelable: true, composed: true, clientX: r.left + x, clientY: r.top + y, button: 0, buttons: btns };
          canvas.dispatchEvent(new PointerEvent(type, Object.assign({}, c, { pointerId: 1, pointerType: "mouse", isPrimary: true })));
          canvas.dispatchEvent(new MouseEvent(type.replace("pointer", "mouse"), c));
        }
        fire("pointermove", x0, y0, 0); fire("pointerdown", x0, y0, 1);
        for (var i = 1; i <= 8; i++) fire("pointermove", x0 + 5 * i, y0 + 4 * i, 1);
        fire("pointerup", x0 + 40, y0 + 32, 0);
      })(${fx})`);
      await v.keyboard.press("Escape");
      await v.waitForTimeout(500);
    };
    await setRange(tile, T_SLIDER, 1);
    await v.waitForTimeout(500);
    if (box) await drawRect(0.3);
    await setRange(tile, T_SLIDER, 2);
    await v.waitForTimeout(500);
    if (box) await drawRect(0.55);
    let docJson = "";
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${base}/api/rois?patientKey=${encodeURIComponent("PH-TIMECONCAT")}`);
      if (r.ok) {
        const j = (await r.json()) as { json?: string; roiCount?: number };
        if ((j.roiCount ?? 0) >= 2) { docJson = j.json ?? ""; break; }
      }
      await v.waitForTimeout(500);
    }
    check(docJson.length > 0, "ROI 2 つが保存された（/api/rois が 2xx で roiCount>=2）");
    const rois = docJson ? (JSON.parse(docJson) as { rois?: Array<{ scope?: { seriesUid?: string; t?: number } }> }) : {};
    const byT = new Map((rois.rois ?? []).map((r) => [r.scope?.t, r.scope?.seriesUid]));
    check(byT.get(1) === uidOf(3) && byT.get(2) === uidOf(1) && byT.size === 2, "T1 で描いた ROI は #3、T2 で描いた ROI は #1 のシリーズに紐づく（時相の並びの対応）", [...byT]);
    await v.screenshot({ path: path.join(OUT_DIR, "tile-roi.png") });

    // ── 4. MPR・3D・Slicer は、表示中の時相の元シリーズを開く ──
    console.log("\n[4] MPR・3D・Slicer を時相を選んで開く");
    // 読み込まれた画像（SOP）を、要求の URL から拾う
    const requested: string[] = [];
    d.app.context().on("request", (r) => requested.push(r.url()));
    const sopsOf = async (no: number) => {
      const l = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series/${uidOf(no)}/layout`)).json()) as { cells: { c: number; sopInstanceUid: string }[] };
      return l.cells;
    };
    const allSops = new Map<string, { no: number; c: number }>();
    for (const no of [1, 2, 3]) for (const cell of await sopsOf(no)) allSops.set(cell.sopInstanceUid, { no, c: cell.c });
    const loadedSops = () => {
      const got = new Map<string, { no: number; c: number }>();
      for (const url of requested) {
        const u = decodeURIComponent(url);
        for (const [sop, info] of allSops) if (u.includes(sop)) got.set(sop, info);
      }
      return [...got.values()];
    };

    type Kind = "viewer3d" | "mpr" | "slicer";
    const pageOf = (kind: Kind) => d.app.windows().find((w) => w.url().includes(`#${kind}`) && !w.isClosed());
    const openMenu = async (kind: Kind) => {
      await v.getByTestId("viewer2d-menu-view").click();
      if (kind === "viewer3d") await v.getByTestId("menu-viewer3d").click();
      else await v.getByRole("button", { name: kind === "mpr" ? /^MPR/ : /^Slicer/ }).first().click();
    };
    const launch = async (kind: Kind, target: Locator): Promise<Page> => {
      await target.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] }); // このタイルだけを対象に選ぶ
      await v.waitForTimeout(300);
      requested.length = 0;
      let page = pageOf(kind);
      if (page) await openMenu(kind);
      else page = await d.waitForNewPage(() => openMenu(kind), (url) => url.includes(`#${kind}`));
      await target.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] }); // 選択を戻す
      return page;
    };
    /** 画面の中央から少しずらした小領域の輝度の中央値（十字線を避ける）。 */
    const lum = async (page: Page, kind: Kind, name: string): Promise<number> => {
      const el = kind === "mpr" ? page.getByTestId("mpr-viewport").first() : page.locator("canvas").first();
      const png = await el.screenshot();
      fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), png);
      return (await page.evaluate(`(async function(){
        var img=new Image(); img.src="data:image/png;base64,${png.toString("base64")}"; await img.decode();
        var c=document.createElement("canvas"); c.width=img.width; c.height=img.height;
        var x=c.getContext("2d"); x.drawImage(img,0,0);
        var d=x.getImageData(Math.round(img.width*0.54), Math.round(img.height*0.44), 12, 12).data, a=[];
        for(var q=0;q<d.length;q+=4) a.push(0.299*d[q]+0.587*d[q+1]+0.114*d[q+2]);
        a.sort(function(p,q){return p-q}); return a[a.length>>1];
      })()`)) as number;
    };
    // T の並びは #2, #3, #1。A: T=1(#3) C=0 → B: 開いたまま T=2(#1) C=1 → C: T=0(#2) C=0
    const steps = [
      { name: "A", t: 1, c: 0, no: 3, n: 2, value: val(2, 0, 0) },
      { name: "B", t: 2, c: 1, no: 1, n: 3, value: val(0, 1, 0) },
      { name: "C", t: 0, c: 0, no: 2, n: 1, value: val(1, 0, 0) },
    ];
    const lums: Record<string, number> = {};
    for (const st of steps) {
      for (const kind of ["viewer3d", "mpr", "slicer"] as Kind[]) {
        await setRange(tile, T_SLIDER, st.t);
        await setRange(tile, C_SLIDER, st.c);
        await v.waitForTimeout(500);
        const page = await launch(kind, tile);
        const title = page.getByText(new RegExp(`時相 ${st.n}/3: #${st.no}`));
        const titled = await title.first().waitFor({ state: "visible", timeout: 90_000 }).then(() => true).catch(() => false);
        await page.waitForTimeout(6000);
        check(titled, `${st.name} ${kind}: 見出しに「時相 ${st.n}/3: #${st.no}」`);
        const got = loadedSops();
        const wantCount = got.filter((x) => x.no === st.no && x.c === st.c).length;
        check(got.length > 0 && got.every((x) => x.no === st.no) && wantCount === 4, `${st.name} ${kind}: 読み込んだ画像は #${st.no} だけで、C=${st.c} の 4 枚を含む`, { n: got.length, nos: [...new Set(got.map((x) => `#${x.no}c${x.c}`))] });
        if (kind === "viewer3d") {
          const vals = (await page.evaluate(`(function(){ var p = window.__graphyDebug.getViewer3dVolume(); if (!p) return null; var d = p.data, nx = p.dims[0] * p.dims[1], out = []; for (var k = 0; k < p.dims[2]; k++) out.push(d[k * nx]); return out; })()`)) as number[] | null;
          const want = [0, 1, 2, 3].map((z) => st.value + z);
          check(!!vals && JSON.stringify([...vals].sort((x, y) => x - y)) === JSON.stringify(want), `${st.name} 3D のボリュームの値が元のシリーズの値と一致`, { vals, want });
          await page.screenshot({ path: path.join(OUT_DIR, `${st.name}-viewer3d.png`) });
        } else {
          const l = await lum(page, kind, `${st.name}-${kind}-view`);
          lums[`${st.name}-${kind}`] = Math.round(l);
          await page.screenshot({ path: path.join(OUT_DIR, `${st.name}-${kind}.png`) });
        }
      }
    }
    console.log("  輝度:", JSON.stringify(lums));
    const gray = (st: { value: number }) => (st.value / 5000) * 255;
    check(steps.every((st) => Math.abs(lums[`${st.name}-mpr`] - gray(st)) <= 8), "MPR の輝度が、各時相・C の値（窓 2500/5000）に対応する", steps.map((st) => [lums[`${st.name}-mpr`], Math.round(gray(st))]));
    // Slicer の軸位は FOV の枠の塗りが重なるので、観測値は濃さの一次式（混色）。B・C から式を決め、A が乗ることを見る
    const [sa, sb, sc] = steps;
    const slope = (lums["C-slicer"] - lums["B-slicer"]) / (gray(sc) - gray(sb));
    const predA = lums["B-slicer"] + slope * (gray(sa) - gray(sb));
    check(slope > 0.5 && slope <= 1.05 && Math.abs(predA - lums["A-slicer"]) <= 4, "Slicer の輝度が、各時相・C の値の一次式に乗る", { slope: Math.round(slope * 100) / 100, predA: Math.round(predA), A: lums["A-slicer"] });
    // ふつうのタイル（#1）からの MPR は以前のまま（表示中の C にかかわらず c=0）
    await pageOf("mpr")?.close();
    await v.waitForTimeout(500);
    const plain = v.locator('[data-testid="series-viewer-root"]').first();
    await setRange(plain, C_SLIDER, 1);
    await v.waitForTimeout(500);
    const mprPlain = await launch("mpr", plain);
    await mprPlain.getByTestId("mpr-viewport").first().waitFor({ state: "visible", timeout: 90_000 });
    await mprPlain.waitForTimeout(6000);
    const gp = loadedSops();
    check(gp.filter((x) => x.no === 1 && x.c === 0).length === 4 && (await mprPlain.getByText(/時相 \d\/3/).count()) === 0, "ふつうのタイルからの MPR は c=0 で、時相の表示は無い（以前の動き）", [...new Set(gp.map((x) => `#${x.no}c${x.c}`))]);
    for (const kind of ["mpr", "viewer3d", "slicer"] as Kind[]) await pageOf(kind)?.close();
    await v.bringToFront();

    // ── 5. MCP ──
    console.log("\n[5] MCP: go_to_phase と状態");
    const toolNames = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    check((await toolNames()).includes("go_to_phase"), "表示操作の許可がオンなら go_to_phase が一覧に出る");
    const state = async () => (await mcp!.call("get_viewer_state")).json as { tiles: Array<Record<string, unknown>> };
    const tIdx = (await state()).tiles.length - 1;
    const st = (await state()).tiles[tIdx];
    check(st.phaseCount === 3 && st.channelCount === 2, "get_viewer_state: phaseCount=3・channelCount=2", st);
    await v.locator('[data-testid="series-viewer-root"]').last().click({ position: { x: 10, y: 10 } });
    await setRange(tile, C_SLIDER, 0);
    await mcp.call("go_to_slice", { index: 2 });
    for (const idx of [0, 2, 1]) {
      const r = await mcp.call("go_to_phase", { index: idx });
      const s = (await state()).tiles[tIdx];
      const got = await shown(v, vp);
      check(!r.isError && s.phase === idx && got === val(timeOrder[idx], 0, 2), `go_to_phase(${idx}): 状態 phase=${idx}・画面の値が元のシリーズと一致`, { r: r.text, phase: s.phase, got, want: val(timeOrder[idx], 0, 2) });
    }
    const clamp = await mcp.call("go_to_phase", { index: 99 });
    check(!clamp.isError && (await state()).tiles[tIdx].phase === 2, "範囲外（99）は最後の時相に寄る");
    const neg = await mcp.call("go_to_phase", { index: -1 });
    check(neg.isError && /bad-arg/.test(neg.text), "負の値は bad-arg", neg.text);
    const stateText = JSON.stringify(await state());
    const secrets = ["PH-TIMECONCAT", "PHANTOM", "TIMECONCAT", "TC b phase", "BAD ", ...before.map((s) => s.seriesInstanceUid), studies[0].studyInstanceUid];
    check(secrets.every((s) => !stateText.includes(s)), "get_viewer_state に患者名・ID・シリーズ名・UID が 0 件");
    check(!/phaseLabel/.test(stateText), "時相の名前（phaseLabel）は患者情報を含める設定でなければ出ない");
    // 時相が 1 つのシリーズ（最初のタイル）へ送っても何も壊さない
    await v.locator('[data-testid="series-viewer-root"]').first().click({ position: { x: 10, y: 10 } });
    const one = await mcp.call("go_to_phase", { index: 2 });
    const s1 = (await state()).tiles[0];
    check(!one.isError && s1.phase === 0 && s1.phaseCount === 1, "時相が 1 つのシリーズでは何も起きない（phase=0 のまま）", { r: one.text, s1 });
    prefs(false);
    const off = await mcp.call("go_to_phase", { index: 1 });
    check(off.isError && /control-disabled/.test(off.text), "許可がオフなら control-disabled", off.text);
    check(!(await toolNames()).includes("go_to_phase"), "オフでは go_to_phase が一覧に出ない");

    // ── 6. 並びを ↑↓ で変える ──
    console.log("\n[6] 並びの入れ替え");
    dlg = await openDialog(v, [1, 2, 3]);
    await dlg.getByTestId("open-concat-up-2").click();
    check(/手で/.test((await dlg.getByTestId("open-concat-order-source").textContent()) ?? ""), "出所の表示が「手で入れ替えた順」に変わる");
    const rows2 = (await dlg.getByTestId("open-concat-phase").allTextContents()).map((s) => /#(\d+)/.exec(s)?.[1]);
    check(JSON.stringify(rows2) === JSON.stringify(["2", "1", "3"]), "並びが #2 → #1 → #3 になる", rows2);
    await dlg.getByTestId("open-concat-confirm").click();
    await v.waitForTimeout(3000);
    check((await tileCount(v)) === tiles0 + 2, "別の並びは別のタイルとして開く");
    const tile2 = v.locator('[data-testid="series-viewer-root"]').last();
    const vp2 = (await tileCount(v)) - 1;
    await setRange(tile2, T_SLIDER, 1);
    await setRange(tile2, C_SLIDER, 0);
    const got2 = await shown(v, vp2);
    check(got2 === val(0, 0, 0), "T1 は #1（phase 0）の画像", { got2 });

    // ── 7. C なし（#11 #12 #13）既定のまま ──
    console.log("\n[7] C なしの 3 時相（既定のまま）");
    dlg = await openDialog(v, [11, 12, 13]);
    await v.screenshot({ path: path.join(OUT_DIR, "dialog-noc.png") });
    check(await dlg.getByTestId("open-concat-axis-t").isChecked() && (await dlg.getByTestId("open-concat-ok-time").count()) === 1, "既定で時間・連結できる");
    check(JSON.stringify((await dlg.getByTestId("open-concat-phase").allTextContents()).map((s) => /#(\d+)/.exec(s)?.[1])) === JSON.stringify(["11", "12", "13"]), "並びは取得時刻の順（#11 → #12 → #13）");
    await dlg.getByTestId("open-concat-confirm").click();
    await v.waitForTimeout(3000);
    const tile3 = v.locator('[data-testid="series-viewer-root"]').last();
    const vp3 = (await tileCount(v)) - 1;
    check((await tile3.locator(C_SLIDER).count()) === 0, "C スライダーは出ない");
    let badN = 0;
    for (let t = 0; t < 3; t++) {
      await setRange(tile3, T_SLIDER, t);
      const got = await shown(v, vp3);
      if (got !== val(t, 0, 0)) badN++;
    }
    check(badN === 0, "T=0,1,2 の画素値が #11,#12,#13 の値と一致");

    // ── 8. 負例: 条件を 1 つだけ壊したシリーズ ──
    console.log("\n[8] 負例（開けない）");
    const NEG: Array<[number, string, string]> = [
      [21, "frameOfReference", "FoR 違い"],
      [22, "zMismatch", "位置が 0.5 mm ずれ"],
      [23, "zMismatch", "枚数違い"],
      [24, "gridMismatch", "格子違い"],
      [25, "cCount", "チャンネル数違い"],
      [26, "cValue", "b 値違い"],
      [27, "cKind", "チャンネルの種類違い"],
    ];
    const tilesBefore = await tileCount(v);
    for (const [no, want, label] of NEG) {
      dlg = await openDialog(v, [1, no]);
      await dlg.getByTestId("open-concat-axis-t").click();
      await v.waitForTimeout(400);
      const vs = await violations(dlg);
      const disabled = await dlg.getByTestId("open-concat-confirm").isDisabled();
      check(vs.includes(want) && disabled, `${label}（#${no}）: ${want} を出して開けない`, { vs, disabled });
      if (no === 24) await v.screenshot({ path: path.join(OUT_DIR, "dialog-bad-grid.png") });
      await dlg.getByRole("button", { name: /^(キャンセル|Cancel)$/ }).click();
      await v.waitForTimeout(300);
    }
    check((await tileCount(v)) === tilesBefore, "負例ではタイルが増えない");

    // ── 9. 元のデータは変わらない ──
    console.log("\n[9] 元のデータ");
    const after = await seriesList();
    check(JSON.stringify(after.map((s) => [s.seriesInstanceUid, s.numberOfInstances]).sort()) === JSON.stringify(before.map((s) => [s.seriesInstanceUid, s.numberOfInstances]).sort()), "取り込んだシリーズ・枚数が開く前と同じ");
    check(hashDir(PHANTOM) === hashBefore, "元のファイルのハッシュが同じ");
    const probeDir = path.join(OUT_DIR, "hash-negative");
    fs.rmSync(probeDir, { recursive: true, force: true });
    fs.mkdirSync(probeDir, { recursive: true });
    const sample = path.join(PHANTOM, "withc", "TC_b_phase1", "z00c0.dcm");
    fs.copyFileSync(sample, path.join(probeDir, "a.dcm"));
    const h0 = hashDir(probeDir);
    const buf = fs.readFileSync(path.join(probeDir, "a.dcm"));
    buf[buf.length - 1] ^= 1;
    fs.writeFileSync(path.join(probeDir, "a.dcm"), buf);
    check(hashDir(probeDir) !== h0, "負例: 1 バイト変えるとハッシュが変わる（検査が空振りでない）");
  } finally {
    mcp?.close?.();
    await d.stop();
  }
  console.log(`\n結果: 合格 ${passed} / 失敗 ${failures.length}`);
  if (failures.length) {
    console.log("失敗:", failures);
    process.exit(1);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
