/*
 * ROI マネージャの一括削除（選択を削除・同名を選ぶ・見出しの 🗑）と、グループ削除の回帰の実アプリ検査。
 * 実行: cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… \
 *        timeout 500 npx tsx src/spike/roiBulkDeleteCheck.ts
 *   ROI_BULK_OLD=1 … 一括削除ボタンが無い旧コードで、グループ削除の回帰だけを測る（共通化の前後比較用）。
 *
 * 2 人の患者を 2 タイルで開き、点 ROI を描いて名前を付け、押して確かめる。
 * 件数は画面の行数と `/api/rois` の保存件数の両方で突き合わせる。確認ダイアログは受けて、文面を記録する。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OLD = process.env.ROI_BULK_OLD === "1";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", OLD ? "roi-bulk-delete-old" : "roi-bulk-delete");
const { check, summary } = createChecker();

interface Truth { studyUid: string; seriesUid: string; patientId: string }
interface Row { uid: string; section: string; name: string; checked: boolean; locked: boolean }

/** i 番目のタイルの画像上を、割合の位置でクリックする（点 ROI を打つ）。 */
async function clickTile(v: Page, tile: number, fx: number, fy: number): Promise<void> {
  await v.evaluate(`(function(){var h=document.querySelectorAll('[data-testid="viewer2d-canvas-host"]')[${tile}];var c=h.querySelector("canvas");var r=c.getBoundingClientRect();var x=r.left+r.width*${fx},y=r.top+r.height*${fy};
    function f(t,b){var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,button:0,buttons:b};c.dispatchEvent(new PointerEvent(t,Object.assign({},o,{pointerId:1,pointerType:"mouse",isPrimary:true})));c.dispatchEvent(new MouseEvent(t.replace("pointer","mouse"),o));}
    f("pointermove",0);f("pointerdown",1);f("pointerup",0);})()`);
  await v.waitForTimeout(600);
}

/** ROI 一覧の行（形の ROI）を、見出し（data-section）つきで文書順に読む。 */
async function rows(v: Page): Promise<Row[]> {
  return (await v.evaluate(`(function(){
    var out=[],sec="";
    var els=document.querySelectorAll('[data-testid="roi-section-head"],[data-testid="roi-mgr-row"]');
    for(var i=0;i<els.length;i++){var e=els[i];
      if(e.getAttribute("data-testid")==="roi-section-head"){sec=e.getAttribute("data-section")||"";continue;}
      var inp=e.querySelector('input[type="text"]');var cb=e.querySelector('[data-testid="roi-row-select"]');
      var lk=e.querySelector('[data-testid="roi-mgr-lock"]');
      out.push({uid:e.getAttribute("data-roi-uid"),section:sec,name:inp?inp.value:"",checked:!!(cb&&cb.checked),locked:!!(lk&&lk.getAttribute("aria-pressed")==="true")});}
    return out;})()`)) as Row[];
}

async function savedCount(port: number, key: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/api/rois?patientKey=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`GET /api/rois ${res.status}`);
  return ((await res.json()) as { roiCount: number }).roiCount;
}
/** 自動保存（debounce）が済むまで、件数が期待に一致するのを待つ。 */
async function waitSaved(port: number, key: string, want: number): Promise<number> {
  let n = -1;
  for (let i = 0; i < 20; i++) {
    n = await savedCount(port, key);
    if (n === want) return n;
    await new Promise((r) => setTimeout(r, 500));
  }
  return n;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dir = path.join(OUT_DIR, "synth");
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "patientMixSynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  const [one] = JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth[];
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "userdata")}`] });
  const port = driver.ports.http;
  const sizes = new Set<string>();
  const dialogs: string[] = [];
  let answer: "accept" | "dismiss" = "accept";

  try {
    await driver.start();
    const page = driver.page;
    await resetDb(port);
    await importPaths(port, [path.join(dir, "dicom")]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-patientid-input").fill(one.patientId);
    await page.getByTestId("search-allperiod-chip").click();
    await page.waitForTimeout(1500);
    await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
    const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await v.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    v.on("dialog", (d) => { dialogs.push(d.message()); void (answer === "accept" ? d.accept() : d.dismiss()); });

    const idBox = v.getByPlaceholder(/^(Patient ID|患者ID)$/);
    await idBox.fill("MIX10");
    await v.getByRole("button", { name: /^(Search|検索)$/ }).first().click();
    await v.getByText("desc-MIX10").first().click();
    await v.getByTestId("series-toggle").last().click();
    await v.waitForFunction(() => document.querySelectorAll("[data-tile-id]").length === 2, null, { timeout: 20_000 });
    await v.waitForTimeout(2000);

    // ROI マネージャを開き、2 タイルに点 ROI を打つ（新しく増えた行の uid で名前を付ける）
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    await v.waitForTimeout(800);
    await v.getByTestId("viewer2d-menu-roi").click();
    await v.getByRole("button", { name: /(点 ROI|Point ROI)$/ }).first().click();
    await v.waitForTimeout(300);

    const draw = async (tile: number, fx: number, fy: number, name: string): Promise<string> => {
      const before = new Set((await rows(v)).map((x) => x.uid));
      await clickTile(v, tile, fx, fy);
      const added = (await rows(v)).filter((x) => !before.has(x.uid));
      if (added.length !== 1) throw new Error(`ROI を 1 つ描けなかった: ${added.length}`);
      const inp = v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${added[0].uid}"] input[type="text"]`);
      await inp.fill(name);
      await inp.blur();
      await v.waitForTimeout(300);
      return added[0].uid;
    };
    const l1 = await draw(0, 0.3, 0.3, "lesion");
    const l2 = await draw(0, 0.5, 0.5, "lesion");
    await draw(0, 0.7, 0.7, "other");
    const m1 = await draw(1, 0.3, 0.3, "lesion");
    const m2 = await draw(1, 0.5, 0.5, "other");
    const m3 = await draw(1, 0.7, 0.7, "other2");

    let all = await rows(v);
    const secs = [...new Set(all.map((x) => x.section))];
    check(all.length === 6 && secs.length === 2, "6 行・患者見出し 2 つ（P1 に 3、P2 に 3）", { n: all.length, secs });
    const P1 = all.find((x) => x.uid === l1)!.section;
    const P2 = all.find((x) => x.uid === m1)!.section;
    const key = (s: string) => s.slice(2);
    const inSec = (a: Row[], s: string) => a.filter((x) => x.section === s);
    check(inSec(all, P1).length === 3 && inSec(all, P2).length === 3, "P1=3 行・P2=3 行", { P1, P2 });
    check((await waitSaved(port, key(P1), 3)) === 3 && (await waitSaved(port, key(P2), 3)) === 3, "保存件数も P1=3・P2=3（/api/rois）");
    await v.screenshot({ path: path.join(OUT_DIR, "01-before.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));

    const lockBtn = (uid: string) => v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${uid}"] [data-testid="roi-mgr-lock"]`);
    const checkbox = (uid: string) => v.locator(`[data-testid="roi-mgr-row"][data-roi-uid="${uid}"] [data-testid="roi-row-select"]`);

    // ── グループ削除（共通化の前後で同じであること）: P2 の other・other2 をグループにして、other2 をロックして削除 ──
    await checkbox(m2).check();
    await checkbox(m3).check();
    await v.getByTestId("roi-group-make").click();
    await v.waitForTimeout(600);
    await lockBtn(m3).click();
    await v.waitForTimeout(300);
    dialogs.length = 0;
    answer = "accept";
    await v.getByTestId("roi-group-delete").first().click();
    await v.waitForTimeout(1200);
    all = await rows(v);
    check(dialogs.length === 1, "グループ削除: 確認が 1 回出る", dialogs);
    check(inSec(all, P2).map((x) => x.uid).sort().join() === [m1, m3].sort().join(), "グループ削除: ロック中の other2 は残り、other は消える", inSec(all, P2).map((x) => x.name));
    check((await waitSaved(port, key(P2), 2)) === 2, "グループ削除: 保存件数 P2=2");
    check((await waitSaved(port, key(P1), 3)) === 3, "グループ削除: P1 は無変化（3）");

    if (OLD) {
      console.log("\n[ROI_BULK_OLD] グループ削除の回帰だけ測った。");
      summary();
      return;
    }

    // ── ② 同名を選ぶ ──
    // グループを作るために選んだ行の選択が残っている（ロックで残った other2）。外して 0 件から始める
    await checkbox(m3).uncheck();
    await v.waitForTimeout(300);
    const sameBtn = v.getByTestId("roi-bulk-select-same-name");
    const delSel = v.getByTestId("roi-bulk-delete-selected");
    check(await sameBtn.isDisabled(), "選択 0 件では［同名を選ぶ］は押せない（負例）");
    check(await delSel.isDisabled(), "選択 0 件では［選択を削除］は押せない（負例）");
    await checkbox(l1).check();
    await v.waitForTimeout(300);
    check(!(await sameBtn.isDisabled()), "1 件選ぶと［同名を選ぶ］が押せる");
    await sameBtn.click();
    await v.waitForTimeout(600);
    all = await rows(v);
    const checked = all.filter((x) => x.checked).map((x) => x.uid).sort();
    check(checked.join() === [l1, l2].sort().join(), "同名: P1 の lesion 2 件だけがチェックされる（P2 の lesion は選ばれない）", checked);
    const toast = (await v.locator('[data-testid="viewer2d-toast"]').textContent().catch(() => "")) ?? "";
    const tm = /(\d+)\s*件/.exec(toast) ?? /Selected (\d+)/.exec(toast);
    check(!!tm && Number(tm[1]) === 2, "同名: トーストの件数の位置の数字が 2", toast);
    check(/\(2\)/.test((await delSel.textContent()) ?? ""), "［選択を削除 (2)］と件数が出る");
    await v.screenshot({ path: path.join(OUT_DIR, "02-same-name.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));

    // ── ① 選択を削除: 1 件ロック → キャンセルで無変化 → OK でロックだけ残る ──
    await lockBtn(l2).click();
    await v.waitForTimeout(300);
    dialogs.length = 0;
    answer = "dismiss";
    await delSel.click();
    await v.waitForTimeout(800);
    all = await rows(v);
    check(dialogs.length === 1, "選択削除: 確認が出る（キャンセル）", dialogs);
    check(inSec(all, P1).length === 3, "キャンセルでは何も消えない（P1=3）");
    check((await savedCount(port, key(P1))) === 3, "キャンセル後も保存件数は P1=3");
    answer = "accept";
    await delSel.click();
    await v.waitForTimeout(1200);
    all = await rows(v);
    console.log("  確認文:", JSON.stringify(dialogs));
    check(dialogs.length === 2 && /ROI・計測 1 件を|1 selected|Delete 1 /.test(dialogs[1]), "選択削除: 確認文の削除件数が 1（ロック中は数えない）", dialogs[1]);
    check(inSec(all, P1).map((x) => x.uid).includes(l2) && !inSec(all, P1).map((x) => x.uid).includes(l1), "選択削除: ロックしていない lesion だけ消え、ロック中の lesion は残る", inSec(all, P1).map((x) => x.name));
    check(inSec(all, P1).length === 2, "P1 は 2 行（ロック lesion と other）");
    check((await waitSaved(port, key(P1), 2)) === 2, "保存件数 P1=2");
    check(inSec(all, P2).length === 2 && (await savedCount(port, key(P2))) === 2, "P2 は無変化（2 行・保存 2）");

    // ── ③ 見出しの 🗑（既定のまま・選択なし）: P2 の見出し。ロックした other2 は残る ──
    dialogs.length = 0;
    await v.locator(`[data-testid="roi-section-head"][data-section="${P2}"] [data-testid="roi-section-delete"]`).first().click();
    await v.waitForTimeout(1200);
    all = await rows(v);
    check(dialogs.length === 1, "見出し削除: 確認が出る", dialogs);
    check(inSec(all, P2).map((x) => x.uid).join() === m3, "見出し削除: P2 はロック中の other2 だけ残る", inSec(all, P2).map((x) => x.name));
    check(inSec(all, P1).length === 2, "見出し削除: P1 は無変化（2 行）");
    await lockBtn(m3).click(); // 解除
    await v.waitForTimeout(300);
    await v.locator(`[data-testid="roi-section-head"][data-section="${P2}"] [data-testid="roi-section-delete"]`).first().click();
    await v.waitForTimeout(1200);
    all = await rows(v);
    check(inSec(all, P2).length === 0, "ロックを外して見出し削除: P2 は 0 行");
    check((await waitSaved(port, key(P2), 0)) === 0, "保存件数 P2=0");
    check((await savedCount(port, key(P1))) === 2, "保存件数 P1=2 のまま");
    await v.screenshot({ path: path.join(OUT_DIR, "03-after.png") }).then((b) => sizes.add(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`));
    check(sizes.size === 1, "スクリーンショットの大きさがそろっている", [...sizes]);
  } finally {
    await driver.stop().catch(() => undefined);
  }
  summary();
}
main().catch((e) => { console.error(e); process.exit(1); });
