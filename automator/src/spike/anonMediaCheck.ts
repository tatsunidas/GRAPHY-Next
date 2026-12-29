/*
 * 媒体の書き出しの「匿名化」を、実機（Electron ＋ 本物の backend）で確かめる。データは anonMediaSynth.py の合成。
 *
 *   M1 開いた直後は「実名」「匿名化」のどちらも未選択で、［エクスポート］は押せない
 *   M2 前提（正例）: 実名の書き出しでは、元の ID・氏名・UID・日付・施設名が出力から見つかる
 *   M3 書き出しの後は、また未選択に戻る
 *   M4 匿名化: 画面の件数が API の件数と一致し、除く画像（焼き込みの疑い・SR）を出す
 *   M5 匿名化の出力（フォルダ・ZIP の中身）の全ファイルとパスから、元の値が 0 件
 *   M6 匿名化した媒体を、同梱ビューア（START-VIEWER）で開くと全シリーズが描かれる
 *
 * 実行（専用ポート・前景。backend の jar はビルドし直してから）:
 *   cd automator && node <roadmap>/scripts/lane_run.mjs b -- npx tsx src/spike/anonMediaCheck.ts
 * 動画は、環境変数 GRAPHY_FFMPEG に ffmpeg があるときだけ含める（無ければ未達に数える）。
 * 結果は 合格・失敗・未達 に分けて数える。終了コードは 失敗か未達があれば 1。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { waitForMainScreenReady } from "../checklist/items/shared/helpers.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "anon-media-check");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = process.env.GRAPHY_FFMPEG ?? "";
const PYTHON = process.platform === "win32" ? "python" : "python3";
const ROOT_UID = "1.2.392.999.88.";
const SECRETS = ["yamada", "hanako", "suzuki", "pid-998877", "pid-112233", "acc-5551", "20260315", "2026-03-15",
  "19700504", "sakura", ROOT_UID];

let pass = 0;
let fail = 0;
let pending = 0;
function ok(cond: boolean, label: string, detail?: unknown): void {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail !== undefined ? " " + JSON.stringify(detail) : ""}`);
}
function unmet(label: string): void {
  pending++;
  console.log(`未達  ${label}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}
/** パスと中身（バイト列）から見つかった元の値。 */
function found(root: string): string[] {
  const hits = new Set<string>();
  for (const f of filesUnder(root)) {
    const hay = (path.relative(root, f) + "\n" + fs.readFileSync(f).toString("latin1")).toLowerCase();
    for (const s of SECRETS) if (hay.includes(s)) hits.add(s);
  }
  return [...hits].sort();
}
const dicomCount = (root: string) => filesUnder(path.join(root, "DICOM")).length;

/** 同梱ビューアを起動スクリプトで開き、全シリーズを順に表示して描画を見る。 */
async function viewMedia(media: string, expectedSeries: number): Promise<void> {
  if (process.platform !== "win32") { unmet("M6: この検査の起動は Windows の START-VIEWER.bat だけ"); return; }
  const env = { ...process.env, GRAPHY_VIEWER_NO_BROWSER: "1", GRAPHY_VIEWER_IDLE_SECONDS: "20" };
  const proc = spawn(`"${path.join(media, "START-VIEWER.bat")}"`, [], { cwd: media, env, shell: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  proc.stdout?.on("data", (d: Buffer) => (out += d.toString()));
  let url = "";
  for (let i = 0; i < 300 && !url; i++) { const m = out.match(/VIEWER_URL=(\S+)/); if (m) url = m[1]; else await sleep(200); }
  let browser;
  try {
    if (!url) { ok(false, "M6: 起動スクリプトが URL を出す", out.slice(0, 200)); return; }
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const helper = await browser.newPage();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    await page.goto(url);
    await page.waitForSelector(".pv-card", { timeout: 60_000 });
    const n = await page.locator(".pv-card").count();
    ok(n === expectedSeries, "M6: 匿名化した媒体が開き、シリーズが揃う", { n, expectedSeries });
    for (let i = 0; i < n; i++) {
      await page.locator(".pv-card").nth(i).click();
      await sleep(3000);
      const isVideo = (await page.locator("video").count()) > 0;
      if (isVideo) {
        const ready = await page.locator("video").first().evaluate((v) => (v as HTMLVideoElement).videoWidth);
        ok(ready === 320, `M6: シリーズ ${i + 1}（動画）が読める`, { videoWidth: ready });
      } else {
        const png = await page.locator('[data-pv-tile="0"]').screenshot();
        const lit = await helper.evaluate(async (b64) => {
          const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
          const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
          const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, c.width, c.height).data; let k = 0;
          for (let j = 0; j < d.length; j += 4) if (d[j] > 80) k++;
          return k / (d.length / 4);
        }, png.toString("base64"));
        ok(lit > 0.02, `M6: シリーズ ${i + 1} の画像が描かれる`, { lit: Number(lit.toFixed(3)) });
      }
      await page.screenshot({ path: path.join(OUT, `viewer-${i + 1}.png`) });
    }
    const text = (await page.locator("body").innerText()).toLowerCase();
    ok(SECRETS.every((s) => !text.includes(s)) && text.includes("anon-000"), "M6: ビューアの画面に元の値が出ず、新しい ID が出る");
    ok(errors.length === 0, "M6: ビューアのエラーが無い", errors.slice(0, 3));
  } finally {
    await browser?.close();
    if (proc.pid) spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  const src = path.join(OUT, "src");
  fs.mkdirSync(src, { recursive: true });
  const synth = spawnSync(PYTHON, [path.join(HERE, "anonMediaSynth.py"), src, FFMPEG], { encoding: "utf-8" });
  if (synth.status !== 0) throw new Error("合成に失敗: " + synth.stderr);
  const video = FFMPEG !== "";
  if (!video) unmet("GRAPHY_FFMPEG が無いので、動画は検査していない");

  const driver = new DesktopDriver();
  await driver.start();
  const page: Page = driver.page;
  page.on("dialog", (d) => { void d.accept().catch(() => {}); });
  const api = `http://127.0.0.1:${driver.ports.http}`;
  try {
    console.log("reset-db:", JSON.stringify(await resetDb(driver.ports.http)));
    await importPaths(driver.ports.http, [src]);
    const mask = await fetch(`${api}/api/anonymizer/masks`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seriesUid: `${ROOT_UID}1.4`, frames: [], rects: [{ x: 0, y: 0, w: 256, h: 40 }] }) });
    if (!mask.ok) throw new Error("マスクを登録できない " + mask.status);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForMainScreenReady(page);
    const agree = page.getByRole("button", { name: "同意して使う" });
    if (await agree.isVisible({ timeout: 2500 }).catch(() => false)) await agree.click();
    await page.getByRole("button", { name: /^(All|すべて|全期間)$/ }).first().click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().waitFor({ state: "visible", timeout: 20_000 });
    await page.getByTestId(`study-check-${ROOT_UID}1`).check();
    await page.getByTestId(`study-check-${ROOT_UID}2`).check();
    const dest = path.join(OUT, "dest");
    fs.mkdirSync(dest, { recursive: true });
    await driver.mockNativeDirectoryPicker(dest);
    await page.getByRole("button", { name: /^\W*(Export|エクスポート)$/ }).first().click();
    const runButton = page.getByTestId("export-run");
    await runButton.waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(2000);

    const real = page.getByTestId("export-identity-real");
    const anon = page.getByTestId("export-identity-anon");
    ok(!(await real.isChecked()) && !(await anon.isChecked()) && (await runButton.isDisabled()), "M1: 未選択で開き、押せない");
    await page.screenshot({ path: path.join(OUT, "m1-unchosen.png") });

    const runExport = async (): Promise<string> => {
      const before = new Set(fs.readdirSync(dest));
      await runButton.click();
      await page.getByTestId("export-done").waitFor({ state: "visible", timeout: 180_000 });
      await page.waitForTimeout(1000);
      const made = fs.readdirSync(dest).filter((n) => !before.has(n));
      return made.length === 1 ? path.join(dest, made[0]) : "";
    };

    await real.check();
    await page.getByText("2D Viewer (portable) を同梱").click();
    const realOut = await runExport();
    const realHits = realOut ? found(realOut) : [];
    ok(realHits.length === SECRETS.length, "M2: 実名の出力では元の値がすべて見つかる（検索が効く）", realHits);
    ok(!(await real.isChecked()) && !(await anon.isChecked()) && (await runButton.isDisabled()), "M3: 書き出し後はまた未選択");

    await anon.check();
    const planBox = page.getByTestId("export-anon-plan");
    await planBox.waitFor({ state: "visible", timeout: 30_000 });
    const studies = (await (await fetch(`${api}/api/studies`)).json()) as { studyInstanceUid: string }[];
    const selections = [];
    for (const s of studies) {
      const series = (await (await fetch(`${api}/api/studies/${s.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
      selections.push({ studyUid: s.studyInstanceUid, seriesUids: series.map((x) => x.seriesInstanceUid) });
    }
    const plan = (await (await fetch(`${api}/api/export/anonymize-plan`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ selections }) })).json()) as { total: number; included: number };
    const expectedTotal = video ? 20 : 19;
    const planText = (await planBox.innerText()).replace(/\s+/g, " ");
    const m = planText.match(/(\d+) 件中 (\d+) 件を書き出し、(\d+) 件を除きます/);
    ok(!!m && plan.total === expectedTotal && Number(m[1]) === plan.total && Number(m[2]) === plan.included
      && Number(m[3]) === 2 && /塗れるマスクが無い画像: 1 件（#3 SC/.test(planText) && /確実には消せない文書: 1 件（#5 SR/.test(planText),
      "M4: 件数と除く理由が出る", { planText, plan });
    await page.screenshot({ path: path.join(OUT, "m4-anonymize.png") });

    const anonOut = await runExport();
    ok(anonOut !== "" && found(anonOut).length === 0, "M5: 匿名化したフォルダに元の値が 0 件", anonOut ? found(anonOut) : "出力なし");
    ok(anonOut !== "" && dicomCount(anonOut) === expectedTotal - 2, "M5: 画像の数が画面の件数と一致", anonOut ? dicomCount(anonOut) : -1);
    ok(anonOut !== "" && fs.existsSync(path.join(anonOut, "DICOM", "ANON-0001")) && fs.existsSync(path.join(anonOut, "DICOM", "ANON-0002")),
      "M5: 2 患者が ANON-0001・0002 に分かれる");
    await page.screenshot({ path: path.join(OUT, "m5-done.png") });

    await anon.check();
    await planBox.waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("export-zip").check();
    const zip = await runExport();
    const unzipped = path.join(OUT, "unzipped");
    const u = spawnSync(PYTHON, ["-I", "-c", "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])", zip, unzipped]);
    ok(u.status === 0 && path.basename(zip) === "graphy-export_ANON-0001_+1.zip" && !SECRETS.some((s) => zip.slice(dest.length).toLowerCase().includes(s))
      && found(unzipped).length === 0, "M5: ZIP の名前と中身にも元の値が 0 件", { zip: path.basename(zip), hits: u.status === 0 ? found(unzipped) : "展開できない" });

    if (anonOut) await viewMedia(anonOut, video ? 5 : 4);
  } finally {
    console.log(`\n結果: 合格 ${pass} / 失敗 ${fail} / 未達 ${pending}`);
    await driver.stop();
    process.exitCode = fail > 0 || pending > 0 ? 1 : 0;
  }
}

void main().catch((e) => {
  console.error(e);
  process.exit(2);
});
