/*
 * 取得（C-MOVE）の結果の件数と失敗した UID を、Q/R 画面で確かめる（偽の取得相手 3 つ: 18430 一部失敗・18431 失敗・18432 警告のみ）。
 * 実行: cd automator && node <roadmap>/scripts/lane_run.mjs b -- npx tsx src/spike/qrRetrieveCountsCheck.ts
 * 事前: backend の jar を再ビルドし、backend の test から偽の取得相手を起動する。
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { WebDriver } from "../driver/webDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "qr-retrieve-counts");
const { check, summary } = createChecker();

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const d = new WebDriver(undefined, { viewport: { width: 1500, height: 900 }, locale: "ja-JP" });
  const base = `http://127.0.0.1:${d.ports.http}`;
  try {
    await d.start();
    const page: Page = d.page;
    await page.addInitScript(() => { try { localStorage.setItem("graphy.locale", "ja"); } catch { /* */ } });
    page.on("dialog", (x) => void x.accept());
    await resetDb(d.ports.http);
    await fetch(`${base}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      "dicom.remoteAes": JSON.stringify([
        { aeTitle: "PARTIAL", host: "127.0.0.1", port: 18430, tls: false },
        { aeTitle: "FAILING", host: "127.0.0.1", port: 18431, tls: false },
        { aeTitle: "WARNONLY", host: "127.0.0.1", port: 18432, tls: false },
      ]) }) });
    for (const [aet, testid, want] of [
      ["PARTIAL", "qr-sub-outcome", /一部失敗: 成功 3・失敗 1・警告 2/],
      ["FAILING", "qr-sub-counts", /成功 0・失敗 3・警告 0/],
      ["WARNONLY", "qr-sub-outcome", /警告つきで完了: 成功 4・警告 2/],
    ] as const) {
      console.log(`\n[${aet}]`);
      await page.goto(`http://localhost:${d.ports.vite}/#qr`, { waitUntil: "domcontentloaded" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await dismissStartupDialogs(page);
      await page.getByRole("button", { name: new RegExp(aet) }).first().click().catch(() => undefined);
      await page.waitForFunction(() => /FAKE/.test(document.body.innerText), null, { timeout: 60_000 });
      await page.screenshot({ path: path.join(OUT, `${aet}-1-before.png`) });
      await page.getByRole("button", { name: "取得", exact: true }).first().click();
      const el = page.getByTestId(testid).first();
      await el.waitFor({ state: "visible", timeout: 90_000 });
      const text = (await el.innerText()).trim();
      check(want.test(text), `${aet}: 件数の表示「${text}」`);
      const title = (await el.getAttribute("title")) ?? "";
      if (aet === "PARTIAL") check(title.includes("1.2.3.4.5") && title.includes("1.2.3.4.6"), "失敗した UID がホバーに出る", title);
      if (aet === "FAILING") check(title.includes("9.8.7"), "失敗の取得でも失敗 UID が出る", title);
      if (aet === "WARNONLY") check(!/一部失敗/.test(text), "警告だけは「一部失敗」と言わない");
      await page.screenshot({ path: path.join(OUT, `${aet}-2-after.png`) });
    }
  } finally {
    await d.stop();
  }
  process.exit(summary() === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
