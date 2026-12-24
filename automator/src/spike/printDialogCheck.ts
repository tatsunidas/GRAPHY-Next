/*
 * Linux の OS の印刷の画面が実際に開き、取り消せて、本体が応答し続けることの実アプリ検査。
 * `webContents.print` は横取りしない。印刷の実行（紙への出力）はしない。
 *
 * 実行（仮想の画面で）: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… \
 *   timeout -s KILL 400 xvfb-run -a -s "-screen 0 1920x1200x24" npx tsx src/spike/printDialogCheck.ts [--system-cups]
 * 前提: backend jar、python3（pydicom・numpy・Pillow）、xdotool・xwd。既定は仮想の CUPS、--system-cups はこの PC のプリンタを使う。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { startVirtualPrinter } from "./virtualPrinter.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "print-dialog");
let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    failures.push(label);
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dialogIds = (): string[] =>
  spawnSync("xdotool", ["search", "--onlyvisible", "--name", "^Print$"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);

async function main(): Promise<void> {
  if (process.platform !== "linux") throw new Error("Linux 専用の検査");
  delete process.env.GIO_USE_PROXY_RESOLVER; // アプリ自身が入れることを見る
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "synth");
  const synth = spawnSync("python3", ["-I", path.join(import.meta.dirname, "tileSoloSynth.py"), data], { encoding: "utf8" });
  if (synth.status !== 0) throw new Error(synth.stderr);

  const systemCups = process.argv.includes("--system-cups");
  const printer = systemCups ? null : await startVirtualPrinter(fs.mkdtempSync(path.join(os.tmpdir(), "graphy-print-")));
  if (!systemCups && !printer) throw new Error("仮想の CUPS を作れない");
  if (printer) process.env.CUPS_SERVER = printer.server;
  console.log(`CUPS: ${printer ? "仮想" : "この PC"}`);

  const d = new DesktopDriver({}, { extraElectronArgs: ["--force-device-scale-factor=1", `--user-data-dir=${path.join(OUT, "userdata")}`] });
  await d.start();
  const alive = () => Promise.race([d.app.evaluate(() => true).catch(() => false), sleep(5000).then(() => false)]);
  let hung = false;
  try {
    await resetDb(d.ports.http);
    await d.page.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await d.page.reload({ waitUntil: "domcontentloaded" });
    const imp = await importPaths(d.ports.http, [data]);
    check(imp.imported > 0 && imp.failed === 0, "データを取り込めた", imp);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openFirstSeriesInViewer(d.page, createStepRecorder());
    const v = await d.waitForNewPage(() => d.page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await v.waitForTimeout(3000);

    // 2 回続けて開く（1 回目の後に固まる形も見る）。
    for (const round of [1, 2]) {
      console.log(`\n[${round}] ［印刷…］を押す`);
      await v.getByTestId("viewer2d-menu-file").click();
      await v.getByTestId("viewer2d-file-print").click();
      await v.getByTestId("print-print").waitFor({ timeout: 15_000 });
      await v.waitForFunction(() => !(document.querySelector('[data-testid="print-print"]') as HTMLButtonElement).disabled, null, { timeout: 15_000 });
      await v.getByTestId("print-print").click({ noWaitAfter: true });
      let ids: string[] = [];
      for (let i = 0; i < 30 && ids.length === 0; i++) {
        await sleep(1000);
        ids = dialogIds();
      }
      const shown = (await v.getByTestId("print-error").count()) ? await v.getByTestId("print-error").innerText() : "";
      check(ids.length > 0, "OS の印刷の画面が開く", { appError: shown });
      await sleep(5000);
      const ok = await alive();
      check(ok, "開いている間も本体が応答する");
      spawnSync("xwd", ["-root", "-silent", "-out", path.join(OUT, `dialog${round}.xwd`)]);
      if (!ok || ids.length === 0) {
        hung = true;
        break;
      }
      spawnSync("xdotool", ["windowfocus", ids[0], "key", "Escape"]);
      for (let i = 0; i < 20 && dialogIds().length > 0; i++) await sleep(500);
      check(dialogIds().length === 0, "取り消すと印刷の画面が閉じる");
      await sleep(1000);
      check((await v.getByTestId("print-dialog").count()) === 1, "アプリの印刷の窓は残る");
      check((await v.getByTestId("print-error").count()) === 0, "エラーは出ない");
      check(await alive(), "取り消した後も本体が応答する");
      await v.getByTestId("print-cancel").click();
    }
  } finally {
    // 固まった本体は終了の要求に応えないので、そのときは強制終了する。
    if (hung) d.app.process().kill("SIGKILL");
    await Promise.race([d.stop(), sleep(20_000)]);
    printer?.stop();
  }
  console.log(`\n結果: ${passed} ok / ${failures.length} FAIL`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
