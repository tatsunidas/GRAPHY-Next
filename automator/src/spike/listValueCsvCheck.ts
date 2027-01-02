/*
 * 一覧の 0 件表示・「値」の欄・CSV の数式対策の確認（実アプリ＋合成 CT）。
 *   - 既定の条件（今日）で 0 件のとき、使っている条件と「期間の条件を外す」が出て、押すと検査が出る。
 *   - マウスを動かさずに画像を送ると「値」が表示中の画像の値になる。読み込み中は「—」。
 *   - タグの抽出とデータシートの CSV で、数式と読まれる文字の先頭に ' が付き、数値は変わらない。
 *
 * 実行:  cd automator && GRAPHY_TEST_PYTHON=python npx tsx src/spike/listValueCsvCheck.ts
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "list-value-csv");
const DATA_DIR = path.join(OUT_DIR, "dicom");
const { check, summary } = createChecker();

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const gen = spawnSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "listValueCsvSynth.py"), DATA_DIR], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`合成データを作れませんでした: ${gen.stderr}`);
  const truth = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "truth.json"), "utf8")) as { study: string; series: string; sops: string[] };

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept());
    const base = `http://127.0.0.1:${driver.ports.http}`;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [DATA_DIR]);
    check(imp.imported === 3 && imp.failed === 0, "合成 CT 3 枚を取り込めた", imp);
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);

    console.log("\n[CSV]");
    const post = async (url: string, body: unknown) => {
      const r = await fetch(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      check(r.ok, `${url} が 2xx`, r.status);
      return (await r.text()).replace(/^\uFEFF/, "").trimEnd().split("\r\n").map((l) => l.split(","));
    };
    const tags = await post("/api/extract/csv", {
      studyUids: [truth.study],
      paths: ["00100020", "0008103E", "00281052"].map((tag) => ({ segments: [{ tag }], label: tag })),
    });
    const row = tags[1] ?? [];
    check(row.includes("'=1+1") && row.includes("'@SUM(A1)"), "タグの抽出: 数式と読まれる文字の先頭に ' が付く", tags);
    check(row.includes("-1024.0"), "タグの抽出: 負の数値は変わらない", tags);
    const sheet = await post("/api/series-extract/datasheet", { studyUids: [truth.study], conditions: [], planes: [], sequentialRename: false });
    check((sheet[1] ?? []).includes("'=1+1") && (sheet[1] ?? []).includes("'@SUM(A1)"), "データシート: 数式と読まれる文字の先頭に ' が付く", sheet);

    console.log("\n[一覧]");
    const rows = () => page.locator('[data-testid^="study-row-"]').count();
    const dates = () => page.locator('input[type="date"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    await page.getByText("全 0 件").waitFor({ timeout: 20_000 });
    check((await rows()) === 0 && (await dates()).every((d) => d !== ""), "既定の条件（今日）では 0 件", await dates());
    const box = page.getByTestId("study-empty-conditions");
    const boxText = (await box.count()) ? await box.innerText() : "";
    check(/条件に合うスタディがありません/.test(boxText) && /検査日: .+〜.+（今日）/.test(boxText), "0 件のとき、使っている条件が出る", boxText);
    await page.screenshot({ path: path.join(OUT_DIR, "list-empty.png") });
    const clear = page.getByTestId("study-empty-clear-period");
    if (await clear.count()) {
      await clear.click();
      await page.locator('[data-testid^="study-row-"]').first().waitFor({ timeout: 10_000 });
      check((await rows()) === 1 && (await dates()).every((d) => d === ""), "期間の条件を外すと、日付の欄が空になって検査が出る", await dates());
      await page.screenshot({ path: path.join(OUT_DIR, "list-cleared.png") });
      // 期間を外しても 0 件のときは、残りの条件だけを出し、ボタンは出さない
      await page.getByTestId("search-patientid-input").fill("NOSUCH");
      await page.getByText("全 0 件").waitFor({ timeout: 10_000 });
      const rest = await box.innerText();
      check(/患者ID: NOSUCH/.test(rest) && !/検査日/.test(rest) && (await clear.count()) === 0, "期間の条件が無ければ、残りの条件だけでボタンは無い", rest);
      await page.screenshot({ path: path.join(OUT_DIR, "list-no-period.png") });
      await page.getByTestId("search-patientid-input").fill("");
    } else {
      check(false, "「期間の条件を外す」がある", null);
    }

    console.log("\n[値]");
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.waitForTimeout(1_000);
    await page.locator('[data-testid^="study-row-"]').first().click();
    await page.locator('[data-testid^="series-row-"]').first().click();
    await page.waitForTimeout(800);
    // 3 枚目の画像の取得を、合図するまで止める
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await page.context().route((url) => url.href.includes(truth.sops[2]), async (route) => {
      held++;
      await gate;
      await route.continue();
    });
    const v: Page = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 60_000 });
    await v.waitForTimeout(3_500);
    const b = (await v.getByTestId("series-viewer-root").first().locator("canvas").first().boundingBox())!;
    const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
    await v.mouse.move(cx, cy);
    for (let i = 0; i < 4; i++) {
      await v.mouse.wheel(0, -120);
      await v.waitForTimeout(300);
    }
    await v.mouse.move(cx + 1, cy + 1);
    await v.waitForTimeout(500);
    const read = async (id: string) => ((await v.getByTestId(id).first().textContent()) ?? "").replace(/^(値|Value|XY)\s*/, "").trim();
    const value = () => read("status-value");
    const xy = () => read("status-xy");
    const first = await value();
    const firstXy = await xy();
    check(first === "100 HU", "1 枚目の値 = 100 HU", first);
    await v.mouse.wheel(0, 120);
    await v.waitForTimeout(1_200);
    const second = await value();
    check(second === "200 HU" && (await xy()) === firstXy, "マウスを動かさずに送ると 2 枚目の値 = 200 HU", [second, await xy()]);
    await v.screenshot({ path: path.join(OUT_DIR, "value-second.png") });
    await v.mouse.wheel(0, 120);
    await v.waitForTimeout(1_200);
    const pending = await value();
    check(held > 0, "3 枚目の取得を止められた", held);
    check(pending === "—", "読み込み中は「—」", pending);
    await v.screenshot({ path: path.join(OUT_DIR, "value-pending.png") });
    await v.mouse.move(cx + 2, cy + 2);
    await v.waitForTimeout(400);
    check((await value()) === "—", "読み込み中にマウスを動かしても「—」", await value());
    release();
    await v.waitForTimeout(2_500);
    const third = await value();
    check(third === "300 HU", "読み込めたら 3 枚目の値 = 300 HU", third);
    await v.screenshot({ path: path.join(OUT_DIR, "value-third.png") });
    await v.mouse.wheel(0, -120);
    await v.waitForTimeout(1_200);
    check((await value()) === "200 HU", "戻すと 200 HU", await value());
  } finally {
    await driver.stop();
  }
  process.exitCode = summary() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
