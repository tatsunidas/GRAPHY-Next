/**
 * DTI プラグインの 3D 表示の「線の太さ・不透明度」スライダの実アプリ検査（公開の脳 DTI で全脳を追跡して確かめる）。
 *
 *   cd automator && DTI_SRC=<DICOM のフォルダ> DTI_TAG=<名前> [DTI_PLUGIN_UI=<別の ui.js>] npx tsx src/spike/dtiLineStyleCheck.ts
 *
 * 3D の canvas を toDataURL で読み、断面なしで、線が点灯した画素の数と平均の明るさを数える。
 *   正例: 太さ 1 → 3 で点灯画素が増える／不透明度 100% → 20% で平均の明るさが下がる。負例: 操作しないと画像が変わらない。
 *   既定（1 px・100%）の画像の SHA-256 を `default-hash.txt` に書く（DTI_PLUGIN_UI で旧い ui.js に差し替えて走らせた結果と比べる）。
 *   レポートの PDF に、設定を反映した 3D の図が入ること（ページ画像を目で見る）。
 * 結果は 合格・失敗・未達 に分けて数える。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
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
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "dti-line-style", TAG);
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
    const before = (await t("track-status").textContent()) ?? "";
    await t("track").scrollIntoViewIfNeeded();
    await t("track").click();
    await viewer.waitForFunction(([sel, b]) => { const s = document.querySelector(sel)?.textContent ?? ""; return s !== b && /追跡しました|追跡できません/.test(s); }, [inWin("track-status"), before] as const, { timeout: 600_000 });
    const trackText = (await t("track-status").textContent()) ?? "";
    check(/追跡しました/.test(trackText), "🔴 全脳の追跡が通る", trackText);
    note(`全脳の追跡: ${trackText.slice(0, 120)}`);

    await t("view3d-box").waitFor({ state: "visible", timeout: 60_000 });
    await t("slice-axis").selectOption("none"); // 断面なし: 線だけの画素を数える
    await t("view-top").click();
    await t("view3d").scrollIntoViewIfNeeded();
    await viewer.waitForTimeout(800);

    const hasSlider = (await t("line-width").count()) === 1 && (await t("line-opacity").count()) === 1;
    check(hasSlider, "線の太さ・不透明度のスライダがある");
    if (!hasSlider) {
      // 旧い ui.js: 既定の画像だけ撮って SHA-256 を残す（新しい ui.js の既定と比べるため）。
      const url = await t("view3d").evaluate((c) => (c as HTMLCanvasElement).toDataURL("image/png"));
      const png = Buffer.from(url.split(",")[1], "base64");
      fs.writeFileSync(path.join(OUT_DIR, "default-hash.txt"), createHash("sha256").update(png).digest("hex"));
      fs.writeFileSync(path.join(OUT_DIR, "default.png"), png);
      console.log("  旧い ui.js: 既定の画像の SHA-256 を記録しました");
      return 3;
    }
    const set = async (id: string, v: number) => {
      await t(id).evaluate((el, val) => { const i = el as HTMLInputElement; i.value = String(val); i.dispatchEvent(new Event("input", { bubbles: true })); }, v);
      await viewer.waitForTimeout(500);
    };
    /** 3D の canvas の画像と、線が点灯した画素の数・平均の明るさ（背景 = 0.05, 0.06, 0.08）。 */
    const grab = async (name: string) => {
      const url = await t("view3d").evaluate((c) => (c as HTMLCanvasElement).toDataURL("image/png"));
      const png = Buffer.from(url.split(",")[1], "base64");
      fs.writeFileSync(path.join(OUT_DIR, `${name}.png`), png);
      const stat = await viewer.evaluate(async (u) => {
        const img = new Image(); img.src = u; await img.decode();
        const cv = document.createElement("canvas"); cv.width = img.width; cv.height = img.height;
        const cx = cv.getContext("2d")!; cx.drawImage(img, 0, 0);
        const d = cx.getImageData(0, 0, cv.width, cv.height).data;
        let lit = 0, sum = 0, ink = 0;
        for (let i = 0; i < d.length; i += 4) {
          ink += Math.abs(d[i] - 13) + Math.abs(d[i + 1] - 15) + Math.abs(d[i + 2] - 20);
          if (Math.abs(d[i] - 13) + Math.abs(d[i + 1] - 15) + Math.abs(d[i + 2] - 20) > 24) { lit++; sum += (d[i] + d[i + 1] + d[i + 2]) / 3; }
        }
        return { lit, ink, mean: lit ? sum / lit : 0, w: cv.width, h: cv.height };
      }, url);
      return { hash: createHash("sha256").update(png).digest("hex"), ...stat };
    };
    check((await t("line-width").inputValue()) === "1" && (await t("line-opacity").inputValue()) === "100", "既定は太さ 1 px・不透明度 100%");
    const a0 = await grab("1-w1-o100");
    fs.writeFileSync(path.join(OUT_DIR, "default-hash.txt"), a0.hash);
    note(`既定の画像: ${a0.w}×${a0.h}、点灯 ${a0.lit} 画素、平均の明るさ ${a0.mean.toFixed(1)}、SHA-256 ${a0.hash.slice(0, 16)}…`);
    check(a0.lit > 500, "🔴 線が描かれている（点灯画素 500 超）", a0.lit);
    const a1 = await grab("1b-w1-o100-again");
    check(a1.hash === a0.hash, "負例: 操作しないと、画像は変わらない（同じ SHA-256）");

    // 判定は「インク量」（背景との差の総和）で行う。点灯画素の数は、線が密だと飽和して太さの効果が出にくい。
    // 線が疎な状態（長さ 200 mm 以上だけ）で測る: 重なりが少なく、太さ・不透明度にほぼ比例する。
    const setLen = async (v: string) => { await t("sel-min").fill(v); await t("sel-min").dispatchEvent("change"); await viewer.waitForTimeout(800); };
    await setLen("200");
    const s1 = await grab("2a-sparse-w1-o100");
    await set("line-width", 3);
    const s3 = await grab("2b-sparse-w3-o100");
    note(`長さ 200 mm 以上の線だけ: インク 太さ 1 = ${s1.ink}、太さ 3 = ${s3.ink}（${(s3.ink / s1.ink).toFixed(2)} 倍）`);
    check(s1.ink > 0 && s3.ink >= 1.5 * s1.ink, `🔴 太さ 1 → 3 で、インク量が 1.5 倍以上に増える（${(s3.ink / s1.ink).toFixed(2)} 倍）`);
    await set("line-width", 1);
    check((await grab("2c-sparse-back")).hash === s1.hash, "太さを 1 に戻すと、同じ画像（SHA-256）");
    await set("line-opacity", 20);
    const so = await grab("3a-sparse-w1-o20");
    note(`長さ 200 mm 以上の線だけ: 不透明度 20% のインク ${so.ink}（100%: ${s1.ink}、${(so.ink / s1.ink).toFixed(2)} 倍）`);
    check(so.ink < 0.5 * s1.ink, `🔴 不透明度 100% → 20% で、インク量が半分未満（${(so.ink / s1.ink).toFixed(2)} 倍）`);
    await set("line-width", 3);
    const sw = await grab("3b-sparse-w3-o20");
    check(sw.ink > so.ink && sw.ink < s3.ink, "太さ 3・不透明度 20% は、太さだけ（太さ 3・100%）より薄く、不透明度だけ（太さ 1・20%）より濃い（両方が効いている）", { so: so.ink, sw: sw.ink, s3: s3.ink });
    await set("line-width", 1); await set("line-opacity", 100);
    await setLen("");
    check((await grab("2d-all-back")).hash === a0.hash, "全部の線に戻すと、既定の画像と同じ（SHA-256）");
    // 全部の線（密）での見た目も撮る
    await set("line-opacity", 20);
    const o20 = await grab("3-w1-o20");
    note(`全部の線: 不透明度 20% のインク ${o20.ink}（100%: ${a0.ink}、${(o20.ink / a0.ink).toFixed(2)} 倍）`);
    check(o20.ink < a0.ink, "全部の線でも、不透明度を下げるとインクは減る");
    await set("line-opacity", 100);
    await set("line-width", 3);
    const w3o100 = await grab("5-w3-o100");
    await set("line-width", 6);
    const w6 = await grab("6-w6-o100");
    check(w6.ink > w3o100.ink, `太さ 6 は太さ 3 よりインクが多い（${w3o100.ink} → ${w6.ink}）`);

    // 側面（前から）でも、断面付きの見た目を撮る。
    await set("line-width", 1); await set("line-opacity", 30);
    await t("view-front").click();
    await viewer.waitForTimeout(500);
    const front = await grab("7-front-w1-o30");
    check(front.lit > 500, "前から見ても線が描かれる", front.lit);
    await t("slice-axis").selectOption("2");
    await viewer.waitForTimeout(500);
    await grab("8-front-w1-o30-slice");

    // レポートの PDF（設定 太さ 3・不透明度 40% を反映した 3D の図）
    await set("line-width", 3); await set("line-opacity", 40);
    const pdf = path.join(OUT_DIR, "report.pdf");
    await driver.app.evaluate(({ dialog }, f) => { (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: f }); }, pdf);
    await t("report-pdf").scrollIntoViewIfNeeded();
    await t("report-pdf").click();
    await viewer.waitForFunction((sel) => /PDF を保存しました|保存できません|作れません/.test(document.querySelector(sel)?.textContent ?? ""), inWin("report-status"), { timeout: 180_000 });
    check(/PDF を保存しました/.test((await t("report-status").textContent()) ?? ""), "レポートの PDF を保存できる");
    let size = -1;
    for (let i = 0; i < 30; i++) { const s = fs.existsSync(pdf) ? fs.statSync(pdf).size : 0; if (s > 0 && s === size) break; size = s; await new Promise((r) => setTimeout(r, 500)); }
    spawnSync("pdftoppm", ["-r", "80", "-png", pdf, path.join(OUT_DIR, "report-page")]);
    check(fs.readdirSync(OUT_DIR).some((f) => /^report-page.*\.png$/.test(f)), "PDF をページ画像にできた（3D の図を目で見る）");
    await win.screenshot({ path: path.join(OUT_DIR, "9-window.png") });
    await viewer.screenshot({ path: path.join(OUT_DIR, "9b-viewer.png") });
    unreached.push("拡張（ANGLE_instanced_arrays）が無い環境での挙動の実機確認");
    unreached.push("Windows・macOS の実機");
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
