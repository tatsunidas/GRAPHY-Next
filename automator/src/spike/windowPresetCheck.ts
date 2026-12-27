/*
 * W/L プリセット（モダリティ別・F2〜F8）、DICOM の窓の一覧、「範囲から自動」、PET の既定の色の確認
 * （実アプリ＋合成 DICOM）。値はタイルの状態欄の W/L と、canvas の画素で読む。
 *
 * 実行:  cd automator && npx tsx src/spike/windowPresetCheck.ts
 *   LOCALE=en  英語の画面で動かす（既定 ja）
 * Linux では、X の実キー（xdotool）で、Electron と Chromium が F キーを先に処理するかも測る。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const LOCALE = process.env.LOCALE === "en" ? "en" : "ja";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", LOCALE === "en" ? "wl-preset-en" : "wl-preset");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const { check, summary } = createChecker();

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "windowPresetSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);

  let driver = new DesktopDriver();
  const api = () => `http://127.0.0.1:${driver.ports.http}/api/settings`;
  const setting = async (key: string) => ((await (await fetch(api())).json()) as Record<string, string>)[key];
  const saved = async () => JSON.parse((await setting("viewer.wlPresets")) || "[]") as Record<string, unknown>[];
  const putSetting = async (key: string, value: string) => {
    const res = await fetch(api(), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ [key]: value }) });
    if (!res.ok) throw new Error(`設定を書けません: HTTP ${res.status}`);
  };

  const step = async (name: string, body: () => Promise<void>) => {
    console.log(`\n[${name}]`);
    try {
      await body();
    } catch (e) {
      check(false, `${name}: 検査が最後まで動いた`, String((e as Error).stack ?? e).slice(0, 900));
      for (const [i, w] of driver.app.windows().entries()) await w.screenshot({ path: path.join(OUT_DIR, `fail-${name}-${i}.png`) }).catch(() => undefined);
    }
  };

  const openStudy = async () => {
    const page = driver.page;
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator('[data-testid^="study-row-"]').first().click();
  };
  const open2d = async (name: string): Promise<Page> => {
    const page = driver.page;
    for (const w of driver.app.windows()) if (w.url().includes("2dviewer")) await w.close();
    const row = (n: string) => page.locator('[data-testid^="series-row-"]').filter({ hasText: `WLP-${n}-END` }).first();
    await row(name === "CT" ? "MR" : "CT").click();
    await row(name).click();
    await page.waitForTimeout(800);
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    v.on("dialog", (d) => void d.accept());
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(3_000);
    return v;
  };
  const addTile = async (v: Page, name: string) => {
    const item = v.locator("div[draggable=true]").filter({ hasText: `WLP-${name}-END` }).last();
    await item.getByRole("button", { name: "＋" }).or(item.getByRole("button", { name: "+" })).first().click();
    await v.waitForTimeout(4_000);
  };

  const tile = (v: Page, i: number) => v.locator("[data-tile-id]").nth(i);
  const wl = async (v: Page, i = 0) => ((await tile(v, i).getByTestId("status-wl").textContent()) ?? "").replace(/^[^0-9−-]*/, "");
  const expectWl = async (v: Page, want: string, label: string, i = 0) => {
    await v.waitForTimeout(600);
    const got = await wl(v, i);
    check(got === want, `${label}: W/L ${want}`, got);
  };
  const box = async (v: Page, i = 0) => (await tile(v, i).getByTestId("viewer2d-canvas-host").boundingBox())!;
  const hover = async (v: Page, i: number) => {
    const b = await box(v, i);
    await v.mouse.move(b.x + b.width / 2, b.y + b.height * 0.7);
    await v.waitForTimeout(200);
  };
  const clickTile = async (v: Page, i: number) => {
    const b = await box(v, i);
    await v.mouse.click(b.x + b.width * 0.75, b.y + b.height * 0.75);
    await v.waitForTimeout(500);
  };
  const toasts = async (v: Page) => (await v.locator("body").innerText());
  const shot = (v: Page, name: string) => v.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
  const submenu = (v: Page, id: string) => v.getByTestId("viewer2d-menu-wl-preset").getByTestId(id);
  const presetMenu = async (v: Page) => {
    await v.getByTestId("viewer2d-menu-image").click();
    await v.getByTestId("viewer2d-menu-wl-preset").click();
    await submenu(v, "wl-preset-default").waitFor({ state: "visible" });
  };
  const menuIds = async (v: Page) => {
    await presetMenu(v);
    const ids = await v.getByTestId("viewer2d-menu-wl-preset").locator('[data-testid^="wl-preset-"], [data-testid^="wl-dicom-"]').evaluateAll((l) => l.map((e) => e.getAttribute("data-testid")!));
    await v.keyboard.press("Escape");
    await v.mouse.click(5, 300);
    return ids.filter((id) => id !== "wl-preset-default");
  };
  const pickMenu = async (v: Page, id: string) => {
    await presetMenu(v);
    await submenu(v, id).click();
    await v.waitForTimeout(600);
  };
  const openEditor = async (v: Page) => {
    await presetMenu(v);
    await v.getByTestId("menu-wl-preset-edit").click();
    await v.getByTestId("wl-preset-dialog").waitFor({ state: "visible" });
  };
  const newPreset = async (v: Page, name: string, modality: string, c: string, w: string, fkey: string) => {
    await v.getByTestId("wl-preset-new").click();
    await v.getByTestId("wl-preset-name").fill(name);
    await v.getByTestId("wl-preset-form-modality").selectOption(modality);
    await v.getByTestId("wl-preset-wl").fill(c);
    await v.getByTestId("wl-preset-ww").fill(w);
    await v.getByTestId("wl-preset-fkey").selectOption(fkey);
    await v.getByTestId("wl-preset-save").click();
    await v.waitForTimeout(600);
  };
  /** F キーを押し、アプリがブラウザの既定動作を止めたかを返す。 */
  const press = async (v: Page, key: string) => {
    await v.evaluate("window.__prevented = null; window.addEventListener('keydown', (e) => { window.__prevented = e.defaultPrevented; }, { once: true })");
    await v.keyboard.press(key);
    await v.waitForTimeout(500);
    return (await v.evaluate("window.__prevented")) as boolean | null;
  };
  /** canvas の中央寄り下側の 1 画素が、色つき（R・G・B が揃わない）か。 */
  const colored = async (v: Page, selector: string) =>
    (await v.evaluate(`(() => {
      const c = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((c) => c.width > 100 && c.height > 100)[0];
      const off = document.createElement("canvas");
      off.width = c.width; off.height = c.height;
      const ctx = off.getContext("2d");
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0, total = 0;
      for (let i = 0; i < d.length; i += 4) { if (d[i] + d[i + 1] + d[i + 2] > 30) { total++; if (Math.abs(d[i] - d[i + 1]) > 20 || Math.abs(d[i] - d[i + 2]) > 20) n++; } }
      return total ? n / total : -1;
    })()`)) as number;
  const canvas2d = '[data-testid="series-viewer-root"] canvas';

  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 16 && imp.failed === 0, "合成データ 16 枚を取り込めた", imp);
    // 設定は DB の初期化で消えないので、前の回の値を消してから始める。
    await putSetting("viewer.wlPresets", "");
    await putSetting("viewer.petDefaultLut", "");
    await driver.page.evaluate(`localStorage.setItem('graphy.locale', '${LOCALE}')`);
    await driver.page.reload({ waitUntil: "domcontentloaded" });
    await openStudy();

    await step("1 既定のキー", async () => {
      const v = await open2d("CT");
      await expectWl(v, "40/400", "開いた直後");
      await hover(v, 0);
      check((await press(v, "F2")) === true, "割り当てのある F2 は既定動作を止める", null);
      await expectWl(v, "40/80", "F2（脳）");
      await press(v, "F4");
      await expectWl(v, "-600/1500", "F4（肺）");
      await press(v, "F8");
      await expectWl(v, "-600/1500", "F8（値の無い枠）では変えない");
      check(/未設定|not set/i.test(await toasts(v)), "未設定の知らせが出る", null);
      await shot(v, "1-unset");
      const ids = await menuIds(v);
      check(ids.join() === ["brain", "soft", "lung", "bone", "abdomen", "liver", "tumor"].map((k) => `wl-preset-${k}`).join(), "CT のメニュー: CT の 7 件、DICOM の窓は 1 組なので出ない", ids);
      await pickMenu(v, "wl-preset-soft");
      await expectWl(v, "40/400", "メニューの軟部");
    });

    await step("2 DICOM の窓", async () => {
      const v = await open2d("MULTI");
      const ids = await menuIds(v);
      check(ids[0] === "wl-dicom-0" && ids[1] === "wl-dicom-1", "窓 2 組: メニューの先頭に DICOM の窓 1・2", ids);
      await presetMenu(v);
      await shot(v, "2-menu-dicom");
      await submenu(v, "wl-dicom-1").click();
      await expectWl(v, "-600/1500", "DICOM の窓 2");
      await pickMenu(v, "wl-dicom-0");
      await expectWl(v, "40/400", "DICOM の窓 1");
      const select = v.getByTestId("toolbar-wl-preset");
      if (await select.count()) {
        await select.selectOption("__dicom__1");
        await expectWl(v, "-600/1500", "ツールバーの DICOM の窓 2");
        await select.selectOption("lung");
        await select.selectOption("brain");
        await expectWl(v, "40/80", "ツールバーの脳");
      } else check(false, "ツールバーの選択欄がある", null);
    });

    await step("3 範囲から自動", async () => {
      const v = await open2d("CT");
      const rois = () => v.locator("[data-annotation-uid]").count();
      const openAdjust = async () => {
        await v.getByTestId("viewer2d-menu-image").click();
        await v.getByTestId("menu-wl-adjust").click();
        await v.getByTestId("wl-adjust-range").waitFor({ state: "visible" });
      };
      await openAdjust();
      const button = v.getByTestId("wl-adjust-range");
      const b = await box(v);
      const side = Math.min(b.width, b.height);
      const p = (fx: number, fy: number) => ({ x: b.x + b.width / 2 + fx * side, y: b.y + b.height / 2 + fy * side });
      const from = p(-0.3, -0.25), to = p(-0.1, -0.1);
      const dragBox = async () => {
        await v.mouse.move(from.x, from.y);
        await v.mouse.down();
        await v.mouse.move(to.x, to.y, { steps: 6 });
      };

      const before = await wl(v);
      await button.click();
      check((await v.getByTestId("wl-range-pick").count()) === 1 && (await button.getAttribute("aria-pressed")) === "true", "押すと範囲を選ぶ状態になる", null);
      await v.keyboard.press("Escape");
      check((await v.getByTestId("wl-range-pick").count()) === 0 && (await button.getAttribute("aria-pressed")) === "false", "Esc で中止", null);
      await expectWl(v, before, "中止のあと");

      await button.click();
      await dragBox();
      await shot(v, "3-dragging");
      await v.keyboard.press("Escape");
      await v.mouse.up();
      check((await v.getByTestId("wl-range-pick").count()) === 0, "ドラッグの途中の Esc で中止", null);
      await expectWl(v, before, "途中で中止のあと");

      await button.click();
      await v.mouse.click(from.x, from.y);
      check((await v.getByTestId("wl-range-pick").count()) === 1, "クリックだけでは決めず、続けて選べる", null);
      const slice = async () => (await tile(v, 0).innerText()).match(/Z\s*(\d+)\/4/)?.[1];
      const z0 = await slice();
      await v.mouse.wheel(0, 100);
      await v.waitForTimeout(800);
      console.log(`  [info] 範囲を選ぶ間のホイール: スライス ${z0} → ${await slice()}`);
      await dragBox();
      await v.mouse.up();
      await expectWl(v, "250/100", "しま（200・300）を囲むと中心 250・幅 100");
      check((await v.getByTestId("wl-range-pick").count()) === 0 && (await button.getAttribute("aria-pressed")) === "false", "決めたら状態が終わる", null);
      check((await v.getByTestId("wl-adjust-center").textContent())?.startsWith("250") === true, "調整欄の中心も 250", await v.getByTestId("wl-adjust-center").textContent());
      await shot(v, "3-applied");
      check((await rois()) === 0, "ROI は残らない", await rois());

      // 左ドラッグが元の W/L 操作のまま（道具の状態を変えていない）。
      const c = p(0.2, 0.2);
      await v.mouse.move(c.x, c.y);
      await v.mouse.down();
      await v.mouse.move(c.x + 60, c.y + 30, { steps: 6 });
      await v.mouse.up();
      await v.waitForTimeout(800);
      check((await wl(v)) !== "250/100" && (await rois()) === 0, "そのあとの左ドラッグは W/L の操作", await wl(v));

      await button.click();
      await button.click();
      check((await v.getByTestId("wl-range-pick").count()) === 0, "もう一度押すと中止", null);
      await button.click();
      await v.getByTestId("wl-adjust-dialog").getByRole("button", { name: LOCALE === "en" ? "Close" : "閉じる" }).click();
      check((await v.getByTestId("wl-range-pick").count()) === 0, "欄を閉じると中止", null);
    });

    await step("4 CT と MR を並べる・編集", async () => {
      const v = await open2d("CT");
      await addTile(v, "MR");
      check((await v.getByTestId("series-viewer-root").count()) === 2, "タイル 2 枚", null);
      await openEditor(v);
      await newPreset(v, "MR-A", "MR", "200", "300", "F2");
      await newPreset(v, "PT-A", "PT", "3", "6", "F2");
      await v.getByTestId("wl-preset-new").click();
      await v.getByTestId("wl-preset-form-modality").selectOption("PT");
      check(/SUV/.test(await v.getByTestId("wl-preset-dialog").innerText()), "PT を選ぶと値の単位の説明が出る", null);
      await shot(v, "4-editor-pt");
      await v.getByTestId("wl-preset-dialog").getByRole("button", { name: LOCALE === "en" ? "Cancel" : "キャンセル" }).click();
      // 追加・編集・削除・行のモダリティ・絞り込み
      await newPreset(v, "TMP", "", "10", "20", "");
      const tmp = v.locator('[data-testid^="wl-preset-row-"]').filter({ hasText: "TMP" });
      await tmp.locator("button").click();
      await v.getByTestId("wl-preset-edit").click();
      await v.getByTestId("wl-preset-ww").fill("0.5");
      await v.getByTestId("wl-preset-save").click();
      await v.waitForTimeout(600);
      check((await saved()).some((p) => p.name === "TMP" && p.width === 0.5), "幅 1 未満を保存できる", await saved());
      await tmp.locator('[data-testid^="wl-preset-modality-"]').selectOption("MR");
      await v.waitForTimeout(600);
      check((await saved()).some((p) => p.name === "TMP" && p.modality === "MR"), "行の欄でモダリティを変える", await saved());
      await v.getByTestId("wl-preset-filter").selectOption("MR");
      check((await v.locator('[data-testid^="wl-preset-row-"]').count()) === 2, "MR で絞ると 2 件", await v.locator('[data-testid^="wl-preset-row-"]').count());
      await shot(v, "4-editor-filter-mr");
      await tmp.locator("button").click();
      await v.getByTestId("wl-preset-delete").click();
      await v.waitForTimeout(600);
      check(!(await saved()).some((p) => p.name === "TMP"), "削除", await saved());
      await v.getByTestId("wl-preset-filter").selectOption({ index: 0 });
      await shot(v, "4-editor");
      await v.getByTestId("wl-preset-close").click();

      await hover(v, 0);
      await press(v, "F2");
      await expectWl(v, "40/80", "CT の上で F2", 0);
      await expectWl(v, "500/900", "MR は変わらない", 1);
      await hover(v, 1);
      await press(v, "F2");
      await expectWl(v, "200/300", "MR の上で F2", 1);
      await expectWl(v, "40/80", "CT は変わらない", 0);
      await shot(v, "4-side-by-side");
      const prevented = await press(v, "F3");
      check(prevented === false, "MR に割り当ての無い F3 は、既定動作を止めない", prevented);
      await expectWl(v, "200/300", "窓は変わらない", 1);
      check(/F3/.test(await toasts(v)), "割り当てが無い知らせが出る", null);
      await shot(v, "4-none");

      await clickTile(v, 1);
      const mrIds = await menuIds(v);
      check(mrIds.length === 1, "MR のタイルを触ると MR のプリセットだけ", mrIds);
      await clickTile(v, 0);
      check((await menuIds(v)).length === 7, "CT のタイルを触ると CT の 7 件", await menuIds(v));
    });

    await step("5 PT の値（SUV）", async () => {
      const v = await open2d("PET");
      await v.getByTestId("viewer2d-menu-image").click();
      await v.getByTestId("menu-suv").click();
      await v.getByTestId("suv-dialog").waitFor({ state: "visible" });
      await v.waitForTimeout(1_500);
      await v.getByTestId("suv-dialog").getByRole("button", { name: LOCALE === "en" ? /^Apply/ : /適用/ }).first().click();
      await v.waitForTimeout(1_500);
      await hover(v, 0);
      await press(v, "F2");
      await expectWl(v, "3.00/6.00", "SUV 校正した PET で、PT の F2（3 / 6）");
      await shot(v, "5-suv");
    });

    await step("6 ショートカット一覧", async () => {
      const v = await open2d("CT");
      await v.keyboard.press("?");
      await v.getByTestId("sc-wl-presets").waitFor({ state: "visible", timeout: 10_000 });
      const rows = await v.locator('[data-testid="sc-wl-presets"] tr').evaluateAll((l) => l.map((e) => `${e.getAttribute("data-testid")}:${e.textContent}`));
      check(rows.length >= 9 && rows.some((r) => r.includes("MR-A")), "一覧に MR のプリセットも出る", rows);
      await v.getByTestId("sc-wl-presets").scrollIntoViewIfNeeded();
      await shot(v, "6-shortcuts");
    });

    await step("7 PET の既定の色", async () => {
      const pickLut = async (value: (options: string[]) => string) => {
        const page = driver.page;
        await page.getByTestId("mainscreen-menu-system").click();
        await page.getByTestId("menu-item-settings").click();
        await page.getByTestId("settings-dialog").waitFor({ state: "visible" });
        await page.getByTestId("settings-cat-viewer").click();
        const select = page.getByTestId("settings-field-viewer.petDefaultLut");
        await page.waitForTimeout(1_000);
        const options = await select.locator("option").evaluateAll((l) => l.map((o) => (o as HTMLOptionElement).value));
        check(options.length > 2, "色の選択肢が出る", options.length);
        const chosen = value(options);
        await select.selectOption(chosen);
        await page.waitForTimeout(800);
        await select.scrollIntoViewIfNeeded();
        await shot(page, `7-settings-${chosen ? "color" : "gray"}`);
        await page.getByTestId("dialog-close-button").click();
        await page.getByTestId("settings-dialog").waitFor({ state: "hidden" });
        return chosen;
      };
      let v = await open2d("PET");
      check((await colored(v, canvas2d)) === 0, "設定する前の PET はグレー", await colored(v, canvas2d));
      const lut = await pickLut((o) => o.find((n) => /hot/i.test(n)) ?? o[1]);
      console.log(`  [info] 選んだ色: ${lut}`);
      v = await open2d("PET");
      await v.waitForTimeout(2_000);
      check((await colored(v, canvas2d)) > 0.2, "開き直すと PET に色がつく", await colored(v, canvas2d));
      await shot(v, "7-pet-color");
      v = await open2d("CT");
      check((await colored(v, canvas2d)) === 0, "CT はグレーのまま", await colored(v, canvas2d));
      for (const w of driver.app.windows()) if (w.url().includes("2dviewer")) await w.close();
      const page = driver.page;
      await page.locator('[data-testid^="series-row-"]').filter({ hasText: "WLP-PET-END" }).first().click();
      const m = await driver.waitForNewPage(() => page.locator('button[title="MPR Viewer"]').click(), (url) => url.includes("mpr"));
      await m.getByTestId("mpr-wl-preset").waitFor({ state: "visible", timeout: 120_000 });
      await m.waitForTimeout(4_000);
      check((await colored(m, "canvas")) === 0, "MPR には当てない（グレー）", await colored(m, "canvas"));
      const ids = await m.getByTestId("mpr-wl-preset").locator("option").evaluateAll((l) => l.map((o) => o.textContent));
      check(ids.includes("PT-A") && !ids.includes("MR-A"), "MPR の一覧は PT と「すべて」", ids);
      await m.getByTestId("mpr-wl-preset").selectOption({ label: "PT-A" });
      await m.waitForTimeout(1_000);
      await shot(m, "7-mpr-pt");
      await m.close();
      await pickLut(() => "");
      v = await open2d("PET");
      check((await colored(v, canvas2d)) === 0, "グレーに戻すと色がつかない", await colored(v, canvas2d));
    });

    await step("8 MPR・3D の一覧", async () => {
      const page = driver.page;
      for (const w of driver.app.windows()) if (w !== page && !w.url().startsWith("devtools:")) await w.close();
      await page.locator('[data-testid^="series-row-"]').filter({ hasText: "WLP-MR-END" }).first().click();
      const d = await driver.waitForNewPage(() => page.getByTestId("viewer3d-toolbar-button").click(), (url) => url.includes("3d"));
      const preset = d.getByTestId("viewer3d-wl-preset");
      await preset.waitFor({ state: "attached", timeout: 120_000 });
      await d.waitForTimeout(4_000);
      const labels = await preset.locator("option").evaluateAll((l) => l.map((o) => o.textContent));
      check(labels.includes("MR-A") && !labels.includes("PT-A") && labels.length === 2, "3D（MR）の一覧は MR と「すべて」", labels);
      await preset.selectOption({ label: "MR-A" });
      await d.waitForTimeout(1_500);
      await shot(d, "8-3d-mr");
      await d.close();
    });

    await step("9 再起動・以前の形式", async () => {
      await driver.stop();
      driver = new DesktopDriver();
      await driver.start();
      await openStudy();
      let v = await open2d("MR");
      await hover(v, 0);
      await press(v, "F2");
      await expectWl(v, "200/300", "再起動後も MR の F2");
      await putSetting("viewer.wlPresets", JSON.stringify([
        { key: "brain", name: "", labelKey: "viewer2d.wl.brain", center: 41, width: 81 },
        { key: "custom-1", name: "OLD", center: 111, width: 222 },
      ]));
      v = await open2d("CT");
      await hover(v, 0);
      await press(v, "F2");
      await expectWl(v, "41/81", "以前の形式: 組み込みは CT の F2");
      await press(v, "F3");
      await expectWl(v, "111/222", "以前の形式: 自作は「すべて」の F3");
      await openEditor(v);
      check((await v.getByTestId("wl-preset-row-tumor").count()) === 1, "F8 の空き枠が足される", null);
      await shot(v, "9-legacy");
      await v.getByTestId("wl-preset-reset").click();
      await v.waitForTimeout(800);
      check((await setting("viewer.wlPresets") ?? "") === "", "既定に戻す", await setting("viewer.wlPresets"));
      await v.getByTestId("wl-preset-close").click();
    });

    await step("10 モバイル", async () => {
      const page = driver.page;
      for (const w of driver.app.windows()) if (w.url().includes("2dviewer")) await w.close();
      await page.evaluate("window.location.hash = 'mobile'");
      await page.getByTestId("mobile-search-submit").click();
      await page.locator('[data-testid^="mobile-study-"]').first().click();
      await page.locator('[data-testid^="mobile-series-"]').filter({ hasText: "WLP-MULTI-END" }).first().click();
      await page.getByTestId("mobile-wl-presets").waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForTimeout(4_000);
      await page.getByTestId("mobile-wl-presets").click();
      // 一覧の行が増えて画像の枠が縮むので、描き直しを待ってから撮る。
      await page.waitForTimeout(3_000);
      await shot(page, "10-mobile");
      await page.getByTestId("mobile-wl-dicom-1").click();
      await page.waitForTimeout(800);
      const range = async () => (await page.evaluate("window.__graphyDebug.getImagePixelRange()[0].voiRange")) as { lower: number; upper: number };
      let r = await range();
      check(Math.abs((r.lower + r.upper) / 2 + 600) <= 1, "モバイルの DICOM の窓 2", r);
      if (!(await page.getByTestId("mobile-wl-preset-brain").count())) await page.getByTestId("mobile-wl-presets").click();
      await page.getByTestId("mobile-wl-preset-brain").click();
      await page.waitForTimeout(800);
      r = await range();
      check(Math.abs((r.lower + r.upper) / 2 - 40) <= 1 && Math.abs(r.upper - r.lower - 80) <= 1, "モバイルの脳", r);
      await page.evaluate("window.location.hash = ''");
    });

    if (process.platform === "linux") {
      await step("11 実キー（X）: Electron と Chromium", async () => {
        await putSetting("viewer.wlPresets", "");
        await openStudy();
        const v = await open2d("CT");
        const xkey = (key: string) => spawnSync("xdotool", ["key", "--clearmodifiers", key], { encoding: "utf8" });
        const probe = async (w: Page) => {
          await w.evaluate("window.__mark = 1; window.__seen = []; window.addEventListener('keydown', (e) => window.__seen.push([e.key, e.defaultPrevented]))");
        };
        const state = async (w: Page) => (await w.evaluate("({ reloaded: window.__mark !== 1, seen: window.__seen ?? [] })")) as { reloaded: boolean; seen: [string, boolean][] };
        const measure = async (label: string, w: Page, keys: string[], focus: () => Promise<void>) => {
          const out: Record<string, string> = {};
          for (const key of keys) {
            await focus();
            await probe(w);
            xkey(key);
            await w.waitForTimeout(2_500);
            const s = await state(w);
            out[key] = s.reloaded ? "再読み込み" : s.seen.length ? `ページに届く（既定動作${s.seen[0][1] ? "を止めた" : "は止めていない"}）` : "ページに届かない";
            if (s.reloaded) await w.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 }).then(() => w.waitForTimeout(3_000));
          }
          console.log(`  [info] ${label}: ${JSON.stringify(out)}`);
          return out;
        };
        const keys = ["F2", "F3", "F5", "F6", "F7", "F9", "F11"];
        const el = await measure("Electron（CT・F2〜F7 は割り当てあり）", v, keys, async () => {
          await driver.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w: { webContents: { getURL(): string } }) => w.webContents.getURL().includes("2dviewer"))?.focus());
          await hover(v, 0);
        });
        check(el.F2.includes("を止めた"), "実キーの F2 がページに届く", el);

        await putSetting("viewer.wlPresets", JSON.stringify([{ key: "x", name: "X", center: 1, width: 2, modality: "MR", fkey: "F2" }]));
        const unassigned = await open2d("CT");
        const elNone = await measure("Electron（CT に割り当てなし）", unassigned, ["F5", "F6"], async () => {
          await driver.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w: { webContents: { getURL(): string } }) => w.webContents.getURL().includes("2dviewer"))?.focus());
          await hover(unassigned, 0);
        });
        check(elNone.F5.includes("は止めていない"), "割り当ての無い F5 は既定動作を止めない（Electron）", elNone);
        await putSetting("viewer.wlPresets", "");
        const v2 = await open2d("CT");

        const browser = await chromium.launch({ headless: false, ignoreDefaultArgs: ["--enable-automation"] });
        try {
          const page = await browser.newPage({ viewport: null });
          // ブラウザには preload が無いので、検査の backend を指す（指さないと開発用の既定ポートへ行く）。
          await page.addInitScript(`window.__GRAPHY_API_BASE__ = "http://127.0.0.1:${driver.ports.http}"`);
          page.on("dialog", (d) => void d.accept());
          await page.goto(`http://localhost:${driver.ports.vite}/`);
          const ctx = await v2.evaluate("Object.entries(localStorage)") as [string, string][];
          await page.evaluate((entries) => entries.forEach(([k, val]) => localStorage.setItem(k, val)), ctx);
          await page.goto(v2.url());
          await page.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 90_000 });
          await page.waitForTimeout(3_000);
          await measure("Chromium（CT・F2〜F7 は割り当てあり）", page, ["F2", "F3", "F5", "F6", "F7"], async () => {
            await page.bringToFront();
            await hover(page, 0);
          });
          await shot(page, "11-chromium");
          // 割り当てを全部外すと、F5 はブラウザの再読み込みのまま。
          await putSetting("viewer.wlPresets", JSON.stringify([{ key: "x", name: "X", center: 1, width: 2, modality: "MR", fkey: "F2" }]));
          await page.reload();
          await page.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 90_000 });
          await page.waitForTimeout(3_000);
          const none = await measure("Chromium（CT に割り当てなし）", page, ["F5", "F6"], async () => {
            await page.bringToFront();
            await hover(page, 0);
          });
          check(none.F5 === "再読み込み", "割り当ての無い F5 は、ブラウザの再読み込みのまま", none);
          await putSetting("viewer.wlPresets", "");
        } finally {
          await browser.close();
        }
      });
    }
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
