/*
 * 脳出血 CT プラグインの画面の検査（この PC の検査と Colab の検査で共通）。
 * ICH_LANG=en は本体の表示言語を英語にして通し、プラグインの窓に日本語が出ないことも見る。
 */
import path from "node:path";

import type { Page } from "@playwright/test";

import type { createChecker } from "./computeSpikeShared.js";

export const LANG = process.env.ICH_LANG === "en" ? "en" : "ja";

let check: ReturnType<typeof createChecker>["check"];
export function ichChecker<T extends ReturnType<typeof createChecker>>(c: T): T {
  check = c.check;
  return c;
}

/** 検査の間だけ表示言語を変える（localStorage は開発版のアプリと共有するので、終わったら戻す）。 */
export const setLocale = (page: Page, value: string | null): Promise<void> => page.evaluate((v) => {
  if (v === null) localStorage.removeItem("graphy.locale");
  else localStorage.setItem("graphy.locale", v);
}, value);

export const state = (viewer: Page): Promise<any> => viewer.evaluate(() => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const s = (window as unknown as { __ichState?: unknown }).__ichState;
  return s ? JSON.parse(JSON.stringify(s)) : null;
});

/** 終わるまで待つ。段階を記録し、推論中の画面を 1 枚撮る。 */
export async function trackProgress(viewer: Page, out: string, started: number, minutes: number): Promise<void> {
  const stages: string[] = [];
  let shot = false;
  for (;;) {
    const now = await state(viewer);
    if (now?.stage && stages[stages.length - 1] !== now.stage) stages.push(now.stage);
    if (!shot && now?.stage === "infer") {
      await viewer.screenshot({ path: path.join(out, "progress.png") });
      const text = await viewer.getByTestId("ich-status").innerText();
      check(text.includes(LANG === "en" ? "Elapsed" : "経過"), "段階の文と経過時間が出る", text);
      shot = true;
    }
    if (now?.phase === "idle" && (now.summary || now.error)) break;
    if (Date.now() - started > minutes * 60_000) throw new Error("時間切れ");
    await viewer.waitForTimeout(1000);
  }
  console.log("  段階:", stages.join(" → "));
  check(shot, "推論の段階が表示された", stages);
}

const slicePosition = (viewer: Page): Promise<string> => viewer.getByTestId("series-viewer-root").first().innerText()
  .then((t) => /Z:?\s*(\d+\s*\/\s*\d+)/.exec(t)?.[1]?.replace(/\s/g, "") ?? "");

/** 行を押すと分類ごとのスライスへ移動し、窓を最小化すると ROI を重ねた画像が見える。 */
export async function checkScreen(viewer: Page, out: string, s: any): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const win = viewer.locator(".graphy-plugin-window");
  const box = await win.boundingBox();
  check(!!box && box.width <= 470 && box.height <= 610, "窓は 460×600 以下", box);
  if (LANG === "en") {
    const text = await win.innerText();
    // 右上の「Plugin: 名前」は本体が plugin.json の名前（日英併記）を出す
    const japanese = text.split("\n").filter((line) => !line.startsWith("Plugin:") && /[\u3040-\u30ff\u4e00-\u9fff]/.test(line));
    check(japanese.length === 0 && text.includes("Volume mL"), "英語の表示で日本語が出ない", japanese.slice(0, 5));
  }
  const present = (s.summary.rows as { key: string; voxelCount: number }[]).filter((r) => r.voxelCount > 0);
  const seen: string[] = [];
  for (const row of [...present].reverse()) {
    await viewer.getByTestId(`ich-go-${row.key}`).click();
    await viewer.waitForTimeout(1500);
    const moved = (await state(viewer)).lastGoTo as { sliceIndex: number } | null;
    const shown = await slicePosition(viewer);
    check(!!moved && shown.startsWith(`${moved.sliceIndex + 1}/`), `${row.key} の行でそのスライスへ移動する`, { moved, shown });
    seen.push(shown);
  }
  console.log("  行ごとのスライス:", seen.join(" "));
  await viewer.getByTestId("ich-view").click();
  await viewer.waitForTimeout(2000);
  check(await win.isHidden(), "「画像を見る」で窓が隠れる");
  await viewer.screenshot({ path: path.join(out, "overlay.png") });
  await viewer.locator(".graphy-plugin-window-chip").first().click();
  await win.waitFor({ state: "visible", timeout: 10_000 });
  check((await viewer.getByTestId("ich-table").innerText()).includes("PHE"), "札で戻すと結果が残っている");
}
