/*
 * 箱の範囲を切り出して保存する実機検証スパイク（斜位の合成 CT・患者情報なし）。
 *
 * 確かめること: 2D の「リサンプル・切り抜き」で範囲を箱にして保存／選んだ ROI の中心が中心欄に入る／
 * 3D の箱から同じ窓を開くと箱の値がそのまま入り、保存できる。保存したシリーズは verify-box-output.py（アプリのコードを
 * 使わない）で、点数・箱の中心・値（世界座標の式）・説明の文字列を照合する。
 *
 * 実行:  cd automator && npx tsx src/spike/clipBoxSaveCheck.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "clip-box-save");
const PHANTOM_DIR = path.join(OUT_DIR, "phantom");
const py = process.env.GRAPHY_TEST_PYTHON ?? "python";
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

interface Truth { origin: number[] }

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-regrid-phantom.py"), PHANTOM_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(gen.stderr);
  const truth = JSON.parse(fs.readFileSync(path.join(PHANTOM_DIR, "truth.json"), "utf8")) as Truth;
  const truthPath = path.join(OUT_DIR, "truth.json");
  fs.renameSync(path.join(PHANTOM_DIR, "truth.json"), truthPath);

  const driver = new DesktopDriver();
  await driver.start();
  try {
    const home = driver.page;
    const http = driver.ports.http;
    await resetDb(http);
    await importPaths(http, [path.join(PHANTOM_DIR, "oblique")]);
    // 画面の行は、取り込んだ保管庫の UID で引く。
    const [study] = (await (await fetch(`http://127.0.0.1:${http}/api/studies`)).json()) as Array<{ studyInstanceUid: string }>;
    const [first] = (await (await fetch(`http://127.0.0.1:${http}/api/studies/${study.studyInstanceUid}/series`)).json()) as Array<{ seriesInstanceUid: string }>;
    const ph = { studyUid: study.studyInstanceUid, seriesUid: first.seriesInstanceUid };
    await home.reload({ waitUntil: "domcontentloaded" });
    await home.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(home);
    await home.getByTestId("search-allperiod-chip").click();
    await home.getByTestId("search-submit-button").click();
    await home.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    await home.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });

    const known = new Set([ph.seriesUid]);
    const series = async () => (await (await fetch(`http://127.0.0.1:${http}/api/studies/${ph.studyUid}/series`)).json()) as Array<{ seriesInstanceUid: string }>;
    /** 新しくできたシリーズを 1 つ取り出して、外部の読み取りで照合する。 */
    const verify = async (label: string, center: string[], size: string[], spacing: number) => {
      const made = (await series()).filter((s) => !known.has(s.seriesInstanceUid));
      check(made.length === 1, `${label}: 新しいシリーズが 1 つできる`, made.length);
      if (made.length !== 1) return;
      known.add(made[0].seriesInstanceUid);
      const dir = path.join(OUT_DIR, label);
      fs.mkdirSync(dir, { recursive: true });
      const base = `http://127.0.0.1:${http}/api/studies/${ph.studyUid}/series/${made[0].seriesInstanceUid}`;
      const list = (await (await fetch(`${base}/instances`)).json()) as Array<{ sopInstanceUid: string }>;
      for (const [n, i] of list.entries()) fs.writeFileSync(path.join(dir, `${n}.dcm`), Buffer.from(await (await fetch(`${base}/instances/${i.sopInstanceUid}/file`)).arrayBuffer()));
      const run = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "verify-box-output.py"), truthPath, dir, center.join(","), size.join(","), String(spacing)], { encoding: "utf8" });
      if (run.status !== 0) return check(false, `${label}: 照合が動く`, run.stderr);
      for (const [name, ok, detail] of (JSON.parse(run.stdout) as { checks: Array<[string, boolean, string]> }).checks) check(ok, `${label}: ${name}`, detail);
    };
    const values = async (page: Page, key: "center" | "size") => Promise.all([0, 1, 2].map((i) => page.getByTestId(`resample-box-${key}-${i}`).inputValue()));
    const saveDialog = async (page: Page) => {
      await page.getByTestId("resample-save").click();
      await page.getByTestId("resample-message").filter({ hasText: /\d/ }).waitFor({ timeout: 120_000 });
    };

    // ── 2D ──
    const v2 = await driver.waitForNewPage(() => home.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v2.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v2.waitForTimeout(2_000);
    const openDialog = async () => {
      await v2.getByTestId("viewer2d-menu-image").click();
      await v2.getByTestId("menu-resample").click();
      await v2.getByTestId("resample-source").filter({ hasText: "×" }).waitFor({ timeout: 60_000 });
    };
    await openDialog();
    check(await v2.getByTestId("resample-range-all").isChecked(), "既定は全体");
    await v2.getByTestId("resample-range-box").check();
    check(await v2.getByTestId("resample-roi-center").isDisabled(), "ROI が無ければ中心のボタンは押せない");
    const center = await values(v2, "center");
    for (const [i, n] of ["12", "10", "20"].entries()) await v2.getByTestId(`resample-box-size-${i}`).fill(n);
    await v2.getByTestId("resample-iso").fill("0.5");
    const out = (await v2.getByTestId("resample-output").textContent()) ?? "";
    check(/24×20×40/.test(out), "出力の点数がその場で出る（24×20×40）", out);
    await v2.screenshot({ path: path.join(OUT_DIR, "1-dialog-2d.png") });
    await saveDialog(v2);
    await verify("2d", center, ["12", "10", "20"], 0.5);
    await v2.getByTestId("resample-close").click();

    // 矩形 ROI を描く（描いた直後は選択されている）→ 中心を使う
    await v2.getByTestId("viewer2d-menu-roi").click();
    await v2.getByRole("button", { name: /矩形 ROI|Rectangle ROI/ }).first().click();
    const c = (await v2.locator('[data-testid="viewer2d-canvas-host"] canvas').first().boundingBox())!;
    await v2.mouse.move(c.x + c.width * 0.42, c.y + c.height * 0.42);
    await v2.mouse.down();
    await v2.mouse.move(c.x + c.width * 0.55, c.y + c.height * 0.52, { steps: 8 });
    await v2.mouse.up();
    await v2.waitForTimeout(1_500);
    await openDialog();
    await v2.getByTestId("resample-range-box").check();
    check(await v2.getByTestId("resample-roi-center").isEnabled(), "★ ROI を選んでいれば中心のボタンが押せる");
    await v2.getByTestId("resample-roi-center").click();
    const roi = await values(v2, "center");
    const slice = (Number(roi[2]) - truth.origin[2]) / 2.5;
    check(Math.abs(slice - Math.round(slice)) < 1e-3 && JSON.stringify(roi) !== JSON.stringify(center), "★ ROI の中心（載っているスライスの位置）が中心欄に入る", { roi, slice });
    await v2.getByTestId("resample-close").click();
    await v2.close();

    // ── 3D ──
    // 保存で一覧が読み直されるので、検索し直して選ぶ。
    await home.getByTestId("search-submit-button").click();
    await home.locator('[data-testid^="study-row-"]').first().click({ timeout: 20_000 });
    // 一覧には切り出したシリーズも並ぶので、元のシリーズ名の行を選ぶ。
    await home.locator('[data-testid^="series-row-"]').filter({ hasNotText: "Cropped" }).first().click({ timeout: 20_000 });
    const v3 = await driver.waitForNewPage(() => home.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
    v3.on("pageerror", (e) => console.log(`  [pageerror] ${String(e).slice(0, 200)}`));
    await v3.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
    await v3.waitForTimeout(6_000);
    await v3.screenshot({ path: path.join(OUT_DIR, "3d-before.png") });
    await v3.getByTestId("viewer3d-clip-toggle").click();
    for (const [i, n] of ["16", "14", "25"].entries()) {
      await v3.getByTestId(`viewer3d-clipbox-size-${i}`).fill(n);
      await v3.getByTestId(`viewer3d-clipbox-size-${i}`).press("Enter");
    }
    const panel = await Promise.all([0, 1, 2].map((i) => v3.getByTestId(`viewer3d-clipbox-center-${i}`).inputValue()));
    await v3.waitForTimeout(1500);
    await v3.screenshot({ path: path.join(OUT_DIR, "3d-box.png") });
    await v3.getByTestId("viewer3d-clipbox-save").click();
    await v3.getByTestId("resample-source").filter({ hasText: "×" }).waitFor({ timeout: 60_000 });
    check(await v3.getByTestId("resample-range-box").isChecked(), "3D から開くと範囲は箱");
    const fromBox = await values(v3, "center");
    const sizes = await values(v3, "size");
    check(sizes.join(",") === "16,14,25" && fromBox.every((x, i) => Math.abs(Number(x) - Number(panel[i])) <= 0.06), "★ 3D の箱の値がそのまま入る", { panel, fromBox, sizes });
    await v3.getByTestId("resample-iso").fill("1");
    await v3.screenshot({ path: path.join(OUT_DIR, "2-dialog-3d.png") });
    await saveDialog(v3);
    await verify("3d", fromBox, sizes, 1);

    // 全体の箱を元の間隔で切り出すと、点数は元と同じ（1 ボクセルも欠けない）。
    await v3.getByTestId("resample-close").click();
    await v3.getByTestId("viewer3d-clipbox-reset").click();
    await v3.getByTestId("viewer3d-clipbox-save").click();
    await v3.getByTestId("resample-source").filter({ hasText: "×" }).waitFor({ timeout: 60_000 });
    await v3.locator('input[type="radio"]').last().check();
    const whole = (await v3.getByTestId("resample-output").textContent()) ?? "";
    check(/64×48×40/.test(whole), "★ 全体の箱を元の間隔で切り出す点数は元と同じ（64×48×40）", whole);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exit(1);
}

await main();
