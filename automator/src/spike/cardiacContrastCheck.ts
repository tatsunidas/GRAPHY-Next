/*
 * cardiac プラグイン（非公開リポジトリ graphy-next-plugin-cardiac）の造影判定の実機検証スパイク（実 Electron）。
 * 本体の実アプリで、プラグインが DICOM 属性を backend REST から読めていること（＝「記載なし」「記載あり」を区別できる）を、
 * 造影ボーラス系の属性だけが違う合成 CT 3 本で確かめる。
 *
 * 実行（専用ポート・前景。プラグインは先に `npm run build` で ui.js を作る）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *     CARDIAC_PLUGIN_DIR=<プラグインのリポジトリ> timeout 600 npx tsx src/spike/cardiacContrastCheck.ts
 * プラグインが無ければ「未達」と書いて終了コード 2（合格にはしない）。
 *
 * 期待（プラグインの i18n・`ct/calcium/contrast.ts` の 3 状態）:
 *   CC-EMPTY   ContrastBolusAgent が存在して空   → 「DICOM 属性に造影剤の記載なし（非造影として扱います）」
 *   CC-AGENT   IOPAMIDOL・80                      → 「造影剤の記載あり（ContrastBolusAgent=IOPAMIDOL…）」
 *   CC-ABSENT  造影ボーラス系の属性が無い          → 「属性に造影剤の記載がありません（判断できないので宣言してください）」（負例）
 *   CC-EMPTY + /tags を遮断                       → 「DICOM 属性を読めませんでした」（「記載なし」にならない＝読めなかったと区別）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { openViewerWith } from "./crossPointHelpers.js";
import { createChecker } from "./computeSpikeShared.js";

const { check, summary } = createChecker();
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "cardiac-contrast-check");
const PLUGIN_ID = "cardiac-analysis";
const PLUGIN_DIR = process.env.CARDIAC_PLUGIN_DIR ?? path.join(os.homedir(), "graphy-workspace", "graphy-next-plugin-cardiac");

const NONE_RE = /造影剤の記載なし|state no contrast agent/;
const CONTRAST_RE = /造影剤の記載あり|contrast agent recorded/;
const UNKNOWN_RE = /属性に造影剤の記載がありません|no contrast attributes recorded/;
const UNREADABLE_RE = /DICOM 属性を読めませんでした|could not read DICOM attributes/;

/** 2D ビューアでプラグインの石灰化パネルを開き、造影判定の行を返す。 */
async function contrastLine(v: Page, shot: string): Promise<string> {
  await v.getByTestId("viewer2d-menu-plugins").click();
  const item = v.getByTestId(`plugin-item-${PLUGIN_ID}`);
  await item.waitFor({ state: "visible", timeout: 10_000 });
  await item.click();
  const panel = v.locator("#graphy-cardiac-panel");
  await panel.waitFor({ state: "visible", timeout: 15_000 });
  await panel.getByRole("button", { name: /開く|Open/ }).first().click();
  const ca = v.locator("#graphy-cardiac-calcium");
  await ca.waitFor({ state: "visible", timeout: 15_000 });
  await v.waitForTimeout(3000); // 画素 1 枚とタグの取得
  await v.screenshot({ path: path.join(OUT_DIR, shot) });
  const text = await ca.innerText();
  return (text.match(/(造影判定|Contrast): .*/) ?? [""])[0];
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(PLUGIN_DIR, "ui.js")) || !fs.existsSync(path.join(PLUGIN_DIR, "plugin.json"))) {
    console.log(`未達: プラグインが無い（${PLUGIN_DIR}/ui.js）。CARDIAC_PLUGIN_DIR を指定し、先に npm run build すること。`);
    process.exit(2);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const genDir = path.join(OUT_DIR, "data");
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  execFileSync("python3", ["-I", path.join(AUTOMATOR_ROOT, "src", "spike", "cardiacContrastGen.py"), genDir, manifestPath], { stdio: "inherit" });

  // プラグインの配置（plugin.json と ui.js）。起動前に、隔離したデータ置き場へ写す。
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(PLUGIN_DIR, n), path.join(dst, n));

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, `userdata-${Date.now()}`)}`] });
  await d.start();
  try {
    await resetDb(d.ports.http, { keepPluginStore: true });
    await importPaths(d.ports.http, [genDir]);
    await d.page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await selectFirstStudy(d.page, createStepRecorder());

    const cases: Array<{ desc: string; re: RegExp; label: string; block?: boolean }> = [
      { desc: "CC-EMPTY", re: NONE_RE, label: "ContrastBolusAgent が存在して空 → 「造影剤の記載なし」" },
      { desc: "CC-AGENT", re: CONTRAST_RE, label: "IOPAMIDOL → 「造影剤の記載あり」" },
      { desc: "CC-ABSENT", re: UNKNOWN_RE, label: "造影属性が無い → 「記載がありません（宣言してください）」" },
      { desc: "CC-EMPTY", re: UNREADABLE_RE, label: "/tags を遮断 → 「属性を読めませんでした」", block: true },
    ];
    for (const [i, c] of cases.entries()) {
      console.log(`\n[${i + 1}] ${c.desc}${c.block ? "（/tags 遮断）" : ""}`);
      const v = await openViewerWith(d, c.desc);
      if (c.block) {
        await v.route(/\/instances\/[^/]+\/tags/, (r) => r.abort());
      }
      const line = await contrastLine(v, `${i + 1}-${c.desc}${c.block ? "-blocked" : ""}.png`);
      console.log(`    判定の行: ${line}`);
      check(c.re.test(line), c.label, line);
      // 他の状態の文言にはならない（負例）
      for (const [name, re] of [["記載なし", NONE_RE], ["記載あり", CONTRAST_RE], ["記載がありません", UNKNOWN_RE], ["読めませんでした", UNREADABLE_RE]] as const) {
        if (re !== c.re) check(!re.test(line), `  他の状態（${name}）ではない`, line);
      }
      await v.close();
      await d.page.waitForTimeout(800);
    }
  } finally {
    await d.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
