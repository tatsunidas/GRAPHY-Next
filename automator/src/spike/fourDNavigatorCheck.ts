/*
 * 4D ナビゲータ（時相 × スライスの一覧）の実機検証（Electron・実際の backend・合成データ）。
 *
 * 実行:  cd automator && python3 scripts/make-4d-nav-phantom.py <A フォルダ> && python3 scripts/make-time-concat-phantom.py <B フォルダ> &&
 *        GRAPHY_AUTOMATOR_HTTP_PORT=18781 GRAPHY_AUTOMATOR_SCP_PORT=11781 GRAPHY_AUTOMATOR_VITE_PORT=5781 \
 *          npx tsx src/spike/fourDNavigatorCheck.ts <A フォルダ> <B フォルダ>
 *
 * A（1 シリーズに 3 時相 × 4 スライス。画素 1000*(t+1)+z）と、(t=1,z=2) の 1 枚が無い同じ形のシリーズ。
 * B（b 値 2 チャンネル × 3 シリーズを時間連結。画素 1000*(phase+1)+100*c+z。時相の並びは #2,#3,#1）。
 * 窓を狭く（W=8）して 1 つの時相の値の近くに置くと、そのセルだけが諧調を持ち、他は 0／255 に飽和する。
 * セルの中央の画素を読んで、窓から予測した値と比べる（行と列の取り違えが落ちる）。
 *   1. 全セル（3 行×4 列）が出て、欠けは無い。各セルの値が予測と一致。
 *   2. セルを押すと、通常の表示のその (z, t) の画素値になる。
 *   3. 欠けのあるシリーズ: レイアウトが欠けを表すかを記録し、表すなら該当セルだけが欠け。
 *   4. 時間連結 + C: C を切り替えると値が変わる。行見出しがシリーズ名。
 *   5. ビューポートを増やさない（canvas ホストの数）。
 *   6. MCP: get_phase_matrix の形と欠けが画面と一致、show_phase_matrix の開閉（オフは拒否）、時相が 1 つのタイルでは navigator-unavailable、患者情報 0 件。
 */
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "fourd-navigator-check");
const [DIR_A, DIR_B, DIR_C] = [process.argv[2], process.argv[3], process.argv[4]]; // C は速度の測定用（任意。make-4d-nav-phantom.py --nt 20 --nz 30）
if (!DIR_A || !DIR_B) throw new Error("使い方はファイル先頭を参照");
// 負例: 行と列を入れ替えて予測する（NEG=swap）／欠けの判定を無視する（NEG=nomissing）
const NEG = process.env.NEG ?? "";

const failures: string[] = [];
const pending: string[] = [];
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

const gray = (v: number, center: number, width: number) => Math.min(255, Math.max(0, Math.round(255 * ((v - center) / width + 0.5))));

async function cellGray(v: Page, t: number, z: number): Promise<number | null> {
  return (await v.evaluate(`(function(){
    var b = document.querySelector('[data-testid="fourd-cell"][data-t="${t}"][data-z="${z}"]');
    var c = b && b.querySelector('canvas');
    if (!c) return null;
    var d = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data;
    return d[0];
  })()`)) as number | null;
}

async function setNum(loc: Locator, n: number): Promise<void> {
  await loc.evaluate((el, val) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, String(val));
    i.dispatchEvent(new Event("input", { bubbles: true }));
  }, n);
}

async function allDrawn(v: Page, n: number): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    const k = await v.locator('[data-testid="fourd-cell"][data-state="drawn"]').count();
    if (k === n) return true;
    await v.waitForTimeout(500);
  }
  return false;
}

const T_SLIDER = '[data-testid^="dim-slider-other"]';
const hosts = (v: Page) => v.locator('[data-testid="viewer2d-canvas-host"]').count();

async function shown(v: Page, vpIndex: number): Promise<number | null> {
  await v.waitForTimeout(500);
  const r = (await v.evaluate(`(function(){ var p = window.__graphyDebug.getDisplayedImageProbe(-1, ${vpIndex}); return p ? p.mean : null; })()`)) as number | null;
  return r === null ? null : Math.round(r);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

  // Electron の起動の接続がまれに時間切れになるので、片付けてから 1 回だけやり直す
  const make = () => new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${userData}`] });
  let d = make();
  try {
    await d.start();
  } catch (e) {
    console.log(`  （起動に失敗したのでやり直す: ${String(e).split("\n")[0]}）`);
    await d.stop();
    d = make();
    await d.start();
  }
  const base = `http://127.0.0.1:${d.ports.http}`;
  let mcp: McpStdio | null = null;
  try {
    // ───────── A: 4D のシリーズ ─────────
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DIR_A]);
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const series = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesNumber: number }[];
    const layoutOf = async (no: number) => {
      const uid = series.find((s) => s.seriesNumber === no)!.seriesInstanceUid;
      return (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series/${uid}/layout`)).json()) as { nZ: number; nT: number; nC: number; cells?: unknown[] };
    };
    const lFull = await layoutOf(1);
    const lHole = await layoutOf(2);
    console.log(`  （レイアウト API: full nZ=${lFull.nZ} nT=${lFull.nT} nC=${lFull.nC} cells=${lFull.cells?.length} / hole nZ=${lHole.nZ} nT=${lHole.nT} nC=${lHole.nC} cells=${lHole.cells?.length}）`);
    check(lFull.nT === 3 && lFull.nZ === 4 && lFull.cells?.length === 12, "A: full のレイアウトは 3 時相 × 4 スライス（12 セル）", lFull);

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
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.webContents.getURL().includes("2dviewer")) continue;
        w.webContents.closeDevTools();
        w.unmaximize();
        w.setBounds({ x: 0, y: 0, width: 1500, height: 950 });
      }
    });
    await v.waitForTimeout(1500);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "fourd-navigator-check");
    console.log(`  （endpoint: ${fs.existsSync(endpoint) ? fs.readFileSync(endpoint, "utf8").replace(/"token":"[^"]*"/, '"token":"…"') : "無し"}）`);
    await mcp.init().catch((e) => {
      console.log(`  （MCP init 失敗: ${String(e)} / stderr: ${mcp!.stderr.slice(0, 400)}）`);
      throw e;
    });

    console.log("\n[1] 4D シリーズ（full）の行列");
    const toggle = v.getByTestId("fourd-toggle");
    // コントロールを畳んでいると見えない
    if (!(await toggle.isVisible().catch(() => false))) await v.getByTestId("series-controls-toggle").first().click();
    check(await toggle.isEnabled(), "4D ボタンが押せる（時相が 3 つ）");
    const hostsBefore = await hosts(v);
    await toggle.click();
    await v.getByTestId("fourd-navigator").waitFor({ state: "visible", timeout: 10_000 });
    check((await v.locator('[data-testid="fourd-cell"]').count()) === 12, "3 行 × 4 列 = 12 セル");
    check((await v.locator('[data-testid="fourd-cell"][data-missing="1"]').count()) === 0, "欠けは無い");
    check(await allDrawn(v, 12), "12 セルがすべて描かれた");
    const hostsOpen = await hosts(v);
    check(hostsOpen <= hostsBefore, "ビューポートを増やさない（canvas ホストの数）", { before: hostsBefore, open: hostsOpen });

    const val = (t: number, z: number) => 1000 * (t + 1) + z;
    let n = 0;
    const mism: unknown[] = [];
    for (let p = 0; p < 3; p++) {
      const center = 1000 * (p + 1) + 1.5;
      await setNum(v.getByTestId("fourd-ww"), 8);
      await setNum(v.getByTestId("fourd-wl"), center);
      await v.waitForTimeout(700);
      for (let t = 0; t < 3; t++) {
        for (let z = 0; z < 4; z++) {
          const got = await cellGray(v, t, z);
          // 負例 swap: 行と列を取り違えた予測
          const want = NEG === "swap" ? gray(val(z % 3, t), center, 8) : gray(val(t, z), center, 8);
          n++;
          if (got === null || Math.abs(got - want) > 2) mism.push({ p, t, z, got, want });
        }
      }
    }
    check(mism.length === 0 && n === 36, "窓を 3 通りに動かし、36 点すべてのセルの値が (t, z) からの予測と一致（行・列の取り違えなし）", { n, mism: mism.slice(0, 6) });
    await v.screenshot({ path: path.join(OUT_DIR, "navigator-full.png") });

    console.log("\n[2] セルを押すと通常の表示のその (z, t) になる");
    await v.locator('[data-testid="fourd-cell"][data-t="1"][data-z="2"]').click();
    await v.waitForTimeout(1000);
    check((await v.getByTestId("fourd-navigator").count()) === 0, "通常の表示に戻る");
    const vp0 = 0;
    check((await shown(v, vp0)) === val(1, 2), "表示の画素値がそのセル (t=1, z=2) の値", await shown(v, vp0));
    check(Number(await v.locator(T_SLIDER).first().inputValue().catch(() => "-1")) === 1, "T スライダーが 2 番目の時相");
    await toggle.click();
    await v.getByTestId("fourd-navigator").waitFor({ state: "visible" });
    await v.getByTestId("fourd-row-label").nth(2).click();
    await v.waitForTimeout(800);
    check((await shown(v, vp0)) === val(2, 2), "行見出し（T3）を押すと、その時相（z は維持）", await shown(v, vp0));

    console.log("\n[3] 欠けのあるシリーズ");
    await v.getByTestId("series-toggle").nth(1).click();
    await v.waitForTimeout(3000);
    const tiles = v.locator('[data-testid="series-viewer-root"]');
    const holeTile = tiles.last();
    let holeOpen = false;
    const holeToggle = holeTile.getByTestId("fourd-toggle");
    if (!(await holeToggle.isVisible().catch(() => false))) await holeTile.getByTestId("series-controls-toggle").first().click();
    const representsHole = lHole.nT === 3 && lHole.nZ === 4 && (lHole.cells?.length ?? 0) === 11;
    if (!representsHole) {
      pending.push("欠け（レイアウト API が欠けのあるシリーズを 3×4 の穴として表さない）");
      console.log(`  [未達] レイアウト API が欠けを表さない（nT=${lHole.nT} nZ=${lHole.nZ} nC=${lHole.nC} cells=${lHole.cells?.length}）。欠けの検査は未達として数える`);
    } else {
      await holeToggle.click();
      await v.getByTestId("fourd-navigator").waitFor({ state: "visible" });
      const miss = await v.locator('[data-testid="fourd-cell"][data-missing="1"]').evaluateAll((es) => es.map((e) => `${e.getAttribute("data-t")},${e.getAttribute("data-z")}`));
      check(JSON.stringify(miss) === JSON.stringify(NEG === "nomissing" ? ["0,0"] : ["1,2"]) && (await v.locator('[data-testid="fourd-cell"]').count()) === 12, "(t=1, z=2) のセルだけが欠け（12 セル中 1 つ）", miss);
      await v.waitForTimeout(1500);
      console.log("  （DBG 行 T2:", JSON.stringify(await v.evaluate(`[...document.querySelectorAll('[data-testid="fourd-cell"][data-t="1"]')].map((e) => ({ z: e.dataset.z, m: e.dataset.missing, st: e.dataset.state, x: Math.round(e.getBoundingClientRect().x), w: Math.round(e.getBoundingClientRect().width), bg: getComputedStyle(e).backgroundImage.slice(0, 30), txt: e.textContent }))`)), "）");
      await v.screenshot({ path: path.join(OUT_DIR, "navigator-hole.png") });
      holeOpen = true;
    }

    console.log("\n[4] MCP（欠けのあるシリーズのタイル 1 つだけにして読む）");
    await v.getByTestId("series-toggle").nth(0).click(); // 全セルのあるシリーズのタイルを閉じる
    await v.waitForTimeout(1500);
    check((await tiles.count()) === 1, "タイルが 1 つになった", await tiles.count());
    if (holeOpen) {
      const r = await mcp.call("get_phase_matrix", {});
      const j = JSON.parse(r.text) as { missing: { t: number; z: number }[]; nT: number; nZ: number; open: boolean };
      check(!r.isError && j.open === true && j.nT === 3 && j.nZ === 4 && JSON.stringify(j.missing) === JSON.stringify([{ t: 1, z: 2 }]), "MCP get_phase_matrix の欠けが画面と一致（開いている）", r.text);
      await tiles.first().getByTestId("fourd-toggle").click();
    }
    const names = (((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    check(names.includes("get_phase_matrix") && !names.includes("show_phase_matrix"), "表示操作がオフでは show_phase_matrix は一覧に無く、get_phase_matrix はある", names.filter((x) => /phase/.test(x)));
    const refused = await mcp.call("show_phase_matrix", { state: "open" });
    check(refused.isError === true && /control-disabled|unknown/.test(refused.text), "オフでの show_phase_matrix は拒否", refused.text);
    prefs(true);
    await new Promise((r) => setTimeout(r, 1500));
    const names2 = (((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    check(names2.includes("show_phase_matrix"), "オンで show_phase_matrix が一覧に出る");
    const g0 = JSON.parse((await mcp.call("get_phase_matrix", {})).text) as Record<string, unknown>;
    check(g0.available === true && g0.open === false && g0.nT === 3 && g0.nZ === 4 && Array.isArray(g0.missing) && (g0.missing as unknown[]).length === (holeOpen ? 1 : 0), "get_phase_matrix: 開いていない・3×4・欠けの数", g0);
    check(!("phaseLabels" in g0) && !/PHANTOM|FOURD|4D full/.test(JSON.stringify(g0)), "患者情報・シリーズ名は出ない");
    const o = await mcp.call("show_phase_matrix", { state: "open" });
    await v.getByTestId("fourd-navigator").waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
    check(!o.isError && (await v.getByTestId("fourd-navigator").count()) === 1, "show_phase_matrix open で画面に出る", o.text);
    check(JSON.parse((await mcp.call("get_phase_matrix", {})).text).open === true, "get_phase_matrix も open=true");
    const c = await mcp.call("show_phase_matrix", { state: "closed" });
    await v.waitForTimeout(500);
    check(!c.isError && (await v.getByTestId("fourd-navigator").count()) === 0, "closed で閉じる", c.text);
    const bad = await mcp.call("show_phase_matrix", { state: "toggle" });
    check(bad.isError === true && /bad-arg/.test(bad.text), "不正な state は bad-arg", bad.text);
    await mcp.call("show_phase_matrix", { state: "open" });
    const u = await mcp.call("undo_viewer_action", {});
    await v.waitForTimeout(500);
    check(!u.isError && (await v.getByTestId("fourd-navigator").count()) === 0, "undo で開く前（閉じた状態）に戻る", u.text);
    prefs(false);

    // ───────── B: 時間連結 + C ─────────
    console.log("\n[5] 時間連結（C あり）");
    await v.close();
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [DIR_B]);
    await main.reload();
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.waitForTimeout(2000);
    if (await later.isVisible().catch(() => false)) await later.click();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const w = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u2) => u2.includes("2dviewer"));
    w.on("dialog", (dl) => void dl.accept());
    await w.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await d.app.evaluate(({ BrowserWindow }) => {
      for (const x of BrowserWindow.getAllWindows()) {
        if (!x.webContents.getURL().includes("2dviewer")) continue;
        x.webContents.closeDevTools();
        x.unmaximize();
        x.setBounds({ x: 0, y: 0, width: 1500, height: 950 });
      }
    });
    await w.waitForTimeout(2500);
    prefs(true);
    await new Promise((r) => setTimeout(r, 1200));
    const un = await mcp.call("show_phase_matrix", { state: "open" });
    check(un.isError === true && /navigator-unavailable/.test(un.text), "時相が 1 つのタイルだけのとき show_phase_matrix は navigator-unavailable", un.text);
    const gu = JSON.parse((await mcp.call("get_phase_matrix", {})).text) as Record<string, unknown>;
    check(gu.available === false && gu.reason === "single-phase", "get_phase_matrix は available=false・理由 single-phase", gu);
    const panel = w.getByTestId("left-panel");
    const picks = panel.getByTestId("series-concat-pick");
    const total = await picks.count();
    const byNo = new Map<number, number>();
    for (let i = 0; i < total; i++) {
      const tx = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
      const m = /^#(\d+)/.exec(tx);
      if (m) byNo.set(Number(m[1]), i);
    }
    for (const no of [1, 2, 3]) {
      await picks.nth(byNo.get(no)!).check();
      await w.waitForTimeout(150);
    }
    await panel.getByTestId("series-concat-open").click();
    const dlg = w.getByTestId("open-concat-dialog");
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    await w.waitForTimeout(1500);
    await dlg.getByTestId("open-concat-confirm").click();
    await w.getByTestId("series-concat-banner").waitFor({ state: "visible", timeout: 60_000 });
    await w.waitForTimeout(2500);
    const ctile = w.locator('[data-testid="series-viewer-root"]').last();
    const ct = ctile.getByTestId("fourd-toggle");
    if (!(await ct.isVisible().catch(() => false))) await ctile.getByTestId("series-controls-toggle").first().click();
    await ct.click();
    await w.getByTestId("fourd-navigator").waitFor({ state: "visible", timeout: 10_000 });
    check((await w.locator('[data-testid="fourd-cell"]').count()) === 12, "3 時相 × 4 スライスの 12 セル");
    check(await allDrawn(w, 12), "12 セルが描かれた");
    const labels = await w.getByTestId("fourd-row-label").allTextContents();
    check(labels.length === 3 && ["2", "3", "1"].every((no, i) => labels[i].includes(`#${no}`)), "行見出しはシリーズ名（取得時刻の順 #2 → #3 → #1）", labels);
    const order = [1, 2, 0];
    const bval = (t: number, c: number, z: number) => 1000 * (order[t] + 1) + 100 * c + z;
    for (const c of [0, 1]) {
      if (c === 1) await w.getByTestId("fourd-c-select").selectOption({ value: "1" });
      await w.waitForTimeout(800);
      await allDrawn(w, 12);
      let nn = 0;
      const mm: unknown[] = [];
      for (let t = 0; t < 3; t++) {
        const center = 1000 * (order[t] + 1) + 100 * c + 1.5;
        await setNum(w.getByTestId("fourd-ww"), 8);
        await setNum(w.getByTestId("fourd-wl"), center);
        await w.waitForTimeout(600);
        for (let z = 0; z < 4; z++) {
          const got = await cellGray(w, t, z);
          const want = gray(bval(t, c, z), center, 8);
          nn++;
          if (got === null || Math.abs(got - want) > 2) mm.push({ c, t, z, got, want });
        }
      }
      check(mm.length === 0, `C=${c}: 時相ごとの窓で 12 点のセルの値が (phase, c, z) の予測と一致`, mm.slice(0, 6));
    }
    await w.screenshot({ path: path.join(OUT_DIR, "navigator-concat.png") });
    const g = JSON.parse((await mcp.call("get_phase_matrix", {})).text) as Record<string, unknown>;
    check(g.c === 1 && g.nC === 2 && g.nT === 3, "MCP: C の選択（c=1）と nC=2 が画面と一致", g);
    await w.getByTestId("fourd-cell").nth(5).click(); // t=1, z=1
    await w.waitForTimeout(800);
    check((await shown(w, (await w.locator('[data-testid="series-viewer-root"]').count()) - 1)) === bval(1, 1, 1), "セルを押すと C を保ったままそのセルが表示される", await shown(w, (await w.locator('[data-testid="series-viewer-root"]').count()) - 1));


    // ───────── C: 大きいシリーズでの速さ（任意）─────────
    if (DIR_C) {
      console.log("\n[6] 大きいシリーズ（速さの測定。合否ではなく数値を記録する）");
      await w.close();
      await resetDb(d.ports.http);
      await importPaths(d.ports.http, [DIR_C]);
      await main.reload();
      await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
      await main.waitForTimeout(2000);
      if (await later.isVisible().catch(() => false)) await later.click();
      await openFirstSeriesInViewer(main, createStepRecorder());
      const x = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u3) => u3.includes("2dviewer"));
      x.on("dialog", (dl) => void dl.accept());
      await x.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await d.app.evaluate(({ BrowserWindow }) => {
        for (const y of BrowserWindow.getAllWindows()) {
          if (!y.webContents.getURL().includes("2dviewer")) continue;
          y.webContents.closeDevTools();
          y.unmaximize();
          y.setBounds({ x: 0, y: 0, width: 1500, height: 950 });
        }
      });
      await x.waitForTimeout(3000);
      const tg = x.getByTestId("fourd-toggle");
      if (!(await tg.isVisible().catch(() => false))) await x.getByTestId("series-controls-toggle").first().click();
      const hostsB = await hosts(x);
      const t0 = Date.now();
      await tg.click();
      await x.getByTestId("fourd-navigator").waitFor({ state: "visible", timeout: 20_000 });
      const total = await x.locator('[data-testid="fourd-cell"]').count();
      let drawn = 0;
      for (let i = 0; i < 200; i++) {
        drawn = await x.locator('[data-testid="fourd-cell"][data-state="drawn"]').count();
        const waiting = await x.locator('[data-testid="fourd-cell"][data-state="wait"]').count();
        if (drawn > 0 && waiting === total - drawn - (await x.locator('[data-testid="fourd-cell"][data-missing="1"]').count())) break;
        await x.waitForTimeout(100);
      }
      console.log(`  開いてから見えているセルが描き終わるまで ${Date.now() - t0} ms（全 ${total} セル中、描けたのは ${drawn} セル。画面外は読まない）`);
      check(drawn > 0 && drawn < total, "画面に見えるセルだけが読まれている（全部は読まない）", { drawn, total });
      check((await hosts(x)) <= hostsB, "ビューポートは増えない", { before: hostsB, after: await hosts(x) });
      const t1 = Date.now();
      await x.getByTestId("fourd-scroll").evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight));
      let drawn2 = drawn;
      for (let i = 0; i < 300; i++) {
        await x.waitForTimeout(100);
        drawn2 = await x.locator('[data-testid="fourd-cell"][data-state="drawn"]').count();
        if (await x.locator('[data-testid="fourd-cell"][data-t="' + (Number(total / 30) - 1) + '"][data-z="29"]').getAttribute("data-state") === "drawn") break;
      }
      console.log(`  末尾までスクロールして右下のセルが描けるまで ${Date.now() - t1} ms（描けたセルは累計 ${drawn2}）`);
      await x.screenshot({ path: path.join(OUT_DIR, "navigator-large.png") });
    }
  } finally {
    mcp?.close?.();
    await d.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL / ${pending.length} 未達`);
  for (const p of pending) console.log(`  未達: ${p}`);
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
