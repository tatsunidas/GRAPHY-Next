/**
 * DTI プラグインの「全脳の追跡の種の密度（1 画素あたり 1・8・27 個）」の実アプリ検査（公開の脳 DTI）。
 *
 *   cd automator && DTI_SRC=<DICOM のフォルダ> DTI_TAG=<名前> npx tsx src/spike/dtiWholeDensityCheck.ts
 *
 * 既定のまま（密度 1）で追跡 → 8 → 27 の順に、種の数・線の数・時間・3D に描いた本数を画面の文から取り出して突き合わせる。
 * 27 で点が上限を超えて止まった場合は、止まって理由が出ることを（間引かずに）確かめる。結果は 合格・失敗・未達 に分けて数える。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const TAG = process.env.DTI_TAG ?? "run";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-whole-density", TAG);
const PLUGIN_ID = "vis-tractography";
const PLUGIN_DIR = process.env.DTI_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-tractography");
const UI_JS = process.env.DTI_PLUGIN_UI ?? path.join(PLUGIN_DIR, "ui.js");
const SRC = process.env.DTI_SRC;
const P0 = Number(process.env.DTI_PORT_BASE ?? 28745);

const failures: string[] = [];
const unreached: string[] = [];
const measured: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) { passed++; console.log(`  [ok  ] ${label}`); } else { failures.push(label); console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)?.slice(0, 500)}`}`); }
}
const note = (t: string) => { measured.push(t); console.log(`  [計測] ${t}`); };

async function main(): Promise<number> {
  if (!SRC || !fs.existsSync(SRC) || !fs.existsSync(UI_JS) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log("【未達】DTI_SRC（DICOM のフォルダ）とプラグインの ui.js・plugin.json が要ります。合格ではありません。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN_DIR, "plugin.json"), path.join(dst, "plugin.json"));
  fs.copyFileSync(UI_JS, path.join(dst, "ui.js"));
  console.log(`  プラグインの ui.js: ${UI_JS}（${fs.statSync(UI_JS).size} バイト）`);

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "dti-seed-ud-"));
  const driver = new DesktopDriver({ http: P0, scp: P0 + 1, vite: P0 + 2 }, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [SRC]);
    check(imp.failed === 0 && imp.imported > 0, `（前提）${imp.imported} 枚を取り込めた`, imp);
    const base = `http://localhost:${driver.ports.http}`;
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const series = (await (await fetch(`${base}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
    const main = driver.page;
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator(`[data-testid="series-row-${series[0].seriesInstanceUid}"]`).click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(1500);
    const viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await viewer.setViewportSize({ width: 1900, height: 1150 });

    await viewer.getByTestId("viewer2d-menu-analysis").click();
    await viewer.getByTestId(`plugin-analysis-item-${PLUGIN_ID}`).click();
    const win = viewer.locator(".graphy-plugin-window").last();
    const t = (id: string) => win.locator(`[data-testid="${id}"]`);
    const inWin = (id: string) => `.graphy-plugin-window [data-testid="${id}"]`;
    await t("add-current").click();
    await viewer.waitForFunction((sel) => document.querySelectorAll(sel).length > 6, inWin("input-row"), { timeout: 120_000 });
    await viewer.waitForFunction((sel) => !(document.querySelector(sel) as HTMLButtonElement).disabled, inWin("run"), { timeout: 30_000 });
    await t("run").click();
    await viewer.waitForFunction(() => !!document.querySelector('.graphy-plugin-window [data-testid="msg-ok"], .graphy-plugin-window [data-testid="msg-err"]'), undefined, { timeout: 300_000 });
    check((await t("msg-err").count()) === 0, "🔴 計算が通る");
    await viewer.waitForTimeout(2000);
    const statusOf = async () => (await t("track-status").textContent()) ?? "";
    const parse = (txt: string) => {
      const m = /種 (\d+) 個 → 線 (\d+) 本/.exec(txt);
      return m ? { seeds: Number(m[1]), lines: Number(m[2]) } : null;
    };
    const run = async (label: string) => {
      const prev = await statusOf();
      const t0 = Date.now();
      await t("track").scrollIntoViewIfNeeded();
      await t("track").click();
      await viewer.waitForFunction(([sel, b]) => { const x = document.querySelector(sel)?.textContent ?? ""; return x !== b && /追跡しました|追跡できません/.test(x); }, [inWin("track-status"), prev] as const, { timeout: 900_000 });
      const txt = await statusOf();
      const sec = (Date.now() - t0) / 1000;
      console.log(`  [${label}] ${sec.toFixed(1)} 秒: ${txt.slice(0, 160)}`);
      return { txt, sec, ...(parse(txt) ?? { seeds: NaN, lines: NaN }) };
    };
    const summary = async () => (await t("sel-summary").textContent()) ?? "";
    const style = async (w: number, o: number) => {
      for (const [id, v] of [["line-width", w], ["line-opacity", o]] as const) {
        await t(id).evaluate((el, val) => { const i = el as HTMLInputElement; i.value = String(val); i.dispatchEvent(new Event("input", { bubbles: true })); }, v);
      }
      await viewer.waitForTimeout(600);
    };
    // 追跡し直すと視点が「前から・断面あり」に戻るので、毎回、上から・断面なしに揃えてから撮る。
    const shot = async (name: string) => {
      await t("slice-axis").selectOption("none");
      await t("view-top").click();
      await viewer.waitForTimeout(500);
      await t("view3d").scrollIntoViewIfNeeded();
      await t("view3d").screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    };

    // 既定のまま（密度の選択に触らない）
    check((await t("seed-density").inputValue()) === "1", "全脳の既定の密度は 1 個");
    const r1 = await run("密度 1（既定）");
    check(/追跡しました/.test(r1.txt) && !/1 画素あたり/.test(r1.txt), "🔴 既定で追跡が通り、状態に密度の文は出ない（従来どおり）", r1.txt);
    note(`密度 1: 種 ${r1.seeds}、線 ${r1.lines}、${r1.sec.toFixed(1)} 秒`);
    await t("view3d-box").waitFor({ state: "visible", timeout: 60_000 });
    await style(1, 100);
    await shot("1-d1-w1-o100");
    await style(1, 10);
    await shot("1b-d1-w1-o10");

    const dens: Record<number, { seeds: number; lines: number; sec: number; stopped: boolean }> = { 1: { ...r1, stopped: false } };
    for (const d of [8, 27]) {
      await t("seed-density").selectOption(String(Math.round(Math.cbrt(d))));
      check(((await t("density-note").textContent()) ?? "").includes(`${d} 倍`), `密度 ${d} を選ぶと、注意文に ${d} 倍と出る`);
      const r = await run(`密度 ${d}`);
      if (/追跡しました/.test(r.txt)) {
        check(r.txt.startsWith(`全脳に、1 画素あたり ${d} 個の種を置きました。`), `🔴 密度 ${d}: 状態に「1 画素あたり ${d} 個」と出る`, r.txt);
        // 「種」は、実際に線を出し始めた点の数（補間した FA が下限以上の点だけ）。密度 1 では画素の中心がすべて始まるので、
        // 候補は密度 d で d 倍（単体テストで確認）。始まった数は、その d 倍を超えない。下の比は計測値（1 より小さい分の内訳は未測定）。
        const prevD = d === 8 ? 1 : 8;
        check(r.seeds <= d * r1.seeds, `🔴 密度 ${d}: 種が密度 1 の種の ${d} 倍（候補の数）を超えない（${r1.seeds} → ${r.seeds}）`);
        check(r.seeds > dens[prevD].seeds, `🔴 密度 ${d}: 種が密度 ${prevD} より増える（${dens[prevD].seeds} → ${r.seeds}）`);
        note(`密度 ${d}: 始まった種 ${r.seeds} は、候補（密度 1 の種の ${d} 倍 = ${d * r1.seeds}）の ${(100 * r.seeds / (d * r1.seeds)).toFixed(1)}%`);
        check(r.lines > dens[d === 8 ? 1 : 8].lines, `🔴 密度 ${d}: 線が増える（${dens[d === 8 ? 1 : 8].lines} → ${r.lines}）`);
        dens[d] = { ...r, stopped: false };
        const sm = await summary();
        const mm = /全 (\d+) 本のうち、条件に合う線 (\d+) 本。3D に描いた線 (\d+) 本(（多いので間引いて表示)?/.exec(sm);
        check(!!mm && Number(mm[1]) === r.lines && Number(mm[2]) === r.lines && Number(mm[3]) <= r.lines, "3D の本数の文が、追跡の結果と一致", sm);
        check(!!mm && (Number(mm[3]) === r.lines) === !mm[4], "間引いたときだけ「間引いて表示」と出る（結果は間引かない）", sm);
        note(`密度 ${d}: 種 ${r.seeds}、線 ${r.lines}（3D に ${mm?.[3]} 本${mm?.[4] ? "・間引きあり" : "・間引きなし"}）、${r.sec.toFixed(1)} 秒`);
        await style(1, 100);
        await shot(`${d === 8 ? 2 : 3}-d${d}-w1-o100`);
        await style(1, 10);
        await shot(`${d === 8 ? 2 : 3}b-d${d}-w1-o10`);
        await style(1, 5);
        await shot(`${d === 8 ? 2 : 3}c-d${d}-w1-o5`);
      } else {
        check(/線が多すぎます/.test(r.txt) && /結果は間引いていません/.test(r.txt) && /種の密度/.test(r.txt), `密度 ${d}: 点の上限を超えると、間引かずに止まって理由（密度を下げる）が出る`, r.txt);
        dens[d] = { seeds: NaN, lines: NaN, sec: r.sec, stopped: true };
        note(`密度 ${d}: 点の上限（2,000 万点）を超えて止まった（${r.txt.slice(0, 120)}）`);
      }
    }
    // 密度を 1 に戻して追跡し直すと、最初と同じ結果（決定論的）
    await t("seed-density").selectOption("1");
    const back = await run("密度 1 に戻す");
    check(back.seeds === r1.seeds && back.lines === r1.lines, "🔴 密度を 1 に戻すと、最初と同じ種・線の数", [r1.seeds, r1.lines, back.seeds, back.lines]);
    // 領域の中に切り替えると、密度の既定は 8（全脳の 1 とは別）。全脳に戻すと 1。
    await t("seed-mode").selectOption("regions");
    check((await t("seed-density").inputValue()) === "2", "領域の中に切り替えると、密度は 1 画素あたり 8 個（値 2 = 各軸 2 分割。既定）");
    await t("seed-mode").selectOption("whole");
    check((await t("seed-density").inputValue()) === "1", "全脳に戻すと、密度は 1");
    await win.screenshot({ path: path.join(OUT_DIR, "9-window.png") });
    unreached.push("Windows・macOS の実機");
    unreached.push("メモリ不足で 3D に描けない PC での表示（分岐は書いたが、実際に起こして確かめていない）");
  } finally {
    await driver.stop().catch(() => undefined);
    fs.rmSync(userData, { recursive: true, force: true });
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length} / 未達 ${unreached.length}`);
  for (const f of failures) console.log(` - 失敗: ${f}`);
  for (const f of unreached) console.log(` - 未達: ${f}`);
  for (const f of measured) console.log(` - 計測: ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  return failures.length > 0 ? 1 : 0;
}
main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(e); process.exitCode = 1; });
