/*
 * 3D ビューアの「時相の切替と再生」の実アプリ検査（Electron・実際の backend・合成データ）。
 *
 * 実行:  cd automator && python3 -I scripts/make-4d-vr-phantom.py <A フォルダ> && python3 -I scripts/make-time-concat-phantom.py <B フォルダ> &&
 *        GRAPHY_AUTOMATOR_HTTP_PORT=18781 GRAPHY_AUTOMATOR_SCP_PORT=11781 GRAPHY_AUTOMATOR_VITE_PORT=5781 \
 *          timeout 1500 xvfb-run -a npx tsx src/spike/viewer3dPhaseCheck.ts <A フォルダ> <B フォルダ>
 * 前提: frontend で `npm run build:mcp` 済み。
 *
 * A: 4 時相 × 24 スライス。時相 t の画素は、球（半径が時相ごとに違う）の内側だけ 200+100t、外は 0。
 *    3D のボクセルの「値の種類と個数」を、ファントムの式（expected.json）と突き合わせる。
 * B: 時間連結（#11 #12 #13。画素 1000*(phase+1)+z）。
 *   1. 2D から時相 1 で開く。ボリュームが時相 1 の値・個数と一致。時相の操作が出ている。
 *   2. ▶ で順に切り替える: 各時相の値・個数が一致し、ページは読み直されていない（timeOrigin・印）。
 *      視点（カメラ）・窓・モードが切替の前後で保たれる。
 *   3. 投げ縄（MCP cut_3d_volume）の切り取りが新しい時相にも掛かる（左半分が消え、個数が半分）。
 *   4. 画素から作った物（中心線）があると、同意の欄が出て変わらない。［やめる］で変わらず、［破棄して変える］で捨てて変わる。
 *   5. 再生: 全時相を巡って止まる。止めたあとの表示がその時相の値と一致。物があると再生は使えない。
 *   6. 2D から別の時相で開き直すと読み直し、同じ時相なら読み直さない（コンテキストの同一性）。
 *   7. 格子が違う時相（grid）: 切り替えず、理由が出て、表示は前の時相のまま。
 *   8. 時間連結: 見出しがシリーズ名で、ボクセルが切り替わる。
 *   9. MCP: 許可オフは拒否・不正値は拒否・範囲外は端・画面とボクセルが変わる・previousIndex・get_3d_state の phase が画面と一致・
 *      物があると phase-blocked・患者情報 0 件（includePhi オフで phaseLabel なし、オンであり）。
 * 実アプリでは作れない（未達として数える）: 全時相を保持できない大きさ（保持しない設定。体積の下限が大きすぎる。単体試験で確認）。
 */
import { execFileSync } from "node:child_process";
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
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "viewer3d-phase");
const [DIR_A, DIR_B] = [process.argv[2], process.argv[3]];
if (!DIR_A || !DIR_B) throw new Error("使い方はファイル先頭を参照");
const { check, summary } = createChecker();
const pending: string[] = [];

type Expected = { nx: number; ny: number; nz: number; phases: { t: number; value: number; count: number }[] };
const EXP = JSON.parse(fs.readFileSync(path.join(DIR_A, "expected.json"), "utf8")) as Expected;

const dbg = <T>(p: Page, code: string): Promise<T> => p.evaluate(`window.__graphyDebug.${code}`) as Promise<T>;
/** 3D のボリュームの「0 でない値 → 個数」。表示用（data）とキャッシュ（cache）の両方。 */
async function hist(v3d: Page, which: "data" | "cache" = "data"): Promise<Record<string, number>> {
  return v3d.evaluate(`(function(){ var v = window.__graphyDebug.getViewer3dVolume(); if(!v) return null; var d = v.${which}, h = {}; for (var i = 0; i < d.length; i++) { var x = d[i]; if (x !== 0) h[x] = (h[x] || 0) + 1; } return h; })()`) as Promise<Record<string, number>>;
}
const pos = async (v3d: Page) => {
  const el = v3d.getByTestId("viewer3d-phase-pos");
  return { index: Number(await el.getAttribute("data-index")), count: Number(await el.getAttribute("data-count")), text: (await el.textContent()) ?? "" };
};
async function waitPos(v3d: Page, index: number, ms = 60_000): Promise<number> {
  const t0 = Date.now();
  await v3d.waitForFunction((i) => document.querySelector('[data-testid="viewer3d-phase-pos"]')?.getAttribute("data-index") === String(i), index, { timeout: ms, polling: 20 });
  return Date.now() - t0;
}
const sameHist = (h: Record<string, number> | null, value: number, count: number) => !!h && Object.keys(h).length === 1 && h[String(value)] === count;
const phaseStats = (v3d: Page, t: number) => hist(v3d).then((h) => ({ ok: sameHist(h, EXP.phases[t].value, EXP.phases[t].count), h }));

async function openFromViewer2d(d: DesktopDriver, v: Page): Promise<Page> {
  const open = async () => {
    await v.getByTestId("viewer2d-menu-view").click();
    await v.getByTestId("menu-viewer3d").click();
  };
  const existing = d.app.windows().find((w) => w.url().includes("#viewer3d") && !w.isClosed());
  let v3d: Page;
  if (existing) {
    await open();
    v3d = existing;
  } else {
    v3d = await d.waitForNewPage(open, (u) => u.includes("viewer3d"));
  }
  v3d.on("pageerror", (e) => console.log(`  [3d pageerror] ${e.message.slice(0, 200)}`));
  return v3d;
}

async function openViewer2d(d: DesktopDriver): Promise<Page> {
  const main = d.page;
  await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 120_000 });
  await main.waitForTimeout(1500);
  const later = main.getByRole("button", { name: /^(後で|Later)$/ });
  if (await later.isVisible().catch(() => false)) await later.click();
  await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
  await openFirstSeriesInViewer(main, createStepRecorder());
  const v = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
  v.on("dialog", (dl) => void dl.accept());
  await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
  await v.waitForTimeout(2500);
  return v;
}

async function setRange(loc: Locator, n: number): Promise<void> {
  await loc.evaluate((el, val) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, String(val));
    i.dispatchEvent(new Event("input", { bubbles: true }));
    i.dispatchEvent(new Event("change", { bubbles: true }));
  }, n);
}

async function closeWindows(d: DesktopDriver): Promise<void> {
  for (const w of d.app.windows()) if (/#viewer3d|2dviewer/.test(w.url()) && !w.isClosed()) await w.close().catch(() => undefined);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (control: boolean, phi = false) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi: phi, allowAnalysis: false, allowViewerControl: control }));
  prefs(false);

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
  let mcp: McpStdio | null = null;
  try {
    const prepare = async (dirs: string[]) => {
      await resetDb(d.ports.http);
      await d.page.evaluate("localStorage.setItem('graphy.update.skipVersion', '0.6.2'); localStorage.setItem('graphy.locale','ja')");
      await d.page.reload({ waitUntil: "domcontentloaded" });
      return importPaths(d.ports.http, dirs);
    };

    // ───────── A: 4D のシリーズ ─────────
    const imp = await prepare([path.join(DIR_A, "full")]);
    check(imp.imported === EXP.nz * 4 && imp.failed === 0, `（前提）4D ファントム ${EXP.nz * 4} 枚を取り込めた`, imp);
    const v = await openViewer2d(d);
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "phase-check");
    await mcp.init();
    const call = (tool: string, args: Record<string, unknown> = {}) => mcp!.call(tool, args);

    console.log("\n[1] 2D から時相 1（T=0）で開く");
    const v3d = await openFromViewer2d(d, v);
    await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 300_000 });
    await v3d.waitForTimeout(2500);
    await v3d.evaluate("window.__keep = 1; window.__origin = performance.timeOrigin");
    let p = await pos(v3d);
    check(p.index === 0 && p.count === 4 && p.text === "1 / 4", "時相の操作が出ていて、位置は 1 / 4", p);
    const s0 = await phaseStats(v3d, 0);
    check(s0.ok, "ボリュームが時相 1 の値と個数に一致（値は 1 種類）", { got: s0.h, want: EXP.phases[0] });
    check(sameHist(await hist(v3d, "cache"), EXP.phases[0].value, EXP.phases[0].count), "キャッシュ側も同じ（表示用の複製だけが違うのではない）");
    check((await v3d.getByTestId("viewer3d-phase-play").isDisabled()), "先読み前は再生が使えない");
    await v3d.screenshot({ path: path.join(OUT, "phase0.png") });

    console.log("\n[2] 時相を切り替える（ページを読み直さない・視点と窓を保つ）");
    await dbg(v3d, "applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [10, 20, 30], projection: 'parallel', parallelScaleMm: 77 })");
    await v3d.getByTestId("viewer3d-mode-mip").click();
    await v3d.waitForTimeout(800);
    const cam0 = await dbg<{ focalPoint: number[]; parallelScale: number; direction: number[] }>(v3d, "getViewer3dState()");
    const win0 = (await dbg<{ window: { center: number; width: number } }>(v3d, "getLut3d()")).window;
    const times: number[] = [];
    const tFirst = Date.now();
    for (let t = 1; t < 4; t++) {
      const t0 = Date.now();
      await v3d.getByTestId("viewer3d-phase-next").click();
      await waitPos(v3d, t);
      times.push(Date.now() - t0);
      const s = await phaseStats(v3d, t);
      check(s.ok, `時相 ${t + 1}: 値 ${EXP.phases[t].value}・個数 ${EXP.phases[t].count} に一致`, { got: s.h });
      await v3d.screenshot({ path: path.join(OUT, `phase${t}.png`) });
    }
    console.log(`  切替の所要時間（ms。最初の 1 回は先読みと並行）: ${times.join(", ")}`);
    await v3d.waitForFunction(() => !(document.querySelector('[data-testid="viewer3d-phase-play"]') as HTMLButtonElement | null)?.disabled, undefined, { timeout: 300_000, polling: 50 });
    console.log(`  最初の操作から、全時相の先読みが終わるまで（ms）: ${Date.now() - tFirst}（ボリューム ${EXP.nx}×${EXP.nx}×${EXP.nz}・4 時相）`);
    check((await v3d.evaluate("window.__keep === 1 && window.__origin === performance.timeOrigin")) as boolean, "ページは読み直されていない（印と timeOrigin が同じ）");
    const cam1 = await dbg<{ focalPoint: number[]; parallelScale: number; direction: number[] }>(v3d, "getViewer3dState()");
    check(JSON.stringify(cam1.focalPoint.map((x) => Math.round(x * 100))) === JSON.stringify(cam0.focalPoint.map((x) => Math.round(x * 100))) && cam1.parallelScale === cam0.parallelScale && JSON.stringify(cam1.direction) === JSON.stringify(cam0.direction), "視点（注視点・拡大・向き）が保たれる", { cam0, cam1 });
    const win1 = (await dbg<{ window: { center: number; width: number } }>(v3d, "getLut3d()")).window;
    check(win1.center === win0.center && win1.width === win0.width, "窓（中心・幅）が保たれる", { win0, win1 });
    check(((await v3d.getByTestId("viewer3d-phase-label").textContent()) ?? "") === "T4", "見出しは T4");
    for (let t = 2; t >= 0; t--) {
      await v3d.getByTestId("viewer3d-phase-prev").click();
      await waitPos(v3d, t);
    }
    check((await phaseStats(v3d, 0)).ok, "戻って時相 1 の値と個数に一致（キャッシュが混ざらない）");
    await v3d.getByTestId("viewer3d-mode-vr").click();

    console.log("\n[3] 切り取り（MCP）が新しい時相にも掛かる");
    prefs(true);
    const cut = await call("cut_3d_volume", { axis: "SI", polygon: [[-5, -5], [EXP.nx - 1, -5], [EXP.nx - 1, 2 * EXP.nx + 4], [-5, 2 * EXP.nx + 4]], mode: "inside" });
    check(!cut.isError, `左半分を切る（L < ${EXP.nx - 1} mm）`, cut.text);
    await v3d.waitForTimeout(1500);
    const half = (t: number) => EXP.phases[t].count / 2;
    check(sameHist(await hist(v3d), EXP.phases[0].value, half(0)), "時相 1: 球の左半分が消えて個数が半分");
    for (const t of [1, 2, 3]) {
      await v3d.getByTestId("viewer3d-phase-next").click();
      await waitPos(v3d, t);
      const h = await hist(v3d);
      check(sameHist(h, EXP.phases[t].value, half(t)), `時相 ${t + 1}: 切り取りが掛かり、個数が半分（${half(t)}）`, { got: h });
    }
    const st3 = await call("get_3d_state");
    check(/"cuts":\s*1/.test(st3.text), "切り取りは 1 件のまま（時相をまたいで保持）", st3.text.slice(0, 200));
    check(sameHist(await hist(v3d, "cache"), EXP.phases[3].value, EXP.phases[3].count), "キャッシュ側は切られていない（表示の複製だけを切る）");
    await call("reset_3d_cuts");
    await v3d.waitForTimeout(1200);
    check(sameHist(await hist(v3d), EXP.phases[3].value, EXP.phases[3].count), "すべて戻すと、この時相の元の値・個数に戻る（新しい時相の画素から戻っている）");

    console.log("\n[4] 画素から作った物があると、同意を取ってから変える");
    await waitPos(v3d, 3);
    const cl = await dbg<string | null>(v3d, `addViewer3dCenterline([[40, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}], [60, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}], [80, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}]])`);
    check(!!cl, "（前提）中心線を置いた", cl);
    await v3d.getByTestId("viewer3d-phase-prev").click();
    await v3d.getByTestId("viewer3d-phase-blocked").waitFor({ timeout: 10_000 });
    check((await pos(v3d)).index === 3, "同意の欄が出て、時相は変わらない");
    check(sameHist(await hist(v3d), EXP.phases[3].value, EXP.phases[3].count), "ボリュームも変わらない");
    check(/中心線|面|ROI/.test((await v3d.getByTestId("viewer3d-phase-blocked").textContent()) ?? ""), "一覧に、捨てられる物が書いてある");
    check(await v3d.getByTestId("viewer3d-phase-play").isDisabled(), "物があるあいだは再生が使えない");
    await v3d.screenshot({ path: path.join(OUT, "blocked.png") });
    const mb = await call("set_3d_phase", { index: 1 });
    check(/phase-blocked/.test(mb.text) && (await pos(v3d)).index === 3, "MCP も phase-blocked で、変わらない（同意を迂回しない）", mb.text);
    await v3d.getByTestId("viewer3d-phase-keep").click();
    check((await v3d.getByTestId("viewer3d-phase-blocked").count()) === 0 && (await dbg<{ objects: unknown[] }>(v3d, "getScene3d()")).objects.length === 1, "［やめる］で欄が閉じ、物は残る");
    await v3d.getByTestId("viewer3d-phase-prev").click();
    await v3d.getByTestId("viewer3d-phase-discard").click();
    await waitPos(v3d, 2);
    check((await dbg<{ objects: unknown[] }>(v3d, "getScene3d()")).objects.length === 0, "［破棄して変える］で物が捨てられる");
    check((await phaseStats(v3d, 2)).ok, "時相 3 の値・個数に一致");

    console.log("\n[5] 再生");
    await v3d.getByTestId("viewer3d-phase-fps").fill("20");
    await waitPos(v3d, 2);
    check(await v3d.getByTestId("viewer3d-phase-play").isEnabled(), "先読みが終わって再生が使える");
    const seen = await v3d.evaluate(`new Promise((res) => { var seq = []; var el = document.querySelector('[data-testid="viewer3d-phase-pos"]'); var last = el.getAttribute("data-index"); seq.push(Number(last)); var iv = setInterval(function(){ var c = el.getAttribute("data-index"); if (c !== last) { last = c; seq.push(Number(c)); } }, 5); document.querySelector('[data-testid="viewer3d-phase-play"]').click(); setTimeout(function(){ document.querySelector('[data-testid="viewer3d-phase-play"]').click(); clearInterval(iv); res(seq); }, 1600); })`) as number[];
    console.log(`  再生中の時相の並び: ${seen.join(" → ")}`);
    check([0, 1, 2, 3].every((t) => seen.includes(t)), "再生で全時相を巡る", seen);
    check(seen.slice(1).every((x, i) => x === (seen[i] + 1) % 4), "順に進み、最後の次は先頭に戻る", seen);
    await v3d.waitForTimeout(600);
    const stopped = (await pos(v3d)).index;
    await v3d.waitForTimeout(500);
    check((await pos(v3d)).index === stopped, "停止すると止まっている");
    check((await phaseStats(v3d, stopped)).ok, "止めたあとの表示は、その時相の値・個数に一致", { stopped });

    console.log("\n[5b] 再生の実際の速さと、間に合わないときの表示");
    const medianSwitch = [...times].sort((x, y) => x - y)[Math.floor(times.length / 2)];
    const measure = async (fpsSet: number): Promise<{ ext: number; shown: number; late: string | null; changes: number }> => {
      await v3d.getByTestId("viewer3d-phase-fps").fill(String(fpsSet));
      await v3d.waitForTimeout(100);
      const r = (await v3d.evaluate(`new Promise((res) => { var el = document.querySelector('[data-testid="viewer3d-phase-pos"]'), last = el.getAttribute("data-index"), ts = []; var iv = setInterval(function(){ var c = el.getAttribute("data-index"); if (c !== last) { last = c; ts.push(performance.now()); } }, 4); var shownAll = [], late = null; var iv2 = setInterval(function(){ var a = document.querySelector('[data-testid="viewer3d-phase-actual"]'); if (a) { shownAll.push(Number(a.getAttribute("data-fps"))); late = a.getAttribute("data-late"); } }, 250); document.querySelector('[data-testid="viewer3d-phase-play"]').click(); setTimeout(function(){ clearInterval(iv); clearInterval(iv2); res({ ts: ts, shownAll: shownAll, late: late }); }, 8000); })`)) as { ts: number[]; shownAll: number[]; late: string | null };
      const warm = r.ts.slice(2); // 立ち上がりの 2 回を除く
      const ext = warm.length >= 3 ? ((warm.length - 1) * 1000) / (warm[warm.length - 1] - warm[0]) : 0;
      // 表示は直近 6 回の間隔の平均で揺れるので、250 ms ごとに読んだ表示の平均（最初の 1/4 を除く）を、外から測った全体の速さと突き合わせる。
      const sh = r.shownAll.slice(Math.floor(r.shownAll.length / 4));
      const shownMean = sh.length ? sh.reduce((x, y) => x + y, 0) / sh.length : -1;
      // 再生中の画面を撮ってから止める（警告の見た目を見るため）。
      await v3d.screenshot({ path: path.join(OUT, `play-${fpsSet}fps.png`) });
      await v3d.getByTestId("viewer3d-phase-play").click();
      await v3d.waitForTimeout(300);
      return { ext, shown: shownMean, late: r.late, changes: r.ts.length };
    };
    // 先に間に合わない設定（30 fps）で測り、そこから再生の中の 1 回の切替の所要を逆算する（外から押して測った所要には、操作の待ちが混ざる）。
    const m2 = await measure(30);
    const switchInt = 1000 / m2.ext - 20; // 周期 ＝ 切替 ＋ 最小の間（20 ms）
    const onTime = Math.max(1, Math.floor(500 / switchInt)); // 周期が切替の約 2 倍になる設定（間に合う側）。周期の補正そのものは単体試験で確かめる（実アプリでは、切替の所要が再生の速さで変わるため、この検査では区別できなかった）
    console.log(`  外から押して測った切替 ${medianSwitch} ms／再生の中の切替 約 ${switchInt.toFixed(0)} ms → 間に合う設定は ${onTime} fps、間に合わない設定は 30 fps`);
    console.log(`  設定 30 fps: 外から ${m2.ext.toFixed(2)} fps、表示 ${m2.shown.toFixed(2)} fps、late=${m2.late}、切替 ${m2.changes} 回`);
    check(m2.ext > 0 && m2.ext < 0.85 * 30, "間に合わない設定（30 fps）では、実際の速さが設定を下回る", m2);
    check(m2.shown > 0 && Math.abs(m2.shown - m2.ext) <= 0.15 * m2.ext, "このときも表示の値が、外から測った値と ±15% 以内で一致", m2);
    check(m2.late === "1", "間に合わないときは警告が出る", m2);
    const m1 = await measure(onTime);
    console.log(`  設定 ${onTime} fps: 外から ${m1.ext.toFixed(2)} fps、表示 ${m1.shown.toFixed(2)} fps、late=${m1.late}、切替 ${m1.changes} 回`);
    check(m1.ext > 0 && Math.abs(m1.ext - onTime) <= 0.15 * onTime, `間に合う設定（${onTime} fps）で、外から測った実際の速さが ±15% 以内`, m1);
    check(m1.shown > 0 && Math.abs(m1.shown - m1.ext) <= 0.15 * m1.ext, "表示の「実際」の値が、外から測った値と ±15% 以内で一致", m1);
    check(m1.late === "0", "間に合っているときは警告が出ない", m1);

    console.log("\n[6] 2D から開き直したときの扱い");
    await waitPos(v3d, (await pos(v3d)).index);
    // 3D の窓の中で時相 4 へ。2D は T=0 のまま開き直すと、別の時相なので読み直す。
    await v3d.evaluate("window.__keep = 1");
    await v3d.getByTestId("viewer3d-phase-slider").evaluate((el) => {
      const i = el as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, "1");
      i.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitPos(v3d, 1);
    await openFromViewer2d(d, v); // 2D は T=0
    await v3d.waitForFunction("window.__keep !== 1", undefined, { timeout: 20_000 }).catch(() => undefined);
    await v3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 300_000 });
    await v3d.waitForTimeout(2000);
    check((await pos(v3d)).index === 0 && ((await v3d.evaluate("window.__keep")) as unknown) !== 1, "3D が時相 2 のとき、2D（T=0）から開き直すと、読み直して時相 1 になる", await pos(v3d));
    await v3d.evaluate("window.__keep = 1");
    await openFromViewer2d(d, v);
    await v3d.waitForTimeout(3000);
    check((await v3d.evaluate("window.__keep === 1")) as boolean && (await pos(v3d)).index === 0, "同じ時相で開き直すと、読み直さない");

    console.log("\n[9] MCP set_3d_phase");
    prefs(false);
    const off = await call("set_3d_phase", { index: 1 });
    check(/control-disabled/.test(off.text), "許可オフは control-disabled", off.text);
    prefs(true);
    for (const bad of [{ index: 1.5 }, { index: "1" }, {}]) {
      const r = await call("set_3d_phase", bad as Record<string, unknown>);
      check(!!r.isError, `不正な引数 ${JSON.stringify(bad)} は拒否される`, r.text);
    }
    const r2 = await call("set_3d_phase", { index: 2 });
    check(!r2.isError && /"index":\s*2/.test(r2.text) && /"previousIndex":\s*0/.test(r2.text) && /"count":\s*4/.test(r2.text), "index=2 で適用され、previousIndex=0・count=4 を返す", r2.text);
    await waitPos(v3d, 2);
    check((await phaseStats(v3d, 2)).ok, "画面のボクセルも時相 3 の値・個数に変わっている");
    const g1 = await call("get_3d_state");
    check(/"phase":\s*2/.test(g1.text) && /"phaseCount":\s*4/.test(g1.text) && /"phaseHeld":\s*true/.test(g1.text), "get_3d_state の phase・phaseCount・phaseHeld が画面と一致", g1.text.slice(0, 300));
    check(!/phaseLabel/.test(g1.text), "患者情報オフでは時相の名前を返さない");
    const r3 = await call("set_3d_phase", { index: 99 });
    check(!r3.isError && /"index":\s*3/.test(r3.text), "範囲外（99）は端（3）に丸める", r3.text);
    await waitPos(v3d, 3);
    const r4 = await call("set_3d_phase", { index: 3 });
    check(!r4.isError && /"previousIndex":\s*3/.test(r4.text), "同じ時相は何もせず成功", r4.text);
    await call("set_3d_phase", { index: -7 });
    await waitPos(v3d, 0);
    check((await pos(v3d)).index === 0, "負の値は先頭（0）に丸める");
    prefs(true, true);
    const g2 = await call("get_3d_state");
    check(/"phaseLabel":\s*"T1"/.test(g2.text), "患者情報オンでは時相の名前を返す", g2.text.slice(0, 300));
    prefs(true, false);
    const all = off.text + r2.text + g1.text + r3.text + r4.text;
    check(!/PH-FOURDVR|PHANTOM|FOURDVR|4D VR/i.test(all), "結果に患者情報を含まない");
    await v3d.screenshot({ path: path.join(OUT, "final-4d.png") });

    console.log("\n[10] 全時相 1 周の MP4 書き出し");
    const ffmpeg = process.env.GRAPHY_FFMPEG;
    if (!ffmpeg || !fs.existsSync(ffmpeg)) {
      pending.push("MP4 書き出し: 環境変数 GRAPHY_FFMPEG（ffmpeg の実行ファイル）が無いので、実アプリでの書き出しは走らせていない。");
    } else {
      const mp4Path = path.join(OUT, "phases.mp4");
      const cancelPath = path.join(OUT, "canceled.mp4");
      for (const f of [mp4Path, cancelPath]) fs.rmSync(f, { force: true });
      await d.app.evaluate(({ dialog }, p0) => {
        (globalThis as unknown as { __savePath: string }).__savePath = p0;
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: (globalThis as unknown as { __savePath: string }).__savePath });
      }, mp4Path);
      const setSave = (p0: string) => d.app.evaluate((_e, p1) => { (globalThis as unknown as { __savePath: string }).__savePath = p1; }, p0);
      // 真値: 各時相を手で出し、3D の描画領域をその場で撮る（動画とは別の経路）。
      const rect = (await v3d.evaluate(`(function(){ var b = null, a = 0; document.querySelectorAll("canvas").forEach(function(c){ var r = c.getBoundingClientRect(); if (r.width * r.height > a) { a = r.width * r.height; b = { x: r.x, y: r.y, width: r.width, height: r.height }; } }); return b; })()`)) as { x: number; y: number; width: number; height: number };
      const area = async (png: Buffer): Promise<number> =>
        v3d.evaluate(`(async function(){ var bin = atob(${JSON.stringify(png.toString("base64"))}); var u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); var bmp = await createImageBitmap(new Blob([u8], { type: "image/png" })); var c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; var g = c.getContext("2d"); g.drawImage(bmp, 0, 0); var x0 = Math.round(bmp.width * 0.2), y0 = Math.round(bmp.height * 0.2), w = Math.round(bmp.width * 0.6), h = Math.round(bmp.height * 0.6); var dd = g.getImageData(x0, y0, w, h).data, n = 0; for (var k = 0; k < dd.length; k += 4) if (dd[k] > 60) n++; return n / (w * h); })()`) as Promise<number>;
      await v3d.getByTestId("viewer3d-mode-vr").click();
      await call("reset_3d_cuts").catch(() => undefined);
      await dbg(v3d, `applyViewer3dCamera({ direction: [0, 1, 0], up: [0, 0, 1], focalPoint: [${EXP.nx - 1}, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}], projection: 'parallel', parallelScaleMm: 45 })`);
      await v3d.waitForTimeout(600);
      const refAreas: number[] = [];
      for (let t = 0; t < 4; t++) {
        while ((await pos(v3d)).index < t) { await v3d.getByTestId("viewer3d-phase-next").click(); await waitPos(v3d, (await pos(v3d)).index + 1).catch(() => undefined); }
        while ((await pos(v3d)).index > t) { await v3d.getByTestId("viewer3d-phase-prev").click(); await waitPos(v3d, (await pos(v3d)).index - 1).catch(() => undefined); }
        await v3d.waitForTimeout(500);
        const png = await v3d.screenshot({ clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
        if (t === 1) fs.writeFileSync(path.join(OUT, "ref-phase1.png"), png);
        refAreas.push(await area(png));
      }
      console.log(`  真値（手で出して撮った面積の割合）: ${refAreas.map((x) => x.toFixed(4)).join(", ")}`);
      check(refAreas.every((x, i) => i === 0 || x > refAreas[i - 1]) && refAreas[0] > 0, "（前提）各時相の撮影で、球の面積が時相とともに増える", refAreas);

      // 書き出しの前の状態（途中の時相 2 から始める）
      while ((await pos(v3d)).index > 1) { await v3d.getByTestId("viewer3d-phase-prev").click(); await waitPos(v3d, (await pos(v3d)).index - 1).catch(() => undefined); }
      await v3d.waitForTimeout(400);
      const before = { idx: (await pos(v3d)).index, cam: await dbg<{ focalPoint: number[]; parallelScale: number }>(v3d, "getViewer3dState()"), win: (await dbg<{ window: { center: number; width: number } }>(v3d, "getLut3d()")).window };
      check(await v3d.getByTestId("viewer3d-phase-export").isEnabled(), "書き出しボタンが押せる");
      await setSave(mp4Path);
      await v3d.getByTestId("viewer3d-phase-export").click();
      const t0 = Date.now();
      for (let i = 0; i < 600 && !fs.existsSync(mp4Path); i++) await new Promise((r) => setTimeout(r, 100));
      await v3d.waitForTimeout(800);
      console.log(`  書き出しの所要時間（ms）: ${Date.now() - t0}`);
      check(fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 1000, "MP4 が保存された", fs.existsSync(mp4Path) ? fs.statSync(mp4Path).size : "無い");
      const framesDir = path.join(OUT, "mp4-frames");
      fs.rmSync(framesDir, { recursive: true, force: true });
      fs.mkdirSync(framesDir, { recursive: true });
      execFileSync(ffmpeg, ["-v", "error", "-i", mp4Path, "-vsync", "0", path.join(framesDir, "%03d.png")]);
      const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".png")).sort();
      check(frames.length === 4, "動画のコマ数＝時相数（4）", frames.length);
      const vAreas: number[] = [];
      for (const f of frames) vAreas.push(await area(fs.readFileSync(path.join(framesDir, f))));
      console.log(`  動画の各コマの面積の割合: ${vAreas.map((x) => x.toFixed(4)).join(", ")}`);
      check(vAreas.length === 4 && vAreas.every((x, i) => i === 0 || x > vAreas[i - 1]), "動画のコマは、時相とともに球が大きくなる（先頭の時相から 1 周している）", vAreas);
      check(vAreas.length === 4 && vAreas.every((x, i) => Math.abs(x - refAreas[i]) <= 0.1 * refAreas[i]), "各コマの面積が、別経路で撮った真値と ±10% 以内で一致", { vAreas, refAreas });
      const after = { idx: (await pos(v3d)).index, cam: await dbg<{ focalPoint: number[]; parallelScale: number }>(v3d, "getViewer3dState()"), win: (await dbg<{ window: { center: number; width: number } }>(v3d, "getLut3d()")).window };
      check(after.idx === before.idx && JSON.stringify(after.cam.focalPoint) === JSON.stringify(before.cam.focalPoint) && after.cam.parallelScale === before.cam.parallelScale && after.win.width === before.win.width && after.win.center === before.win.center, "書き出しの後、時相・視点・窓が書き出し前と同じ", { before, after });
      check((await v3d.getByTestId("viewer3d-phase-export-progress").count()) === 0, "進捗の表示は閉じている");

      // 中止
      await setSave(cancelPath);
      const canceled = (await v3d.evaluate(`new Promise(function(res){ var btn = document.querySelector('[data-testid="viewer3d-phase-export"]'); var mo = new MutationObserver(function(){ var c = document.querySelector('[data-testid="viewer3d-phase-export-cancel"]'); if (c) { mo.disconnect(); c.click(); res(true); } }); mo.observe(document.body, { childList: true, subtree: true }); btn.click(); setTimeout(function(){ mo.disconnect(); res(false); }, 20000); })`)) as boolean;
      check(canceled, "書き出し中に［中止］を押せた");
      await v3d.waitForTimeout(2500);
      check(!fs.existsSync(cancelPath), "中止ではファイルが書かれない");
      check((await pos(v3d)).index === before.idx && (await v3d.getByTestId("viewer3d-phase-export-progress").count()) === 0, "中止の後、元の時相に戻り、進捗は閉じている", await pos(v3d));
      await v3d.screenshot({ path: path.join(OUT, "after-cancel.png") });

      // 画素から作った物があると押せない
      const cl2 = await dbg<string | null>(v3d, `addViewer3dCenterline([[40, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}], [60, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}], [80, ${EXP.nx - 1}, ${(EXP.nz - 1) * 1.5}]])`);
      // 押せるかどうかの表示は 400 ms ごとに読み直すので、少し待つ（待っても無効にならなければ落とす）。
      const disabled = await v3d.waitForFunction(() => (document.querySelector('[data-testid="viewer3d-phase-export"]') as HTMLButtonElement | null)?.disabled === true, undefined, { timeout: 5000, polling: 50 }).then(() => true).catch(() => false);
      check(!!cl2 && disabled, "画素から作った物があると、書き出しは押せない", { cl2, disabled });
    }
    await closeWindows(d);

    // ───────── 7: 格子が違う時相 ─────────
    console.log("\n[7] 格子が違う時相（grid）");
    const impG = await prepare([path.join(DIR_A, "grid")]);
    check(impG.imported === EXP.nz * 4 && impG.failed === 0, `（前提）grid ファントム ${EXP.nz * 4} 枚を取り込めた`, impG);
    const vg = await openViewer2d(d);
    const g3d = await openFromViewer2d(d, vg);
    await g3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 300_000 });
    await g3d.waitForTimeout(2500);
    await g3d.getByTestId("viewer3d-phase-next").click();
    await waitPos(g3d, 1);
    check((await phaseStats(g3d, 1)).ok, "（前提）時相 2 までは切り替わる");
    await g3d.getByTestId("viewer3d-phase-next").click();
    const fail = g3d.getByTestId("viewer3d-phase-fail");
    const failed = await fail.waitFor({ timeout: 60_000 }).then(() => true).catch(() => false);
    check(failed && /格子/.test((await fail.textContent()) ?? "") && /原点|origin/.test((await fail.textContent()) ?? ""), "時相 3（z を 1 mm ずらした）は切り替えず、格子（原点）が違うと表示される", failed ? await fail.textContent() : "出なかった");
    check((await pos(g3d)).index === 1 && (await phaseStats(g3d, 1)).ok, "表示は前の時相（時相 2）のまま");
    await g3d.screenshot({ path: path.join(OUT, "grid-mismatch.png") });
    const mg = await call("set_3d_phase", { index: 2 });
    check(/grid-mismatch/.test(mg.text), "MCP も grid-mismatch を返す", mg.text);
    await closeWindows(d);

    // ───────── 8: 時間連結 ─────────
    console.log("\n[8] 時間連結（#11 #12 #13）");
    await prepare([DIR_B]);
    const vc = await openViewer2d(d);
    const panel = vc.getByTestId("left-panel");
    const picks = panel.getByTestId("series-concat-pick");
    const n = await picks.count();
    for (let i = 0; i < n; i++) {
      const tx = (await picks.nth(i).evaluate((e) => (e.nextElementSibling as HTMLElement | null)?.textContent ?? "")).trim();
      const m = /^#(\d+)/.exec(tx);
      if (m && [11, 12, 13].includes(Number(m[1]))) {
        await picks.nth(i).check();
        await vc.waitForTimeout(150);
      }
    }
    await panel.getByTestId("series-concat-open").click();
    const dlg = vc.getByTestId("open-concat-dialog");
    await dlg.waitFor({ state: "visible", timeout: 20_000 });
    await dlg.getByTestId("open-concat-status").waitFor({ state: "visible", timeout: 30_000 });
    await vc.waitForTimeout(1500);
    await dlg.getByTestId("open-concat-confirm").click();
    await vc.getByTestId("series-concat-banner").waitFor({ state: "visible", timeout: 60_000 });
    await vc.waitForTimeout(2500);
    const tile = vc.locator('[data-testid="series-viewer-root"]').last();
    await tile.click({ position: { x: 5, y: 5 }, modifiers: ["Shift"] });
    await vc.waitForTimeout(300);
    const c3d = await openFromViewer2d(d, vc);
    await c3d.getByTestId("viewer3d-phase-bar").waitFor({ state: "visible", timeout: 300_000 });
    await c3d.waitForTimeout(2500);
    const first = await pos(c3d);
    check(first.count === 3 && first.index === 0, "時間連結の 3 時相が、3D の時相の操作に並ぶ", first);
    const valsOf = () => c3d.evaluate(`(function(){ var p = window.__graphyDebug.getViewer3dVolume(); var d = p.data, nx = p.dims[0] * p.dims[1], out = []; for (var k = 0; k < p.dims[2]; k++) out.push(d[k * nx]); return out; })()`) as Promise<number[]>;
    const labels: string[] = [];
    for (let ph = 0; ph < 3; ph++) {
      if (ph > 0) {
        await c3d.getByTestId("viewer3d-phase-next").click();
        await waitPos(c3d, ph);
      }
      labels.push(((await c3d.getByTestId("viewer3d-phase-label").textContent()) ?? "").trim());
      const vals = await valsOf();
      const want = [0, 1, 2, 3].map((z) => 1000 * (ph + 1) + z);
      check(JSON.stringify([...vals].sort((a, b) => a - b)) === JSON.stringify(want), `時相 ${ph + 1}: ボリュームの値が元のシリーズ（#${11 + ph}）と一致`, { vals, want });
    }
    check(JSON.stringify(labels) === JSON.stringify(["TC n phase11", "TC n phase12", "TC n phase13"]) || labels.every((l) => /phase1[123]|#1[123]/.test(l)), "行の見出しはシリーズ名", labels);
    check(/時相 3\/3/.test((await c3d.locator("body").innerText()) ?? ""), "ヘッダのタイトルが時相 3/3 に更新される");
    await c3d.screenshot({ path: path.join(OUT, "concat.png") });
    await closeWindows(d);

    pending.push("全時相を保持できない大きさでの実アプリの挙動（保持しない・再生を止める）: 保持の判定は体積の下限（128 MB 上限）に届く実データが要るため、実アプリでは作れない。単体試験（phaseHoldPlan・PhaseDirector）で確認した。");
    pending.push("格子が違う実データ（実際の 4D 撮影）・実際の心臓／灌流の構築時間と再生の滑らかさ: 合成データでは決められない（実機の確認）。");
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
  }
  if (pending.length) console.log(`\n未達 ${pending.length} 件:\n${pending.map((s) => `  - ${s}`).join("\n")}`);
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
