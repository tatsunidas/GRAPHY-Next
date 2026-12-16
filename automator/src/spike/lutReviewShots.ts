/*
 * LUT の詳細設定を、利用者が触る順に 1 操作 1 枚で撮る（操作した場所を赤枠で囲む）。人が画像で確認するための材料。
 * 合否は判定しない（数値の検査は lutProfileCheck / lutModalityCheck）。
 *
 * 実行（専用ポート。表示の無い環境では xvfb-run か Xephyr）:
 *   cd automator
 *   GRAPHY_AUTOMATOR_HTTP_PORT=18390 GRAPHY_AUTOMATOR_SCP_PORT=18391 GRAPHY_AUTOMATOR_VITE_PORT=18393 \
 *     timeout 900 npx tsx src/spike/lutReviewShots.ts
 * データ: 既定は fixtures/ct-basic（匿名化した CT）。GRAPHY_REVIEW_DATA で差し替える（公開してよいものだけ）。
 * 出力: .results/lut-review/（NN.png と steps.json）。
 */
import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { collectPageErrors } from "./pageErrors.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "lut-review");
const DATA = process.env.GRAPHY_REVIEW_DATA ?? path.join(AUTOMATOR_ROOT, "fixtures", "ct-basic");

interface Step {
  file: string;
  flow: string;
  caption: string;
  items: string[];
  size: { width: number; height: number };
}
const steps: Step[] = [];
const skipped: string[] = [];
const sizes = new Map<Page, string>();

/**
 * 患者名・患者 ID・検査日・Study UID を画面の文字から伏せる（匿名化済みのデータでも、画像を人に渡すため）。
 * 撮影の直前に文字を置き換えるだけで、アプリの状態は変えない。
 */
// 値はコードに書かず、取り込んだ後に一覧から読む
const hidden: RegExp[] = [];
async function loadHidden(base: string): Promise<void> {
  const res = await fetch(`${base}/api/studies`);
  if (!res.ok) throw new Error(`/api/studies: ${res.status}`);
  const list = (await res.json()) as Record<string, string | null>[];
  for (const s of list) {
    const day = s.studyDate?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    // 3D の窓の見出しはシリーズの UID を出す
    const sr = await fetch(`${base}/api/studies/${s.studyInstanceUid}/series`);
    if (!sr.ok) throw new Error(`series: ${sr.status}`);
    const series = ((await sr.json()) as { seriesInstanceUid?: string }[]).map((x) => x.seriesInstanceUid);
    if (series.length === 0 || series.some((u) => !u)) throw new Error("シリーズの UID を読めない");
    for (const v of [s.patientName, s.patientId, s.studyInstanceUid, s.studyDate, day, ...series]) {
      if (v) hidden.push(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"));
    }
  }
  if (hidden.length === 0) throw new Error("伏せる値を一覧から読めない");
  hidden.sort((x, y) => y.source.length - x.source.length); // 長い順（UID が別の値を前に含んでも、一部が残らない）
}
async function maskPatient(p: Page): Promise<void> {
  const left = await p.evaluate((sources) => {
    // ここに名前付きの関数を置かない（tsx が付ける __name がページ側に無く、ReferenceError になる）
    const all = new RegExp(sources.join("|"), "g");
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const t = n.nodeValue ?? "";
      const m = t.replace(all, "（伏せ）");
      if (m !== t) n.nodeValue = m;
    }
    let inputs = "";
    for (const i of Array.from(document.querySelectorAll("input"))) {
      if (i.value.search(all) >= 0) i.value = i.value.replace(all, "（伏せ）");
      inputs += ` ${i.value}`;
    }
    return (document.body.innerText + inputs).search(all) >= 0;
  }, hidden.map((r) => r.source));
  if (left) throw new Error("患者の情報を伏せきれない");
}

/** target を赤枠で囲んで撮る。同じ窓の画像の大きさが途中で変わったら止める。 */
async function shot(p: Page, flow: string, caption: string, items: string[], target?: Locator): Promise<void> {
  await p.waitForTimeout(500);
  const box = target ? await target.boundingBox() : null;
  if (target && !box) throw new Error(`赤枠を付ける要素が画面にない: ${caption}`);
  if (box) {
    await p.evaluate((b) => {
      const d = document.createElement("div");
      d.id = "__review_mark";
      d.style.cssText = `position:fixed;left:${b.x - 4}px;top:${b.y - 4}px;width:${b.width + 8}px;height:${b.height + 8}px;border:3px solid #ff2d2d;border-radius:4px;pointer-events:none;z-index:2147483647;box-sizing:border-box`;
      document.body.appendChild(d);
    }, box);
  }
  await maskPatient(p);
  const file = `${String(steps.length + 1).padStart(2, "0")}.png`;
  const buf = await p.screenshot({ path: path.join(OUT_DIR, file) });
  await p.evaluate(() => document.getElementById("__review_mark")?.remove());
  const size = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  const key = `${size.width}x${size.height}`;
  const first = sizes.get(p);
  if (first && first !== key) throw new Error(`${file}: 画像の大きさが変わった（${first} → ${key}）`);
  sizes.set(p, key);
  steps.push({ file, flow, caption, items, size });
  console.log(`  撮影 ${file} ${key} ${caption}`);
}

/** 後から開いた窓は小さいので、大きさをそろえる（ウィンドウマネージャの無い仮想画面では最大化が効かない）。 */
async function resize(driver: DesktopDriver, p: Page, hash: string): Promise<void> {
  await driver.app.evaluate(({ BrowserWindow }, h) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w.webContents.getURL().includes(h)) w.setBounds({ x: 0, y: 0, width: 1600, height: 1000 });
    }
  }, hash);
  await p.waitForTimeout(1500);
}

/** 失敗した段は飛ばして続ける。飛ばした段は最後に数える。 */
async function flowStep(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.log(`  [飛ばした] ${name} — ${String(e).slice(0, 1200)}`);
    skipped.push(name);
  }
}

async function dragOn(p: Page, testid: string, from: [number, number], to: [number, number]): Promise<void> {
  const box = await p.getByTestId(testid).boundingBox();
  if (!box) throw new Error(`${testid} の位置を取れない`);
  await p.mouse.move(box.x + from[0], box.y + from[1]);
  await p.mouse.down();
  await p.mouse.move(box.x + (from[0] + to[0]) / 2, box.y + (from[1] + to[1]) / 2);
  await p.mouse.move(box.x + to[0], box.y + to[1]);
  await p.mouse.up();
  await p.waitForTimeout(300);
}

async function setField(p: Page, id: string, v: number): Promise<void> {
  const f = p.getByTestId(`lut-field-${id}`);
  await f.fill(String(Math.round(v)));
  await f.press("Enter");
  await p.waitForTimeout(300);
}

async function range(p: Page): Promise<{ lo: number; hi: number }> {
  const text = (await p.getByTestId("lut-editor").innerText()).split("\n")[0];
  const m = /(-?[0-9.]+)\s*…\s*(-?[0-9.]+)/.exec(text);
  if (!m) throw new Error(`範囲を読めない: ${text}`);
  return { lo: Number(m[1]), hi: Number(m[2]) };
}

// エディタの canvas の幾何（LutProfileEditor.tsx の定数と同じ。W=560・H=220・余白 10/10/10/6）
const PX = (v: number, lo: number, hi: number) => 10 + ((v - lo) / (hi - lo)) * 540;
const PY = (o: number) => 10 + (1 - o) * 204;

async function closeAdv(p: Page): Promise<void> {
  await p.getByTestId("lut-advanced-close").click();
  await p.getByTestId("lut-dialog").waitFor({ state: "hidden", timeout: 5000 });
  await p.waitForTimeout(700);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // 日本語の利用者が見る画面で撮る（表示の言語はブラウザの言語設定で決まる）
  const driver = new DesktopDriver({}, { extraElectronArgs: ["--lang=ja"] });
  await driver.start();
  const errors = collectPageErrors(driver.app);
  const base = `http://localhost:${driver.ports.http}`;
  const clearUserLuts = async (): Promise<void> => {
    const res = await fetch(`${base}/api/settings`);
    if (!res.ok) throw new Error(`/api/settings: ${res.status}`);
    const left = Object.keys((await res.json()) as Record<string, string>).filter((k) => k.startsWith("lut.user."));
    const put = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.fromEntries(left.map((k) => [k, ""]))),
    });
    if (!put.ok) throw new Error(`PUT /api/settings: ${put.status}`);
  };
  try {
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA]);
    if (!imp.imported || imp.failed) throw new Error(`取り込みに失敗: ${JSON.stringify(imp)}`);
    await clearUserLuts();
    await loadHidden(base);

    const main = driver.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await selectFirstStudy(main, createStepRecorder());
    await main.locator('[data-testid^="series-row-"]').first().click();
    await main.getByTestId("series-viewer-root").waitFor({ state: "visible", timeout: 15_000 });
    await main.waitForTimeout(2000);
    // 利用者が使う 2D ビューアの窓で撮る（メイン画面の下見の欄は小さく、画像が読めない）
    const v2d = await driver.waitForNewPage(() => main.locator('button[title="2D Viewer"]').click(), (u) => u.includes("2dviewer"));
    await v2d.getByTestId("toolbar-lut").waitFor({ state: "visible", timeout: 30_000 });
    await v2d.waitForTimeout(5000);
    await resize(driver, v2d, "2dviewer");
    // 端のスライスは中身がほとんど無いので、中央まで送る
    const canvas = await v2d.locator("canvas.cornerstone-canvas").first().boundingBox();
    if (!canvas) throw new Error("2D の画像が無い");
    await v2d.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    for (let i = 0; i < Math.floor(imp.imported / 2); i++) {
      await v2d.mouse.wheel(0, 100);
      await v2d.waitForTimeout(60);
    }
    await v2d.waitForTimeout(1500);

    const A = "1. 2D で LUT を作る";
    let lo = 0;
    let hi = 0;
    // 値は HU。軟部組織が見える区間を使う（全範囲の比率で置くと、体がほぼ単色になって判断できない）
    await shot(v2d, A, "LUT ボタンを押す", ["GN-LUT-009"], v2d.getByTestId("toolbar-lut"));
    await v2d.getByTestId("toolbar-lut").click();
    await v2d.getByTestId("lut-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await shot(v2d, A, "開いた画面。詳細設定のタブへ", ["GN-LUT-009"], v2d.getByTestId("lut-tab-advanced"));
    await v2d.getByTestId("lut-tab-advanced").click();
    await v2d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
    await v2d.waitForTimeout(800);
    ({ lo, hi } = await range(v2d));
    await shot(v2d, A, "詳細設定を開いた直後（ヒストグラム・色帯・折れ線）", ["GN-LUT-001", "GN-LUT-026"], v2d.getByTestId("lut-editor"));

    await flowStep("対数表示", async () => {
      await v2d.getByTestId("lut-editor-log").click();
      await shot(v2d, A, "ヒストグラムの対数／線形を切り替える", ["GN-LUT-001"], v2d.getByTestId("lut-editor-log"));
    });
    await flowStep("図形を置く", async () => {
      await v2d.getByTestId("lut-mode-shape").click();
      await v2d.getByTestId("lut-add-triangle").click();
      await shot(v2d, A, "図形の道具で三角を置く（まだ適用していない）", ["GN-LUT-002", "GN-LUT-033"], v2d.getByTestId("lut-shape-panel"));
    });
    await flowStep("数値入力", async () => {
      await setField(v2d, "lower", -160);
      await setField(v2d, "upper", 240);
      await shot(v2d, A, "Lower / Upper を数値で入れると図形が追従する", ["GN-LUT-003"], v2d.getByTestId("lut-field-lower"));
    });
    await flowStep("取っ手で移動", async () => {
      const x = PX(40, lo, hi);
      await dragOn(v2d, "lut-editor-canvas", [x, PY(0.5)], [x + 6, PY(0.5)]);
      await shot(v2d, A, "中央の取っ手（◆）を横にドラッグして移動", ["GN-LUT-025", "GN-LUT-002"], v2d.getByTestId("lut-editor-canvas"));
    });
    await flowStep("はめ込む", async () => {
      await v2d.getByTestId("lut-stamp-apply").click();
      await v2d.waitForTimeout(500);
      await shot(v2d, A, "［はめ込む］で区間に反映", ["GN-LUT-033"], v2d.getByTestId("lut-editor-canvas"));
    });
    await flowStep("折れ線を編集", async () => {
      await v2d.getByTestId("lut-reset").click();
      await v2d.getByTestId("lut-mode-curve").click();
      const lineY = (v: number, x0: number, y0: number) => y0 + ((1 - y0) * (v - x0)) / (hi - x0);
      await dragOn(v2d, "lut-editor-canvas", [PX(-200, lo, hi), PY(lineY(-200, lo, 0))], [PX(-200, lo, hi), PY(0.03)]);
      await dragOn(v2d, "lut-editor-canvas", [PX(300, lo, hi), PY(lineY(300, -200, 0.03))], [PX(300, lo, hi), PY(0.97)]);
      await shot(v2d, A, "折れ線の道具で、点を足して持ち上げる", ["GN-LUT-029"], v2d.getByTestId("lut-curve-panel"));
    });
    await flowStep("スプライン", async () => {
      await v2d.getByTestId("lut-curve-spline").click();
      await shot(v2d, A, "Spline Fit を切り替える", ["GN-LUT-030"], v2d.getByTestId("lut-curve-spline"));
    });
    await flowStep("色帯を取り込む", async () => {
      await v2d.getByTestId("lut-palette-from").selectOption("Jet");
      await v2d.waitForTimeout(600);
      await shot(v2d, A, "既存の LUT（Jet）から色を取り込む", ["GN-LUT-026", "GN-LUT-031"], v2d.getByTestId("lut-palette-from"));
    });
    await flowStep("段となめらか", async () => {
      await v2d.getByTestId("lut-palette-mode").selectOption("bands");
      await shot(v2d, A, "色を「段」に切り替える", ["GN-LUT-031", "GN-LUT-004"], v2d.getByTestId("lut-palette-mode"));
    });
    // 2D の色帯は縦。帯の中ほどの高さを、値から逆算して押す
    const palY = async (): Promise<(f: number) => number> => (f: number) => PY(f);
    await flowStep("帯の選択と移動", async () => {
      const y = await palY();
      await v2d.getByTestId("lut-editor-palette").click({ position: { x: 20, y: y(0.56) } });
      await shot(v2d, A, "帯を選ぶ（二重枠・▼・帯 i/n）", ["GN-LUT-027"], v2d.getByTestId("lut-editor-palette"));
      await dragOn(v2d, "lut-editor-palette", [20, y(0.56)], [20, y(0.56) - 15]);
      await shot(v2d, A, "帯の中央をドラッグして、幅を保って動かす", ["GN-LUT-028"], v2d.getByTestId("lut-editor-palette"));
    });
    await flowStep("帯の色", async () => {
      await shot(v2d, A, "選んだ帯の色を変える欄", ["GN-LUT-004"], v2d.getByTestId("lut-band-color"));
    });
    await flowStep("横軸の拡大", async () => {
      await v2d.getByTestId("lut-zoom-in").click();
      await v2d.getByTestId("lut-zoom-in").click();
      await shot(v2d, A, "横軸を拡大する", ["GN-LUT-005"], v2d.getByTestId("lut-zoom-in"));
      await v2d.getByTestId("lut-zoom-out").click();
      await v2d.getByTestId("lut-zoom-out").click();
    });
    await flowStep("保存", async () => {
      await v2d.getByTestId("lut-save-name").fill("review-lut");
      await shot(v2d, A, "名前を付けて保存する（絶対値／相対値）", ["GN-LUT-006"], v2d.getByTestId("lut-save"));
      await v2d.getByTestId("lut-save").click();
      await v2d.waitForTimeout(800);
      await shot(v2d, A, "保存した直後", ["GN-LUT-006"], v2d.getByTestId("lut-save"));
    });

    const B = "2. 適用した画像で W/L を操作する";
    await flowStep("適用と W/L", async () => {
      await closeAdv(v2d);
      await shot(v2d, B, "閉じると、作った LUT が画像に残る", ["GN-LUT-007"], v2d.locator("canvas.cornerstone-canvas").first());
    });

    const C = "3. 3D で同じ LUT を使う";
    await flowStep("3D", async () => {
      const v3d = await driver.waitForNewPage(() => main.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
      await v3d.getByTestId("viewer3d-mode-slab").waitFor({ timeout: 180_000 });
      await v3d.waitForTimeout(6000);
      await resize(driver, v3d, "viewer3d");
      await shot(v3d, C, "3D を開いた直後。LUT ボタンへ", ["GN-LUT-010"], v3d.getByTestId("viewer3d-lut-button"));
      await v3d.getByTestId("viewer3d-lut-button").click();
      await v3d.getByTestId("lut-user-group").waitFor({ state: "visible", timeout: 10_000 });
      await shot(v3d, C, "2D で保存した LUT が一覧に出る", ["GN-LUT-006"], v3d.getByTestId("lut-user-group"));
      await v3d.locator("[data-user-lut]", { hasText: "review-lut" }).first().click();
      await v3d.getByTestId("lut-apply-button").click();
      await v3d.waitForTimeout(2000);
      await shot(v3d, C, "適用した 3D（VR）", ["GN-LUT-010"]);
      await v3d.getByTestId("viewer3d-vr-preset").selectOption("CT-Bone");
      await v3d.waitForTimeout(2000);
      await shot(v3d, C, "VR プリセット CT-Bone を選ぶ", ["GN-LUT-034"], v3d.getByTestId("viewer3d-vr-preset"));
      await v3d.getByTestId("viewer3d-opacity-curve-button").click();
      await v3d.getByTestId("lut-editor").waitFor({ state: "visible", timeout: 15_000 });
      await shot(v3d, C, "そのまま LUT 設定を開くと、プリセットを編集できる", ["GN-LUT-034"], v3d.getByTestId("lut-editor"));
      await closeAdv(v3d);
      for (const [mode, label] of [["mip", "MIP"], ["minip", "MinIP"], ["slab", "Slab"], ["ortho", "Ortho"]] as const) {
        await v3d.getByTestId(`viewer3d-mode-${mode}`).click({ timeout: 180_000 });
        await v3d.waitForTimeout(4000);
        await shot(v3d, C, `${label} でもプリセットの色が外れない`, ["GN-LUT-032"], v3d.getByTestId(`viewer3d-mode-${mode}`));
      }
    });
  } finally {
    await clearUserLuts().catch(() => undefined);
    await driver.stop();
    fs.writeFileSync(path.join(OUT_DIR, "steps.json"), JSON.stringify({ steps, skipped, errors }, null, 1));
  }
  console.log(`\n撮影 ${steps.length} 枚 / 飛ばした段 ${skipped.length} / エラー ${errors.length}`);
  for (const e of errors.slice(0, 10)) console.log(`  ${e}`);
  if (skipped.length || errors.length) process.exitCode = 1;
}

main().catch((e) => {
  console.log(`例外: ${String(e?.stack ?? e).slice(0, 600)}`);
  process.exit(1);
});
