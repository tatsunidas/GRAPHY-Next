/*
 * 切り抜きの箱の保存・目印を囲む・縁の帯の自動クロップ・数値のコピーの実機検証スパイク（合成 CT・患者情報なし）。
 *
 * 実行:  cd automator && npx tsx src/spike/savedBoxCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "saved-box");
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

/** 斜位の合成 CT の縁（列の先頭 10・行の先頭 6・スライスの先頭 5）を一定値で塗った別の患者を作る。 */
const PAD = `
import pathlib, sys, pydicom
from pydicom.uid import generate_uid
src, dst = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
dst.mkdir(parents=True)
study, series = generate_uid(), generate_uid()
files = [pydicom.dcmread(f) for f in src.glob("*.dcm")]
n = lambda d: [float(v) for v in d.ImageOrientationPatient]
def z(d):
    o = n(d); normal = (o[1]*o[5]-o[2]*o[4], o[2]*o[3]-o[0]*o[5], o[0]*o[4]-o[1]*o[3])
    return sum(a*float(b) for a, b in zip(normal, d.ImagePositionPatient))
for k, d in enumerate(sorted(files, key=z)):
    a = d.pixel_array.copy()
    a[:, :10] = 0
    a[:6, :] = 0
    if k < 5:
        a[:] = 0
    d.PixelData = a.tobytes()
    d.PatientID = d.PatientName = "BOX-PADDED"
    d.StudyInstanceUID, d.SeriesInstanceUID = study, series
    d.SOPInstanceUID = d.file_meta.MediaStorageSOPInstanceUID = generate_uid()
    d.save_as(dst / f"{k}.dcm")
`;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(py, [path.join(AUTOMATOR_ROOT, "scripts", "make-regrid-phantom.py"), PHANTOM_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(gen.stderr);
  const pad = spawnSync(py, ["-c", PAD, path.join(PHANTOM_DIR, "oblique"), path.join(PHANTOM_DIR, "padded")], { encoding: "utf8" });
  if (pad.status !== 0) throw new Error(pad.stderr);

  const driver = new DesktopDriver();
  await driver.start();
  try {
    const home = driver.page;
    const http = driver.ports.http;
    await resetDb(http);
    await importPaths(http, [path.join(PHANTOM_DIR, "padded"), path.join(PHANTOM_DIR, "oblique")]);
    await home.reload({ waitUntil: "domcontentloaded" });
    await home.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(home);
    await home.getByTestId("search-allperiod-chip").click();
    const openHomeSeries = async (patient: string) => {
      await home.getByTestId("search-submit-button").click();
      await home.locator('[data-testid^="study-row-"]').filter({ hasText: patient }).first().click({ timeout: 20_000 });
      await home.locator('[data-testid^="series-row-"]').first().click({ timeout: 20_000 });
    };
    const open3d = async () => {
      const v3 = await driver.waitForNewPage(() => home.locator('button[title="3D Viewer"]').click(), (u) => u.includes("viewer3d"));
      v3.on("pageerror", (e) => console.log(`  [pageerror] ${String(e).slice(0, 200)}`));
      await v3.locator('[data-testid="viewer3d-mode-slab"]').waitFor({ timeout: 180_000 });
      await v3.waitForTimeout(6_000);
      await v3.getByTestId("viewer3d-clip-toggle").click();
      await v3.getByTestId(`viewer3d-clipbox-size-${0}`).waitFor();
      return v3;
    };
    const values = (v3: Page, key: "center" | "size") => Promise.all([0, 1, 2].map((i) => v3.getByTestId(`viewer3d-clipbox-${key}-${i}`).inputValue()));
    const type = async (v3: Page, id: string, value: string) => {
      await v3.getByTestId(`viewer3d-clipbox-${id}`).fill(value);
      await v3.getByTestId(`viewer3d-clipbox-${id}`).press("Enter");
    };
    const click = (v3: Page, id: string) => v3.getByTestId(`viewer3d-clipbox-${id}`).click();
    const message = async (v3: Page) => {
      const m = v3.getByTestId("viewer3d-clipbox-message");
      return (await m.count()) ? ((await m.textContent()) ?? "") : "";
    };

    // ── 自動クロップ（正例: 帯のある画像／負例: 帯の無い画像） ──
    await openHomeSeries("BOX-PADDED");
    let v3 = await open3d();
    check((await values(v3, "size")).join(",") === "44.8,38.4,100.0", "初めは全体の大きさ", await values(v3, "size"));
    await click(v3, "auto");
    check((await values(v3, "size")).join(",") === "37.8,33.6,87.5", "★ 自動クロップは帯だけを落とす（10・6・5 ボクセル）", await values(v3, "size"));
    check((await message(v3)) === "", "帯を落としたときは注意を出さない", await message(v3));
    await v3.screenshot({ path: path.join(OUT_DIR, "1-auto-crop.png") });
    await click(v3, "save");
    await v3.getByTestId("resample-source").filter({ hasText: "×" }).waitFor({ timeout: 60_000 });
    await v3.getByTestId("resample-auto-crop").click();
    const dlg = await Promise.all([0, 1, 2].map((i) => v3.getByTestId(`resample-box-size-${i}`).inputValue()));
    check(dlg.join(",") === "37.8,33.6,87.5", "★ 保存の窓の自動クロップも同じ", dlg);
    await v3.getByTestId("resample-close").click();
    await v3.close();

    await openHomeSeries("REGRID-OBLIQUE");
    v3 = await open3d();
    await click(v3, "auto");
    check((await values(v3, "size")).join(",") === "44.8,38.4,100.0" && /帯は見つからない|No constant border/.test(await message(v3)), "【負例】帯の無い画像は全体のまま、理由を出す", [await values(v3, "size"), await message(v3)]);

    // ── コピー・貼り付け ──
    await type(v3, "size-0", "16");
    await type(v3, "size-1", "14");
    await type(v3, "size-2", "25");
    const made = [await values(v3, "center"), await values(v3, "size")].join("|");
    await click(v3, "copy");
    await v3.waitForTimeout(500);
    check(/コピーしました|copied/.test(await message(v3)), "コピーできる", await message(v3));
    await click(v3, "reset");
    await click(v3, "paste");
    await v3.waitForTimeout(500);
    check([await values(v3, "center"), await values(v3, "size")].join("|") === made, "★ 貼り付けで同じ箱に戻る", [made, await values(v3, "size"), await message(v3)]);

    // ── 保存して、窓を閉じて開き直す ──
    await v3.getByTestId("viewer3d-clipbox-name").fill("内耳 右");
    await click(v3, "store");
    await v3.waitForTimeout(2_000);
    check((await message(v3)) === "" && (await v3.getByTestId("viewer3d-clipbox-list").locator("option").count()) === 2, "★ 保存した箱が一覧に出る", await message(v3));
    await v3.screenshot({ path: path.join(OUT_DIR, "2-saved.png") });
    await v3.close();
    v3 = await open3d();
    const list = v3.getByTestId("viewer3d-clipbox-list");
    await list.locator("option").nth(1).waitFor({ state: "attached", timeout: 20_000 });
    await list.selectOption({ label: "内耳 右" });
    await click(v3, "recall");
    check([await values(v3, "center"), await values(v3, "size")].join("|") === made, "★ 開き直して呼び出すと同じ箱", [made, await values(v3, "center"), await values(v3, "size")]);

    // 別の患者には出ない
    await v3.close();
    await openHomeSeries("BOX-PADDED");
    v3 = await open3d();
    await v3.waitForTimeout(2_000);
    check((await v3.getByTestId("viewer3d-clipbox-list").locator("option").count()) === 1, "【負例】別の患者の画像には、その箱は出ない");
    await v3.close();

    // 削除
    await openHomeSeries("REGRID-OBLIQUE");
    v3 = await open3d();
    await v3.getByTestId("viewer3d-clipbox-list").locator("option").nth(1).waitFor({ state: "attached", timeout: 20_000 });
    await v3.getByTestId("viewer3d-clipbox-list").selectOption({ label: "内耳 右" });
    await click(v3, "delete");
    await v3.waitForTimeout(2_000);
    await v3.close();
    v3 = await open3d();
    await v3.waitForTimeout(3_000);
    check((await v3.getByTestId("viewer3d-clipbox-list").locator("option").count()) === 1, "★ 削除した箱は、開き直しても戻らない");
    await v3.close();

    // ── 目印を囲む（目印の持ち主は 2D の窓） ──
    const v2 = await driver.waitForNewPage(() => home.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v2.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v2.waitForTimeout(2_000);
    await home.bringToFront();
    v3 = await open3d();
    await v3.waitForTimeout(2_000);
    check(await v3.getByTestId("viewer3d-clipbox-surround").isDisabled(), "【負例】目印が無ければ囲めない");
    await v3.getByTestId("viewer3d-point-toggle").click();
    const area = (await v3.getByTestId("viewer3d-points").boundingBox())!;
    for (const [fx, fy] of [[0.47, 0.47], [0.54, 0.53]]) {
      await v3.mouse.click(area.x + area.width * fx, area.y + area.height * fy);
      await v3.waitForTimeout(3_000);
    }
    const marks = await v3.getByTestId("viewer3d-point-delete").count();
    check(marks === 2, "目印を 2 個置けた", marks);
    await v3.getByTestId("viewer3d-point-toggle").click();
    await click(v3, "surround");
    const tight = (await values(v3, "size")).map(Number);
    check(tight.every((s, a) => s > 0 && s < [44.8, 38.4, 100][a]), "★ 目印を囲む箱になる（全体より小さい）", [tight, await message(v3)]);
    await v3.getByTestId("viewer3d-clipbox-margin").fill("2");
    await click(v3, "surround");
    const wide = (await values(v3, "size")).map(Number);
    check(wide.every((s, a) => s > tight[a]), "★ 余白を足すと各向きが大きくなる", { tight, wide });
    await v3.screenshot({ path: path.join(OUT_DIR, "3-surround.png") });
  } finally {
    await driver.stop().catch(() => undefined);
  }
  console.log(`\n合格 ${passed} / 失敗 ${failures.length}`);
  for (const f of failures) console.log(` - ${f}`);
  console.log(`出力: ${OUT_DIR}`);
  if (failures.length > 0) process.exit(1);
}

await main();
