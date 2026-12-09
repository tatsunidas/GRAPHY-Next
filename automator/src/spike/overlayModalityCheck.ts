/*
 * 画像オーバーレイの「モダリティ別の設定」と「見出し」の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19620 GRAPHY_AUTOMATOR_SCP_PORT=19621 GRAPHY_AUTOMATOR_VITE_PORT=19623 \
 *          timeout 600 npx tsx src/spike/overlayModalityCheck.ts
 *        （合成データの生成に pydicom・numpy のある python3 が要る。backend の jar が要る）
 *
 * 合成の同一患者の CT 検査（KVP=120・XRayTubeCurrent=250）と MR 検査（TR=500・TE=15）を使う。
 *   [0] 旧の保存（共通 1 設定）だけの状態では、CT・MR とも旧の設定で出る（移行・表示は変わらない）
 *   [1] 設定画面を実際に操作して、CT 専用（見出し kV・mA）を作る
 *   [1b] タグ検索（dcm4che の辞書）で選べる／辞書でもっとも長い 0018 のタグ名が見切れない
 *   [2] CT のタイルは「kV: 120」「mA: 250」、同じウィンドウの MR のタイルは共通のまま（負例: MR に kV が出ない）
 *   [3] 専用をオフにすると CT が共通に戻り、オンに戻すと専用が復帰する（内容は保持）。開いている窓にも即時に効く
 *   [4] リセットで専用ごと初期状態に戻る
 * 画面はスクリーンショットを .results/overlay-modality-check に残す（目視用）。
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

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "overlay-modality-check");
const { check, summary } = createChecker();

interface One { studyUid: string; seriesUid: string; desc: string }
interface Truth { ct: One; mr: One }

function synth(): { dir: string; truth: Truth } {
  const dir = path.join(OUT_DIR, "synth");
  fs.rmSync(dir, { recursive: true, force: true });
  const r = spawnSync("python3", ["-I", path.join(import.meta.dirname, "overlayModalitySynth.py"), dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データを作れません: ${r.stderr}`);
  return { dir, truth: JSON.parse(fs.readFileSync(path.join(dir, "truth.json"), "utf8")) as Truth };
}

async function openSettingsOverlay(page: Page): Promise<void> {
  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-cat-overlay").click();
  await page.getByTestId("overlay-target").waitFor({ state: "visible", timeout: 10_000 });
}
async function closeSettings(page: Page): Promise<void> {
  await page.getByTestId("dialog-close-button").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "hidden", timeout: 5_000 });
}
/** 2D ビューアは 1 つのウィンドウにシリーズをタイルで並べる（開いた順に 0, 1, …）。タイルごとの左上の文字。 */
async function tlText(v: Page, tile: number): Promise<string> {
  return (await v.getByTestId("corner-text-tl").nth(tile).innerText()).trim();
}
async function waitTl(v: Page, tile: number, pred: (t: string) => boolean): Promise<string> {
  const end = Date.now() + 10_000;
  let t = await tlText(v, tile);
  while (!pred(t) && Date.now() < end) {
    await v.waitForTimeout(200);
    t = await tlText(v, tile);
  }
  return t;
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { dir, truth } = synth();
  const driver = new DesktopDriver();
  const sizes = new Set<string>();
  const shot = async (p: Page, name: string) => {
    const buf = await p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    sizes.add(`${p === driver.page ? "main" : "viewer"}:${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`);
  };

  try {
    await driver.start();
    const page = driver.page;
    await resetDb(driver.ports.http);
    await page.evaluate(() => {
      localStorage.removeItem("graphy.overlayConfig.v2");
      // 旧の保存（共通 1 設定）だけ: 左上に StudyDescription を出す
      localStorage.setItem("graphy.overlayConfig", JSON.stringify({
        topLeft: [{ tag: "00081030", keyword: "StudyDescription", vr: "LO" }], topRight: [], bottomLeft: [], bottomRight: [],
      }));
    });
    for (const k of ["ct", "mr"] as const) {
      const imp = await importPaths(driver.ports.http, [path.join(dir, k)]);
      check(imp.imported === 4, `合成 ${k.toUpperCase()} を 4 枚取り込めた`, imp);
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await dismissStartupDialogs(page);
    await page.getByTestId("search-allperiod-chip").click();
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${truth.ct.studyUid}"]`).waitFor({ state: "visible", timeout: 20_000 });

    // CT=タイル 0、MR=タイル 1（同じウィンドウに並ぶ＝同じ画面で別々の設定が効くことも見る）
    const CTT = 0, MRT = 1;
    const open = async (one: One): Promise<Page> => {
      await page.locator(`[data-testid="study-row-${one.studyUid}"]`).click();
      await page.locator(`[data-testid="series-row-${one.seriesUid}"]`).click();
      const v = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
      await v.getByTestId("corner-text-tl").first().waitFor({ state: "visible", timeout: 30_000 });
      return v;
    };

    console.log("\n[0] 旧の保存だけ（移行・表示は変わらない）");
    const vct = await open(truth.ct);
    const t0 = await tlText(vct, CTT);
    check(t0 === truth.ct.desc, `CT の左上は旧の設定どおり「${truth.ct.desc}」だけ`, t0);
    await shot(vct, "00-legacy-ct");
    const vmr = await open(truth.mr);
    check(vmr === vct, "CT と MR は同じ 2D ビューアのウィンドウにタイルで並ぶ");
    check((await vct.getByTestId("corner-text-tl").count()) === 2, "左上の文字のタイルが 2 つ（CT・MR）");
    const t0m = await tlText(vct, MRT);
    check(t0m === truth.mr.desc, `MR の左上も旧の設定どおり「${truth.mr.desc}」だけ`, t0m);
    check((await page.evaluate(() => localStorage.getItem("graphy.overlayConfig.v2"))) === null, "旧の保存だけでは新しい鍵を書かない");

    console.log("\n[1] 設定画面で CT 専用を作る（実際に操作）");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-target").selectOption("CT");
    check(await page.getByTestId("overlay-tag-topLeft-0").evaluate((e) => (e as HTMLInputElement).readOnly), "専用をオンにする前は共通を読み取り専用で見せる");
    await page.getByTestId("overlay-modality-enable").check();
    await page.getByTestId("overlay-tag-topLeft-0").fill("0018,0060");
    await page.getByTestId("overlay-label-topLeft-0").fill("kV");
    await page.getByTestId("overlay-tag-topLeft-1").fill("00181151");
    await page.getByTestId("overlay-label-topLeft-1").fill("mA");
    // 下の隅の並び（設定画面の上から順＝画像でも上から順）を見るため、左下・右下に 2 行ずつ入れる
    for (const [c, a, b] of [["bottomLeft", "A", "B"], ["bottomRight", "C", "D"]] as const) {
      await page.getByTestId(`overlay-tag-${c}-0`).fill("00180060");
      await page.getByTestId(`overlay-label-${c}-0`).fill(a);
      await page.getByTestId(`overlay-tag-${c}-1`).fill("00181151");
      await page.getByTestId(`overlay-label-${c}-1`).fill(b);
    }
    await page.waitForTimeout(500);
    await shot(page, "01-settings-ct");
    // 見出し欄を足しても 4 隅の欄がダイアログからはみ出さない（右の隅が切れる・横スクロールが出る不具合の再発防止）
    const fit = await page.evaluate(() => {
      const box = document.querySelector('[data-testid="overlay-tag-bottomRight-0"]')?.closest("div[style]")?.parentElement?.getBoundingClientRect();
      const dlg = document.querySelector('[data-testid="settings-dialog"]')?.getBoundingClientRect();
      const scroller = document.querySelector('[data-testid="overlay-target"]')?.closest("div[style*='overflow']") as HTMLElement | null;
      return { right: box?.right ?? -1, dlgRight: dlg?.right ?? -1, hScroll: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : null };
    });
    check(fit.right > 0 && fit.right <= fit.dlgRight && fit.hScroll !== true, "右下の隅の枠がダイアログの内側に収まり、横スクロールが出ない", fit);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("graphy.overlayConfig.v2") ?? "null"));
    check(saved?.enabled?.CT === true && saved?.byModality?.CT?.topLeft?.[0]?.label === "kV", "保存に CT 専用と見出し kV が入った", saved);
    check(saved?.default?.topLeft?.[0]?.tag === "00081030", "共通（旧の設定）は変わらない", saved?.default?.topLeft?.[0]);

    console.log("\n[1b] タグを検索して選ぶ（dcm4che の辞書）／タグ名が見切れない");
    // 右上の欄を使う（左上の kV・mA の検査を乱さない）。使い終わったら空に戻す。
    await page.getByTestId("overlay-tag-pick-topRight-0").click();
    await page.getByTestId("overlay-tag-picker").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByTestId("overlay-tag-search").fill("tubecur");
    await page.getByTestId("overlay-tag-result-00181151").waitFor({ state: "visible", timeout: 5_000 });
    const nShown = await page.locator('[data-testid^="overlay-tag-result-"]').count();
    // 期待値は辞書 API（backend）から独立に数える（検索の実装と同じ式で作らない: 名前に含む語を小文字で数える）
    const dictRes0 = await fetch(`http://127.0.0.1:${driver.ports.http}/api/dicom/tags`);
    check(dictRes0.ok, "辞書 API（/api/dicom/tags）が 2xx", dictRes0.status);
    const dict0 = (await dictRes0.json()) as { tag: string; keyword: string; vr: string }[];
    const expectTags = dict0.filter((e) => e.keyword.toLowerCase().includes("tubecur")).map((e) => e.tag).sort();
    const gotTags = (await page.locator('[data-testid^="overlay-tag-result-"]').evaluateAll((els) => els.map((e) => (e.getAttribute("data-testid") ?? "").replace("overlay-tag-result-", "")))).sort();
    check(expectTags.length >= 1 && expectTags.includes("00181151"), "測る相手: 辞書に XRayTubeCurrent（00181151）がある", expectTags);
    check(JSON.stringify(gotTags) === JSON.stringify(expectTags), `「tubecur」の結果が辞書から数えた期待（${expectTags.length} 件）と一致し、無関係なタグ（KVP など）は出ない`, { nShown, gotTags, expectTags });
    const top = await page.evaluate(() => {
      const c = document.querySelector('[data-testid="overlay-tag-picker"]')!.getBoundingClientRect();
      const el = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
      return !!el?.closest('[data-testid="overlay-tag-picker"]');
    });
    check(top, "検索の窓が設定ダイアログの上に重なっている");
    await shot(page, "01b-tag-picker");
    await page.getByTestId("overlay-tag-result-00181151").click();
    await page.getByTestId("overlay-tag-picker").waitFor({ state: "hidden", timeout: 5_000 });
    check((await page.getByTestId("overlay-tag-topRight-0").inputValue()) === "00181151", "選ぶと右上 1 行目のタグが 00181151 になった");
    check((await page.getByTestId("overlay-keyword-topRight-0").innerText()).includes("XRayTubeCurrent"), "タグ名 XRayTubeCurrent が表示された");
    const saved2 = await page.evaluate(() => JSON.parse(localStorage.getItem("graphy.overlayConfig.v2") ?? "null"));
    check(saved2?.byModality?.CT?.topRight?.[0]?.keyword === "XRayTubeCurrent" && saved2?.byModality?.CT?.topRight?.[0]?.vr === "IS", "保存にも名前と VR（辞書のもの）が入った", saved2?.byModality?.CT?.topRight?.[0]);

    // 辞書でもっとも長い 0018 のキーワードを実行時に引き、その行で全文が読めるか測る
    const longest = dict0.filter((e) => e.tag.startsWith("0018")).sort((a, b) => b.keyword.length - a.keyword.length)[0];
    check(longest.keyword.length >= 30, `測る相手が十分長い（${longest.keyword.length} 文字: ${longest.keyword}）`, longest);
    await page.getByTestId("overlay-tag-pick-topRight-1").click();
    await page.getByTestId("overlay-tag-search").fill(longest.keyword);
    await page.getByTestId(`overlay-tag-result-${longest.tag}`).click();
    const kw = page.getByTestId("overlay-keyword-topRight-1");
    await kw.waitFor({ state: "visible", timeout: 5_000 });
    await shot(page, "01c-long-keyword");
    const fitKw = await kw.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const dlg = document.querySelector('[data-testid="settings-dialog"]')!.getBoundingClientRect();
      const e = el as HTMLElement;
      return { text: e.textContent ?? "", clipped: e.scrollWidth > e.clientWidth + 1, right: r.right, dlgRight: dlg.right, h: r.height, ws: getComputedStyle(e).whiteSpace, to: getComputedStyle(e).textOverflow };
    });
    check(fitKw.text.startsWith(longest.keyword), "長いタグ名が全文表示されている（省略されない）", fitKw);
    check(!fitKw.clipped && fitKw.right <= fitKw.dlgRight && fitKw.h > 0, "長いタグ名が行の外・ダイアログの外にはみ出さず、横にも切れない", fitKw);
    // どの隅も、行の部品（タグ欄・見出し欄・［🔍］）が枠の外へはみ出さない
    const spill = await page.evaluate(() => {
      const out: string[] = [];
      for (const c of ["topLeft", "topRight", "bottomLeft", "bottomRight"]) {
        const box = document.querySelector(`[data-testid="overlay-corner-${c}"]`)?.getBoundingClientRect();
        if (!box) { out.push(`${c}: 枠が無い`); continue; }
        for (let i = 0; i < 5; i++) {
          for (const id of [`overlay-tag-${c}-${i}`, `overlay-label-${c}-${i}`, `overlay-tag-pick-${c}-${i}`]) {
            const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
            if (!r) out.push(`${id}: 無い`);
            else if (r.right > box.right + 0.5 || r.left < box.left - 0.5) out.push(`${id}: right ${r.right} > ${box.right}`);
          }
        }
      }
      return out;
    });
    check(spill.length === 0, "4 隅すべてで、タグ欄・見出し欄・［🔍］が隅の枠の内側に収まる", spill);
    // 使った欄を空に戻す（以降の検査は左上だけを見る）
    await page.getByTestId("overlay-tag-topRight-0").fill("");
    await page.getByTestId("overlay-tag-topRight-1").fill("");
    await page.waitForTimeout(300);
    await closeSettings(page);

    console.log("\n[2] CT は専用、MR は共通（開いている窓にも即時に効く）");
    const t2 = await waitTl(vct, CTT, (t) => t.includes("kV: 120"));
    check(t2 === "kV: 120\nmA: 250", "CT の左上が「kV: 120」「mA: 250」（この 2 行だけ）", t2);
    // 隅の並び: DOM の順と、画面上の y 座標の順の両方が「上から A・B」。下端寄せ（最後の行がタイルの下端に近い）
    // 画像の枠の下端は、位置が変わらない右下の文字の親で測る（左下はスケールバーと同じ積み上げ枠に入りうる）
    const frameBottom = await vct.getByTestId("corner-text-br").nth(CTT).evaluate((el) => el.parentElement!.getBoundingClientRect().bottom);
    for (const [corner, a, b] of [["bl", "A: 120", "B: 250"], ["br", "C: 120", "D: 250"], ["tl", "kV: 120", "mA: 250"]] as const) {
      const g = await vct.getByTestId(`corner-text-${corner}`).nth(CTT).evaluate((el, frameBottom) => {
        const rows = Array.from(el.children) as HTMLElement[];
        const tileBottom = frameBottom;
        return { texts: rows.map((r) => r.textContent), ys: rows.map((r) => r.getBoundingClientRect().top), lastBottom: rows.length ? rows[rows.length - 1].getBoundingClientRect().bottom : -1, tileBottom };
      }, frameBottom);
      check(g.texts[0] === a && g.texts[1] === b && g.ys[0] < g.ys[1], `${corner}: 上から「${a}」「${b}」の順（DOM も画面の y も）`, g);
      if (corner !== "tl") check(g.tileBottom - g.lastBottom < 40 && g.tileBottom - g.lastBottom >= 0, `${corner}: 最後の行が下端に寄っている（余白 ${(g.tileBottom - g.lastBottom).toFixed(1)}px）`, g);
    }
    // スケールバーと左下の文字: 重ならない（矩形が交わらない）／バーが文字より上／左下と右下の最下行の下端がそろう
    type Rc = { l: number; t: number; r: number; b: number };
    type Geo = { bar: Rc | null; rowsBl: Rc[]; lastBr: Rc | null; frame: Rc | null };
    // 文字列で渡す（tsx の変換がページ内の関数に __name を足して、ページ側で未定義になるため）
    const geo = async (idx: number): Promise<Geo> =>
      vct.evaluate(`(() => {
        var idx = ${idx};
        function q(id) { return document.querySelectorAll('[data-testid="' + id + '"]')[idx]; }
        function r(e) { var b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; }
        var bar = q("scale-bar"), bl = q("corner-text-bl"), br = q("corner-text-br"), tl = q("corner-text-tl");
        return {
          bar: bar ? r(bar) : null,
          rowsBl: bl ? Array.prototype.map.call(bl.children, r) : [],
          lastBr: br && br.lastElementChild ? r(br.lastElementChild) : null,
          frame: tl ? r(tl.parentElement) : null,
        };
      })()`) as Promise<Geo>;
    const gct = await geo(CTT);
    const hit = (a: { l: number; t: number; r: number; b: number }, b: { l: number; t: number; r: number; b: number }) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    check(!!gct.bar && gct.rowsBl.length === 2, "CT: スケールバーと左下 2 行が出ている", gct);
    check(!!gct.bar && gct.rowsBl.every((rw) => !hit(gct.bar!, rw)), "CT: スケールバーが左下のどの行とも重ならない", gct);
    check(!!gct.bar && gct.rowsBl.length > 0 && gct.bar.b <= gct.rowsBl[0].t + 0.5, "CT: スケールバーが左下の文字より上", gct);
    check(!!gct.lastBr && gct.rowsBl.length > 0 && Math.abs(gct.lastBr.b - gct.rowsBl[gct.rowsBl.length - 1].b) <= 1, "CT: 左下と右下の最下行の下端がそろう", gct);
    await shot(vct, "02-ct-dedicated");
    const t2m = await tlText(vct, MRT);
    check(t2m === truth.mr.desc && !t2m.includes("kV"), "MR は共通のまま（kV が出ない＝負例）", t2m);
    const gmr = await geo(MRT);
    console.log("  MR 左下が空のときのスケールバー位置:", JSON.stringify(gmr.bar && gmr.frame ? { left: gmr.bar.l - gmr.frame.l, bottom: gmr.frame.b - gmr.bar.b } : null));
    check(gmr.rowsBl.length === 0 && !!gmr.bar && !!gmr.frame, "MR: 左下は空でスケールバーは出ている", gmr);
    check(!!gmr.bar && !!gmr.frame && Math.abs(gmr.bar.l - gmr.frame.l - 12) <= 1 && Math.abs(gmr.frame.b - gmr.bar.b - 12) <= 1, "MR: 左下が空のとき、スケールバーは枠の左 12px・下 12px（従来どおり）", gmr);
    await shot(vct, "02-ct-and-mr-tiles");

    console.log("\n[3] 専用をオフ→共通に戻る／オンに戻すと専用が復帰（内容は保持）");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-target").selectOption("CT");
    await page.getByTestId("overlay-modality-enable").uncheck();
    await page.waitForTimeout(300);
    const t3 = await waitTl(vct, CTT, (t) => t === truth.ct.desc);
    check(t3 === truth.ct.desc, "オフにすると CT が共通（StudyDescription）に戻る", t3);
    check((await page.getByTestId("overlay-label-topLeft-0").inputValue()) === "", "オフ中は共通の内容を読み取り専用で見せる（見出しは空）");
    await page.getByTestId("overlay-modality-enable").check();
    const t3b = await waitTl(vct, CTT, (t) => t.includes("kV: 120"));
    check(t3b === "kV: 120\nmA: 250", "オンに戻すと専用が復帰（見出し・項目が保持されていた）", t3b);
    await closeSettings(page);

    console.log("\n[4] リセットで専用ごと初期状態");
    await openSettingsOverlay(page);
    await page.getByTestId("overlay-reset").click();
    await page.waitForTimeout(300);
    const gone = await page.evaluate(() => [localStorage.getItem("graphy.overlayConfig.v2"), localStorage.getItem("graphy.overlayConfig")]);
    check(gone[0] === null && gone[1] === null, "新旧の保存がどちらも消えた", gone);
    await closeSettings(page);
    const t4 = await waitTl(vct, CTT, (t) => t.includes("OVL"));
    check(t4.includes("OVL SYNTH") && !t4.includes("kV"), "CT の左上が既定（患者名など）に戻った", t4);
    await shot(vct, "04-reset-ct");
    check((await tlText(vct, MRT)).includes("OVL SYNTH") && !(await tlText(vct, MRT)).includes("kV"), "MR のタイルも既定（患者名など）", await tlText(vct, MRT));
    await vct.close({ runBeforeUnload: true });

    console.log("\n[5] 回帰: タグビューワの検索ハイライト（強調の部品を共有したため）");
    await page.locator(`[data-testid="study-row-${truth.ct.studyUid}"]`).click();
    await page.locator(`[data-testid="series-row-${truth.ct.seriesUid}"]`).click();
    await page.getByTestId("toolbar-tag-viewer-btn").click();
    const tv = page.getByTestId("tag-viewer-dialog");
    await tv.waitFor({ state: "visible", timeout: 10_000 });
    const tvTable = page.getByTestId("tag-viewer-table");
    await tvTable.waitFor({ state: "visible", timeout: 15_000 });
    const tvRows = await tvTable.locator("tbody tr").count();
    check(tvRows > 10, "タグビューワに属性の行が出る", tvRows);
    await page.getByTestId("tag-viewer-search-input").fill("PatientName");
    await page.waitForTimeout(300);
    const marks = await tvTable.locator("tbody tr mark").evaluateAll((els) => els.map((e) => e.textContent));
    check(marks.length >= 1 && marks.every((m) => m?.toLowerCase() === "patientname"), "「PatientName」の一致箇所が強調される（<mark> の中身が検索語どおり）", marks);
    await shot(page, "05-tag-viewer-highlight");
    // 撮影一式の画像の大きさ（窓ごとに 1 種類であること。途中でモニター構成が変わると 2 倍の画像が混ざる）
    for (const w of ["main", "viewer"]) {
      const n = [...sizes].filter((x) => x.startsWith(w + ":")).length;
      check(n === 1, `${w} の撮影の大きさが一定`, [...sizes]);
    }
  } finally {
    await driver.stop();
  }
  process.exitCode = summary() === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
