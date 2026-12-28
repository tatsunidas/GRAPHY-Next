/*
 * 窓の出自・値と重ならない窓・余白の画素の確認（実アプリ＋合成 DICOM）。
 *   - 値と重ならない DICOM の窓・潰れる RescaleSlope は、値から求めた窓になり、理由が出る。一部でも重なる窓は変えない。
 *   - 窓の出自（DICOM・自動・手動）が状態バー・画像情報・3D・MPR に出る。手で決めた窓はスライス送りで変わらず、3D へ渡る。
 *   - コントラスト調整の［リセット］は窓と出自を開いたときに戻し、複数のタイルは各自の窓に戻る。
 *   - 余白を宣言する画像の自動の窓は余白を数えない。ROI 統計は値を変えず画素数を出し、設定で除ける。
 *
 * 実行:  cd automator && npx tsx src/spike/windowSourceCheck.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "window-source");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const { check, summary } = createChecker();

type Range = { lower: number; upper: number };

const LEVELS = `(() => {
  const c = [...document.querySelectorAll("canvas")].filter((c) => c.width > 200 && c.height > 200).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const off = document.createElement("canvas");
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext("2d");
  ctx.drawImage(c, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const side = Math.min(c.width, c.height);
  const seen = new Set();
  for (let x = c.width / 2 - side * 0.4; x < c.width / 2 + side * 0.4; x++) seen.add(d[(Math.floor(c.height / 2) * c.width + Math.floor(x)) * 4]);
  return seen.size;
})()`;

async function state(v: Page): Promise<{ origin: string; reason: string; label: string; title: string; wl: string; range: Range; levels: number }> {
  const chip = v.getByTestId("status-wl-origin").first();
  await chip.waitFor({ state: "visible", timeout: 20_000 });
  return {
    origin: (await chip.getAttribute("data-origin")) ?? "",
    reason: (await chip.getAttribute("data-reason")) ?? "",
    label: ((await chip.textContent()) ?? "").trim(),
    title: (await chip.getAttribute("title")) ?? "",
    wl: ((await v.getByTestId("status-wl").first().textContent()) ?? "").trim(),
    range: (await v.evaluate(`window.__graphyDebug.getImagePixelRange()[0].voiRange`)) as Range,
    levels: (await v.evaluate(LEVELS)) as number,
  };
}

async function canvasCenter(v: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  const b = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height };
}

async function drag(v: Page, dx: number, dy: number, from: [number, number] = [0, 0]): Promise<void> {
  const c = await canvasCenter(v);
  await v.mouse.move(c.x + from[0], c.y + from[1]);
  await v.mouse.down();
  await v.waitForTimeout(400);
  await v.mouse.move(c.x + from[0] + dx, c.y + from[1] + dy, { steps: 6 });
  await v.waitForTimeout(150);
  await v.mouse.up();
  await v.waitForTimeout(800);
}

async function scroll(v: Page): Promise<void> {
  const c = await canvasCenter(v);
  await v.mouse.move(c.x, c.y);
  await v.mouse.wheel(0, 100);
  await v.waitForTimeout(1500);
}

const near = (a: Range, b: Range, tol = 1e-6) => Math.abs(a.lower - b.lower) <= tol && Math.abs(a.upper - b.upper) <= tol;

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "windowSourceSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    await resetDb(driver.ports.http);
    // 設定は DB を消しても残るので、前回の実行の値を戻してから始める
    const exclude = (v: string) => fetch(`http://127.0.0.1:${driver.ports.http}/api/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "roi.excludePadding": v }) });
    check((await exclude("false")).ok, "余白を除く設定を切った状態から始める");
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 28 && imp.failed === 0, "合成データ 28 枚を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
    const row = (name: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `WS-${name.toUpperCase()}-END` }).first();
    const select = async (name: string) => {
      await row(name === "miss" ? "partial" : "miss").click();
      await row(name).click();
      await page.waitForTimeout(800);
    };
    const open = async (name: string): Promise<Page> => {
      await select(name);
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
      await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
      await v.waitForTimeout(3_500);
      return v;
    };
    const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const only = process.env.ONLY?.split(",");
    const run = async (name: string, body: (v: Page) => Promise<void>) => {
      if (only && !only.includes(name)) return;
      console.log(`\n[${name}]`);
      let v: Page | null = null;
      try {
        v = await open(name);
        await body(v);
      } catch (e) {
        check(false, `${name}: 検査が最後まで動いた`, String(e));
      } finally {
        await v?.close().catch(() => undefined);
      }
    };

    await run("miss", async (v) => {
      const first = await state(v);
      await shot(v, "miss-1-open");
      check(first.origin === "computed" && first.reason === "no-overlap", "重ならない窓: 値から求めた窓になり、理由が出る", first);
      check(first.range.lower < -900 && first.range.upper > 900 && first.levels > 30, "重ならない窓: 値の全体に階調が出る", first);
      check(first.title.includes("2000") && first.title.includes("-1000"), "重ならない窓: 使わなかった窓と値の範囲が分かる", first.title);
      await v.getByTestId("viewer-info-toggle").first().click();
      await v.waitForTimeout(500);
      await shot(v, "miss-2-info");
      check((await v.getByText("窓の出自").count()) > 0, "画像情報にも出自が出る");
      await v.getByTestId("viewer-info-toggle").first().click();
      await drag(v, 60, 30);
      const dragged = await state(v);
      check(dragged.origin === "user" && dragged.label === "手動" && !near(dragged.range, first.range), "ドラッグすると手動になる", dragged);
      await scroll(v);
      const scrolled = await state(v);
      check(scrolled.origin === "user" && near(scrolled.range, dragged.range), "スライスを送っても手動の窓は変わらない", scrolled);
      await v.getByTestId("toolbar-wl-preset").selectOption("__default__");
      await v.waitForTimeout(800);
      const reset = await state(v);
      await shot(v, "miss-3-reset");
      check(reset.reason === "no-overlap" && near(reset.range, first.range), "「既定」は求め直した窓へ戻る（真っ白へは戻らない）", reset);

      // 手で決めた窓は 3D の初期の窓になる
      await drag(v, 60, 30);
      const user = await state(v);
      const three = await driver.waitForNewPage(async () => {
        await v.getByTestId("viewer2d-menu-view").click();
        await v.getByRole("button", { name: /3D Viewer/ }).first().click();
      }, (url) => url.includes("viewer3d"));
      const origin = three.getByTestId("viewer3d-wl-origin");
      await origin.waitFor({ state: "visible", timeout: 120_000 });
      await three.waitForTimeout(3_000);
      await three.screenshot({ path: path.join(OUT_DIR, "miss-4-3d.png") });
      check((await origin.getAttribute("data-origin")) === "user", "3D: 2D で手で決めた窓を引き継ぎ、手動と出る", [await origin.textContent(), user.wl]);
      await three.close();
    });

    for (const name of ["partial", "later"]) {
      await run(name, async (v) => {
        const a = await state(v);
        check(a.origin === "header" && a.reason === "" && near(a.range, { lower: -160, upper: 240 }), `${name}: 一部でも重なる DICOM の窓は変えない`, a);
        await scroll(v);
        const b = await state(v);
        await shot(v, name);
        check(b.origin === "header" && near(b.range, a.range), `${name}: スライスを送っても DICOM の窓`, b);
      });
    }

    await run("tiny", async (v) => {
      const s = await state(v);
      await shot(v, "tiny");
      check(s.reason === "collapsed" && s.levels > 30, "傾き 1e-12: 値から求めた窓で階調が出て、理由が出る", s);
    });

    await run("padwin", async (v) => {
      const s = await state(v);
      await shot(v, "padwin");
      check(s.origin === "header" && near(s.range, { lower: 0, upper: 1000 }), "余白あり・DICOM の窓あり: 窓は変えない", s);
    });

    await run("nopad", async (v) => {
      const s = await state(v);
      await shot(v, "nopad");
      check(s.range.lower <= -1900, "対照（余白の宣言なし）: 開いた直後の窓は負の値まで含む", s);
    });

    const roiLines = (v: Page) =>
      v.evaluate(`[...document.querySelectorAll('[data-testid="series-viewer-root"] svg text')].flatMap((t) => { const s = [...t.querySelectorAll("tspan")]; return (s.length ? s : [t]).map((x) => x.textContent.trim()); }).filter(Boolean)`) as Promise<string[]>;
    const drawRoi = async (v: Page) => {
      await v.getByTestId("viewer2d-menu-roi").click();
      await v.getByRole("button", { name: /矩形 ROI/ }).first().click();
      await v.waitForTimeout(400);
      const c = await canvasCenter(v);
      const side = Math.min(c.w, c.h);
      await drag(v, side * 0.8, side * 0.4, [-side * 0.4, -side * 0.2]);
      await v.waitForTimeout(1500);
    };
    const mean = (lines: string[]) => lines.find((l) => l.startsWith("平均"));
    let includedMean = "";

    await run("pad", async (v) => {
      const s = await state(v);
      await shot(v, "pad-1-open");
      check(s.origin === "computed" && s.range.lower >= -1 && s.range.upper <= 1001, "余白あり: 開いた直後の窓は余白を数えない", s);
      await drag(v, 60, 30);
      await v.getByTestId("toolbar-wl-preset").selectOption("__default__");
      await v.waitForTimeout(800);
      const reset = await state(v);
      check(reset.origin === "computed" && near(reset.range, s.range), "余白あり: 「既定」は開いたときの窓へ戻る", reset);
      await drawRoi(v);
      const lines = await roiLines(v);
      await shot(v, "pad-2-roi");
      includedMean = mean(lines) ?? "";
      check(lines.some((l) => /余白 \d+ 画素を含む/.test(l)), "ROI: 余白の画素数が出る", lines);
      check(includedMean.includes("-"), "ROI: 既定は値を変えない（余白込みの負の平均）", includedMean);
    });

    // コントラスト調整の［リセット］。出自も開いたときに戻り、複数のタイルは各自の窓に戻る
    const dialogSet = async (v: Page, wl: string, ww: string) => {
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-wl-adjust").click();
      const dialog = v.getByTestId("wl-adjust-dialog");
      const inputs = dialog.locator("input:not([type=range])");
      await inputs.nth(0).fill(wl);
      await inputs.nth(1).fill(ww);
      await inputs.nth(1).press("Enter");
      await v.waitForTimeout(800);
      return { dialog, inputs };
    };
    for (const name of ["partial", "miss"]) {
      if (only && !only.includes("dialog")) break;
      console.log(`\n[dialog ${name}]`);
      let v: Page | null = null;
      try {
        v = await open(name);
        const first = await state(v);
        const { dialog, inputs } = await dialogSet(v, "100", "50");
        const set = await state(v);
        check(set.origin === "user" && !near(set.range, first.range), `${name}: 欄で決めると手動になる`, set);
        await dialog.getByRole("button", { name: "リセット" }).click();
        await v.waitForTimeout(800);
        const reset = await state(v);
        await shot(v, `dialog-${name}-reset`);
        check(near(reset.range, first.range), `${name}: ［リセット］で開いたときの窓に戻る`, [reset.range, first.range]);
        check(reset.origin === first.origin && reset.reason === first.reason, `${name}: ［リセット］で出自も開いたときに戻る`, [reset.label, first.label]);
        const shown = [await inputs.nth(0).inputValue(), await inputs.nth(1).inputValue()];
        check(shown[0] !== "100" && shown[1] !== "50", `${name}: 欄も戻った値になる`, shown);
      } catch (e) {
        check(false, `dialog ${name}: 検査が最後まで動いた`, String(e));
      } finally {
        await v?.close().catch(() => undefined);
      }
    }
    if (!only || only.includes("dialog")) {
      console.log("\n[dialog 2 タイル]");
      let v: Page | null = null;
      try {
        v = await open("partial");
        await v.locator("*").filter({ hasText: "WS-PADWIN-END" }).filter({ has: v.getByTestId("series-toggle") }).last().getByTestId("series-toggle").first().click();
        await v.waitForFunction(() => document.querySelectorAll("[data-tile-id]").length === 2, null, { timeout: 20_000 });
        await v.waitForTimeout(3_000);
        const ranges = async () => (await v!.evaluate(`window.__graphyDebug.getImagePixelRange().map((r) => r.voiRange)`)) as Range[];
        const origins = () => v!.getByTestId("status-wl-origin").evaluateAll((els) => els.map((e) => e.getAttribute("data-origin")));
        const first = await ranges();
        const firstOrigins = await origins();
        check(first.length === 2 && !near(first[0], first[1]), "2 タイルの開いたときの窓は違う", first);
        const tiles = v.locator("[data-tile-id]");
        for (const i of [0, 1]) {
          const box = (await tiles.nth(i).boundingBox())!;
          await v.keyboard.down("Shift");
          await v.mouse.click(box.x + box.width * 0.55, box.y + 14);
          await v.keyboard.up("Shift");
          await v.waitForTimeout(300);
        }
        const { dialog } = await dialogSet(v, "100", "50");
        const set = await ranges();
        check(near(set[0], set[1]) && !near(set[0], first[0]), "選んだ 2 タイルに同じ窓が当たる", set);
        await dialog.getByRole("button", { name: "リセット" }).click();
        await v.waitForTimeout(800);
        const reset = await ranges();
        await shot(v, "dialog-2tiles-reset");
        check(near(reset[0], first[0]) && near(reset[1], first[1]), "2 タイル: ［リセット］で各自の窓に戻る", [reset, first]);
        check(String(await origins()) === String(firstOrigins), "2 タイル: 出自も戻る", [await origins(), firstOrigins]);
      } catch (e) {
        check(false, "dialog 2 タイル: 検査が最後まで動いた", String(e));
      } finally {
        await v?.close().catch(() => undefined);
      }
    }

    // 3D と MPR（余白の自動窓・出自）
    if (!only || only.includes("mpr")) {
      console.log("\n[mpr]");
      try {
        await select("miss");
        const mpr = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
        const chip = mpr.getByTestId("mpr-wl-origin");
        await chip.waitFor({ state: "visible", timeout: 120_000 });
        await mpr.waitForTimeout(3_000);
        const slabs = async () => (await mpr.evaluate(`window.__graphyDebug.getMprSlabStateForTest()`)) as { voiLower: number; voiUpper: number }[];
        const a = await slabs();
        await mpr.screenshot({ path: path.join(OUT_DIR, "mpr-miss.png") });
        check((await chip.getAttribute("data-reason")) === "no-overlap" && a.every((s) => s.voiLower < -900 && s.voiUpper > 900), "MPR: 重ならない窓は値から求め直す", a);
        const box = (await mpr.locator("canvas").first().boundingBox())!;
        await mpr.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await mpr.mouse.down({ button: "right" });
        await mpr.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 30, { steps: 6 });
        await mpr.mouse.up({ button: "right" });
        await mpr.waitForTimeout(800);
        check((await chip.getAttribute("data-origin")) === "user", "MPR: 右ドラッグで手動になる", await slabs());
        await mpr.locator("select").first().selectOption("default");
        await mpr.waitForTimeout(800);
        const c = await slabs();
        check((await chip.getAttribute("data-reason")) === "no-overlap" && Math.abs(c[0].voiLower - a[0].voiLower) < 1e-6, "MPR: 「既定」は求め直した窓へ戻る", c);
        await mpr.close();
      } catch (e) {
        check(false, "mpr: 検査が最後まで動いた", String(e));
      }
    }

    // 設定を画面で入れて、余白を除く
    console.log("\n[setting]");
    try {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-settings").click();
      await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
      await page.getByTestId("settings-cat-viewer").click();
      const box = page.getByTestId("settings-dialog").locator('xpath=.//*[normalize-space(text())="ROI の統計から余白の画素を除く"]/following::input[@type="checkbox"][1]');
      await box.scrollIntoViewIfNeeded();
      await box.check();
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(OUT_DIR, "setting.png") });
      check(await box.isChecked(), "設定「ROI の統計から余白の画素を除く」を入れられる");
      await page.getByTestId("dialog-close-button").click();
    } catch (e) {
      check(false, "setting: 操作できた", String(e));
    }
    await run("pad", async (v) => {
      let lines = await roiLines(v);
      if (!lines.length) {
        await drawRoi(v);
        lines = await roiLines(v);
      }
      await shot(v, "pad-3-roi-excluded");
      check(lines.some((l) => /余白 \d+ 画素を除いた/.test(l)), "ROI（除く設定）: 除いた画素数が出る", lines);
      check(!!mean(lines) && !mean(lines)!.includes("-"), "ROI（除く設定）: 平均から余白が外れる", [includedMean, mean(lines)]);
    });
  } finally {
    await driver.stop().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(summary() === 0 ? 0 : 1))
  .catch((e) => {
    console.error(e);
    process.exit(2);
  });
