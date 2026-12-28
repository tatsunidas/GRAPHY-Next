/**
 * オープンデータ Hub プラグイン（vis-open-data-hub）の実機検証。**実際の配布元（Zenodo・TCIA・Kaggle）へ通信する。**
 *
 * 見ること（プラグインの画面を、利用者と同じ順に操作する）:
 *   1. メイン画面の「プラグイン」メニューから窓が開き、カタログが出る（既定のまま）。
 *   2. 通信先の確認で取り消すと、取得できず、理由が出る（配布元へは出ない）。
 *   3. カタログの 1 件を取得 → 本体の取り込みの確認で取り消す → 取り込まれない。
 *   4. もう一度取得 → 取り込む → 画面の枚数が、本体の一覧（/api/studies）とカタログの枚数に一致。状態が「手元にあり」。
 *   5. 「手元のデータ」に出る。本体で検査を消して照会し直すと「削除済み」。
 *   6. Zenodo の検索（実通信）→ 1 ファイルを取得（md5 で照合）→ 取り込み。
 *   7. TCIA の一覧をたどれる。Kaggle の検索（キーなし。断られたら未達）。
 *   7b. 同じ検査（Study）の 2 本のシリーズ: 1 本だけ取得しても、もう 1 本は「未取得」のまま。枚数はシリーズごと。
 *       片方を本体で消すと、そのシリーズだけ「削除済み」になる（本体にシリーズの照会が無ければ未達）。
 *   8. 本体が、プラグインの AI ツール 2 つを受け付けている。
 *
 * 使い方（プラグインを先にビルドしておく: `npm run build`）:
 *   GRAPHY_ODH_PLUGIN_DIR=<プラグインのリポジトリ> \
 *   GRAPHY_AUTOMATOR_HTTP_PORT=28741 GRAPHY_AUTOMATOR_SCP_PORT=28742 GRAPHY_AUTOMATOR_VITE_PORT=28743 \
 *   npx tsx src/spike/openDataHubCheck.ts
 */
import fs from "node:fs";
import path from "node:path";
import type { Locator } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "open-data-hub");
const PLUGIN_ID = "vis-open-data-hub";
/** Zenodo の検索に使うレコード（CC BY 4.0・小さな DICOM の 1 ファイルが多数）。 */
const ZENODO_QUERY = "recid:6572885";
/** 画面の文から「画像 N 枚」の N を取り出す（日本語・英語のどちらの表示でも）。 */
const imagesIn = (text: string): number => Number((/画像 (\d+) 枚/.exec(text) ?? /(\d+) image/.exec(text))?.[1] ?? -1);

interface StudyRow {
  studyInstanceUid: string;
  numberOfInstances?: number;
  instanceCount?: number;
  images?: number;
}

async function main(): Promise<void> {
  const pluginDir = process.env.GRAPHY_ODH_PLUGIN_DIR;
  if (!pluginDir || !fs.existsSync(path.join(pluginDir, "plugin.json"))) throw new Error("GRAPHY_ODH_PLUGIN_DIR（プラグインのリポジトリ）を設定してください");
  // 古い ui.js を掴まない: ソースより新しいこと
  const uiTime = fs.statSync(path.join(pluginDir, "ui.js")).mtimeMs;
  const newestSrc = Math.max(...walk(path.join(pluginDir, "src")).map((p) => fs.statSync(p).mtimeMs), fs.statSync(path.join(pluginDir, "catalog.json")).mtimeMs);
  if (uiTime < newestSrc) throw new Error("ui.js がソースより古い。プラグインで npm run build を実行してください");
  const catalog = JSON.parse(fs.readFileSync(path.join(pluginDir, "catalog.json"), "utf8")) as {
    datasets: { id: string; title: string; expectedInstances: number; studyInstanceUIDs: string[]; seriesInstanceUIDs?: string[]; license: { name: string } }[];
  };
  const item = catalog.datasets[0];

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(pluginDir, n), path.join(dst, n));

  const { check, summary } = createChecker();
  let pending = 0;
  const notReached = (what: string) => {
    pending++;
    console.log(`  [未達] ${what}`);
  };
  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    const rendererErrors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") rendererErrors.push(m.text());
    });
    await resetDb(driver.ports.http);
    // 日本語の表示で通す（文字の見え方も画面で確かめる）
    await page.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    const api = `http://localhost:${driver.ports.http}`;
    const studies = async (): Promise<StudyRow[]> => {
      const r = await fetch(`${api}/api/studies`);
      if (!r.ok) throw new Error(`/api/studies ${r.status}`);
      const j = (await r.json()) as StudyRow[] | { content: StudyRow[] };
      return Array.isArray(j) ? j : j.content;
    };
    const instancesOf = async (uid: string): Promise<number> => {
      const r = await fetch(`${api}/api/plugins/${PLUGIN_ID}/studies/lookup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyInstanceUIDs: [uid] }) });
      if (!r.ok) throw new Error(`lookup ${r.status}`);
      return ((await r.json()) as { studies: { instances: number }[] }).studies[0].instances;
    };

    // 通信先の確認（main のネイティブのダイアログ）を差し替える: 0 = 許可、1 = 取り消す
    await driver.app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __netDialogs: { message?: string; detail?: string }[]; __netAnswer: number };
      g.__netDialogs = [];
      g.__netAnswer = 1;
      dialog.showMessageBoxSync = ((...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string; detail?: string };
        g.__netDialogs.push({ message: opts.message, detail: opts.detail });
        return g.__netAnswer;
      }) as unknown as typeof dialog.showMessageBoxSync;
    });
    const dialogs = () => driver.app.evaluate(() => (globalThis as unknown as { __netDialogs: { message?: string; detail?: string }[] }).__netDialogs);
    const answer = (n: number) => driver.app.evaluate((_e, v) => void ((globalThis as unknown as { __netAnswer: number }).__netAnswer = v), n);

    // --- 1. 開く（既定のまま） ---
    console.log("\n[1] 窓を開く・カタログ");
    const listed = (await (await fetch(`${api}/api/plugins`)).json()) as { id: string; aiTools?: { name: string; effect: string }[]; network?: { hosts: string[] } }[];
    const me = listed.find((p) => p.id === PLUGIN_ID);
    check(!!me, "本体がプラグインを読み込んでいる");
    check(JSON.stringify(me?.network?.hosts) === JSON.stringify(["zenodo.org", "services.cancerimagingarchive.net", "www.kaggle.com", "storage.googleapis.com"]), "通信先の宣言が、本体に受け付けられている", me?.network);
    check(JSON.stringify(me?.aiTools?.map((t) => `${t.name}:${t.effect}`)) === JSON.stringify(["open_data_catalog:read", "open_data_local_status:read"]), "AI ツール 2 つ（読み取り）が、本体に受け付けられている", me?.aiTools);

    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    const hub = page.locator('.graphy-plugin-window [data-testid="odh-root"]');
    await hub.waitFor({ state: "visible", timeout: 20_000 });
    rendererErrors.length = 0; // ここから先（プラグインの窓を開いた後）のエラーを見る
    const card = (key: string): Locator => hub.locator(`[data-testid="odh-card"][data-key="${key}"]`);
    const KEY = `catalog:${item.id}`;
    await card(KEY).waitFor({ state: "visible", timeout: 10_000 });
    check((await hub.getByTestId("odh-card").count()) === catalog.datasets.length, "カタログの全件が出る");
    check((await card(KEY).getByTestId("odh-status").getAttribute("data-status")) === "not-acquired", "初めは未取得");
    check((await card(KEY).getByTestId("odh-license").innerText()) === item.license.name, "ライセンスが出る");
    check((await dialogs()).length === 0, "開いただけでは、通信先の確認は出ない（通信していない）");
    await page.screenshot({ path: path.join(OUT_DIR, "01-catalog.png") });

    const startAcquire = async (c: Locator): Promise<void> => {
      await c.getByTestId("odh-acquire").click();
      await c.getByTestId("odh-confirm-check").check();
      await c.getByTestId("odh-confirm-go").click();
    };
    const result = async (c: Locator, timeout = 120_000): Promise<{ kind: string | null; text: string }> => {
      const r = c.getByTestId("odh-result");
      await r.waitFor({ state: "visible", timeout });
      return { kind: await r.getAttribute("data-kind"), text: await r.innerText() };
    };

    // --- 2. 通信先の確認で取り消す ---
    console.log("\n[2] 通信先の確認で取り消す");
    await card(KEY).getByTestId("odh-acquire").click();
    await page.screenshot({ path: path.join(OUT_DIR, "02-confirm.png") });
    check(await card(KEY).getByTestId("odh-confirm-go").isDisabled(), "利用条件の確認にチェックするまで、取得を始められない");
    await card(KEY).getByTestId("odh-confirm-cancel").click();
    await startAcquire(card(KEY));
    const denied = await result(card(KEY));
    const d1 = await dialogs();
    check(d1.length === 1, "通信先の確認が 1 回出る", d1.length);
    check(["zenodo.org", "services.cancerimagingarchive.net", "www.kaggle.com", "storage.googleapis.com"].every((h) => `${d1[0]?.message} ${d1[0]?.detail}`.includes(h)), "確認に、通信先の 4 つが全部出る", d1[0]);
    check(denied.kind === "warn" && /許可されませんでした|was not allowed/.test(denied.text), "断ると、何を断ったかが出る", denied);
    check((await studies()).length === 0, "🔴 取り消したら、何も取り込まれない");

    // --- 3. 取り込みの確認で取り消す ---
    console.log("\n[3] 取り込みの確認で取り消す");
    await answer(0);
    await startAcquire(card(KEY));
    const consent = page.getByTestId("plugin-net-import-consent");
    await consent.waitFor({ state: "visible", timeout: 120_000 });
    const consentText = await consent.innerText();
    check(consentText.includes("Open Data Hub") && consentText.includes(item.title), "本体の取り込みの確認に、プラグイン名とデータ名が出る", consentText.slice(0, 200));
    await page.screenshot({ path: path.join(OUT_DIR, "03-import-consent.png") });
    await page.getByTestId("plugin-net-import-consent-cancel").click();
    const cancelled = await result(card(KEY));
    check(cancelled.kind === "warn" && /^(取り消しました。|Cancelled\.)$/.test(cancelled.text.trim()), "取り消しは、エラーではなく「取り消しました」と出る", cancelled);
    check((await studies()).length === 0, "🔴 取り込みを取り消したら、検査は増えない");
    check((await card(KEY).getByTestId("odh-status").getAttribute("data-status")) === "not-acquired", "状態は未取得のまま");

    // --- 4. 取得して取り込む ---
    console.log("\n[4] 取得して取り込む（TCIA・実通信）");
    await startAcquire(card(KEY));
    await consent.waitFor({ state: "visible", timeout: 120_000 });
    await page.getByTestId("plugin-net-import-consent-ok").click();
    const done = await result(card(KEY));
    check(done.kind === "ok", "取り込みが成功として出る", done);
    const shown = imagesIn(done.text);
    const after = await studies();
    check(after.length === 1 && after[0].studyInstanceUid === item.studyInstanceUIDs[0], "本体の一覧に、カタログが言う検査（Study Instance UID）が 1 件入った", after.map((s) => s.studyInstanceUid));
    const inCore = await instancesOf(item.studyInstanceUIDs[0]);
    check(shown === item.expectedInstances && inCore === item.expectedInstances, `画面の枚数（${shown}）・本体の枚数（${inCore}）・カタログの枚数（${item.expectedInstances}）が一致`);
    check(new RegExp(`(枚数を確かめました: |Image count checked: )${item.expectedInstances}`).test(done.text) && !/照合したファイル|verified by checksum/.test(done.text), "枚数で確かめたと出る（チェックサムで照合したとは書かない）", done.text);
    check((await card(KEY).getByTestId("odh-status").getAttribute("data-status")) === "present", "状態が「手元にあり」になる");
    check((await dialogs()).length === 2, "通信先の確認は、許した後は出し直さない", (await dialogs()).length);
    await card(KEY).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(OUT_DIR, "04-acquired.png") });

    // --- 5. 手元のデータ ---
    console.log("\n[5] 手元のデータ・本体で消すと削除済み");
    await hub.getByTestId("odh-tab-local").click();
    const local = hub.locator(`[data-testid="odh-local-card"][data-key="${KEY}"]`);
    await local.waitFor({ state: "visible", timeout: 10_000 });
    check((await hub.getByTestId("odh-local-card").count()) === 1, "記録が 1 件");
    check((await local.getByTestId("odh-status").getAttribute("data-status")) === "present", "手元にあり");
    check(imagesIn(await local.getByTestId("odh-local-detail").innerText()) === item.expectedInstances, "枚数が出る", await local.getByTestId("odh-local-detail").innerText());
    await page.screenshot({ path: path.join(OUT_DIR, "05-local.png") });
    const del = await fetch(`${api}/api/studies/${encodeURIComponent(item.studyInstanceUIDs[0])}`, { method: "DELETE" });
    check(del.ok && (await studies()).length === 0, "（準備）本体で検査を消した", del.status);
    await hub.getByTestId("odh-refresh").click();
    await page.waitForFunction((k) => document.querySelector(`[data-testid="odh-local-card"][data-key="${k}"] [data-testid="odh-status"]`)?.getAttribute("data-status") === "removed", KEY, { timeout: 10_000 }).catch(() => undefined);
    check((await local.getByTestId("odh-status").getAttribute("data-status")) === "removed", "🔴 本体で消すと「削除済み」になる（記録ではなく本体の照会で決まる）");
    await page.screenshot({ path: path.join(OUT_DIR, "06-removed.png") });

    // 記録は、本体のプラグイン設定に保存されている
    const saved = (await (await fetch(`${api}/api/plugins/${PLUGIN_ID}/settings`)).json()) as { acquired?: { key: string }[] };
    check(JSON.stringify(saved.acquired?.map((r) => r.key)) === JSON.stringify([KEY]), "記録が、本体のプラグイン設定に保存されている", saved);
    const settingsText = JSON.stringify(saved);
    check(!/PatientName|patientName|PatientID/.test(settingsText), "記録に患者の項目は無い");

    // --- 6. Zenodo の検索と取得 ---
    console.log("\n[6] Zenodo の検索・取得（実通信）");
    if (!(await hub.isVisible())) {
      await page.getByTestId("mainscreen-menu-plugins").click();
      await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
      await hub.waitFor({ state: "visible", timeout: 20_000 });
    }
    await hub.getByTestId("odh-tab-search").click();
    await hub.getByTestId("odh-query").fill(ZENODO_QUERY);
    await hub.getByTestId("odh-search").click();
    const zcard = card("zenodo:6572885");
    const found = await zcard.waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false);
    if (!found) {
      const err = await hub.getByTestId("odh-search-error").innerText().catch(() => "");
      check(false, "Zenodo の検索結果が出る", err);
    } else {
      check((await zcard.getByTestId("odh-license").innerText()) === "cc-by-4.0", "ライセンスが出る（cc-by-4.0）");
      const fileRows = zcard.locator(".odh-file");
      check((await fileRows.count()) === 40, "ファイルは上限（40 件）まで出て、残りは件数で知らせる", await fileRows.count());
      check((await zcard.locator(".odh-file input:checked").count()) === 1, "既定で選ばれるのは 1 ファイルだけ");
      const fileName = await zcard.locator(".odh-file:has(input:checked) .odh-file-name").innerText();
      await zcard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(OUT_DIR, "07-zenodo-search.png") });
      const before = (await studies()).length;
      await startAcquire(zcard);
      await consent.waitFor({ state: "visible", timeout: 120_000 });
      await page.getByTestId("plugin-net-import-consent-ok").click();
      const z = await result(zcard);
      check(z.kind === "ok", `Zenodo の 1 ファイル（${fileName}）を取得・取り込み`, z);
      check(/(照合したファイル|verified by checksum): 1\/1/.test(z.text), "チェックサム（md5）で照合したと出る", z.text);
      check((await studies()).length === before + 1, "本体の検査が 1 件増えた");
      check((await zcard.getByTestId("odh-status").getAttribute("data-status")) === "present", "状態が「手元にあり」");
      await zcard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(OUT_DIR, "08-zenodo-acquired.png") });
    }

    // --- 7. TCIA の一覧・Kaggle の検索 ---
    console.log("\n[7] TCIA の一覧・Kaggle の検索（実通信）");
    await hub.getByTestId("odh-source").selectOption("tcia");
    await hub.getByTestId("odh-tcia-load").click();
    const cols = hub.getByTestId("odh-tcia-collections");
    await cols.waitFor({ state: "visible", timeout: 60_000 });
    const nCols = await cols.locator("button").count();
    check(nCols > 50, `TCIA のコレクションの一覧が出る（${nCols} 件）`);
    await hub.getByTestId("odh-tcia-filter").fill("Prostate-MRI-US-Biopsy");
    await cols.locator("button", { hasText: /^Prostate-MRI-US-Biopsy$/ }).click();
    const st = hub.getByTestId("odh-tcia-studies");
    await st.waitFor({ state: "visible", timeout: 90_000 });
    check((await st.locator("button").count()) === 200, "検査の一覧が出る（表示は 200 件まで）", await st.locator("button").count());
    await st.locator("button").first().click();
    await hub.locator('[data-testid="odh-card"][data-key^="tcia:"]').first().waitFor({ state: "visible", timeout: 60_000 });
    const sCards = hub.locator('[data-testid="odh-card"][data-key^="tcia:"]');
    check((await sCards.count()) >= 1, `シリーズが出る（${await sCards.count()} 件）`);
    check((await sCards.first().getByTestId("odh-license").innerText()).includes("Creative Commons"), "シリーズにライセンスが出る");
    await page.screenshot({ path: path.join(OUT_DIR, "09-tcia-series.png") });

    // --- 7b. 同じ検査の 2 本のシリーズ ---
    console.log("\n[7b] 同じ検査の 2 本のシリーズ（TCIA・実通信）");
    const STUDY = item.studyInstanceUIDs[0];
    const SERIES = item.seriesInstanceUIDs?.[0];
    const hostHasFindSeries = (await fetch(`${api}/api/plugins/${PLUGIN_ID}/series/lookup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesInstanceUIDs: ["1.2.3"] }) })).ok;
    if (!SERIES || !hostHasFindSeries) {
      notReached(`同じ検査の 2 本のシリーズ（カタログにシリーズの UID が無い、または本体にシリーズの照会が無い: series=${!!SERIES} host=${hostHasFindSeries}）`);
    } else {
      type SeriesRow = { seriesInstanceUid: string; numberOfInstances: number };
      const seriesInCore = async (): Promise<Map<string, number>> => {
        const r = await fetch(`${api}/api/studies/${encodeURIComponent(STUDY)}/series`);
        return new Map(r.ok ? ((await r.json()) as SeriesRow[]).map((x) => [x.seriesInstanceUid, x.numberOfInstances]) : []);
      };
      const statusOf = (c: Locator) => c.getByTestId("odh-status").getAttribute("data-status");
      check((await seriesInCore()).size === 0, "（前提）この検査のシリーズは、まだ手元に 1 本も無い", [...(await seriesInCore())]);
      // カタログの 1 件と同じ検査を、TCIA の一覧から開く（被検者の番号で絞る）
      await hub.getByTestId("odh-tcia-back").click();
      const subject = /Biopsy[- ](\d{4})/.exec(item.title)?.[1] ?? "";
      const studyFilter = hub.getByTestId("odh-tcia-study-filter");
      await studyFilter.fill(subject);
      await studyFilter.press("Enter");
      const target = card(`tcia:${SERIES}`);
      let opened = false;
      const nStudies = await hub.getByTestId("odh-tcia-studies").locator("button").count();
      for (let i = 0; i < Math.min(nStudies, 8) && !opened; i++) {
        await hub.getByTestId("odh-tcia-studies").locator("button").nth(i).click();
        await hub.locator('[data-testid="odh-card"][data-key^="tcia:"]').first().waitFor({ state: "visible", timeout: 60_000 });
        opened = (await target.count()) === 1;
        if (!opened) await hub.getByTestId("odh-tcia-back").click();
      }
      check(opened, `カタログの 1 件と同じ検査を、TCIA の一覧から開けた（被検者 ${subject}・検査 ${nStudies} 件）`);
      if (opened) {
        const keys = await sCards.evaluateAll((els) => els.map((e) => ({ key: (e as HTMLElement).dataset.key ?? "", text: (e as HTMLElement).innerText })));
        const siblings = keys
          .filter((k) => k.key !== `tcia:${SERIES}`)
          .map((k) => ({ key: k.key, uid: k.key.slice(5), images: Number(/(\d+) images/.exec(k.text)?.[1] ?? -1) }))
          .filter((k) => k.images > 0)
          .sort((a, b) => a.images - b.images);
        check(siblings.length >= 1, `同じ検査に、ほかのシリーズがある（${siblings.length} 本）`);
        const sib = siblings[0];
        const sibCard = card(sib.key);
        check((await statusOf(target)) === "not-acquired" && (await statusOf(sibCard)) === "not-acquired", "初めは、どちらのシリーズも未取得");

        // 1 本目（ほかのシリーズの中でいちばん枚数の少ないもの）だけ取得する
        await startAcquire(sibCard);
        await consent.waitFor({ state: "visible", timeout: 180_000 });
        await page.getByTestId("plugin-net-import-consent-ok").click();
        const r1 = await result(sibCard, 180_000);
        check(r1.kind === "ok", `1 本目のシリーズ（配布元の枚数 ${sib.images}）を取得・取り込み`, r1);
        let inCore = await seriesInCore();
        check(inCore.size === 1 && inCore.get(sib.uid) === sib.images, `本体のシリーズの一覧に 1 本だけ入り、枚数が配布元の枚数（${sib.images}）と一致`, [...inCore]);
        check(imagesIn(r1.text) === sib.images, `画面の枚数（${imagesIn(r1.text)}）が、そのシリーズの枚数と一致`, r1.text);
        check((await statusOf(sibCard)) === "present", "取得したシリーズは「手元にあり」");
        check((await statusOf(target)) === "not-acquired", "🔴 同じ検査の、取得していないシリーズは「未取得」のまま（検査があるだけで「手元にあり」と出さない）", await statusOf(target));
        await target.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(OUT_DIR, "09b-one-of-two-series.png") });
        // カタログの 1 件（同じシリーズ・前の段で取り込んで本体で消した記録）も「削除済み」のまま
        await hub.getByTestId("odh-tab-catalog").click();
        check((await statusOf(card(KEY))) === "removed", "🔴 カタログの 1 件（前に取り込んで消したシリーズ）は、同じ検査の別のシリーズが入っても「削除済み」のまま", await statusOf(card(KEY)));
        await hub.getByTestId("odh-tab-search").click();
        await target.waitFor({ state: "visible", timeout: 10_000 });

        // 2 本目（カタログと同じシリーズ）も取得する
        await startAcquire(target);
        await consent.waitFor({ state: "visible", timeout: 180_000 });
        await page.getByTestId("plugin-net-import-consent-ok").click();
        const r2 = await result(target, 180_000);
        check(r2.kind === "ok", "2 本目のシリーズを取得・取り込み", r2);
        inCore = await seriesInCore();
        check(inCore.size === 2 && inCore.get(SERIES) === item.expectedInstances && inCore.get(sib.uid) === sib.images, "本体に 2 本とも入り、それぞれの枚数が配布元の枚数と一致", [...inCore]);
        check(imagesIn(r2.text) === item.expectedInstances, `🔴 2 本目の画面の枚数（${imagesIn(r2.text)}）は、そのシリーズの枚数（${item.expectedInstances}）。検査全体（${item.expectedInstances + sib.images}）ではない`, r2.text);
        check(!/より少ない|fewer/.test(r2.text) && new RegExp(`(枚数を確かめました: |Image count checked: )${item.expectedInstances}`).test(r2.text), "2 本目も、期待した枚数どおりと出る", r2.text);
        check((await statusOf(target)) === "present" && (await statusOf(sibCard)) === "present", "2 本とも「手元にあり」");
        await page.screenshot({ path: path.join(OUT_DIR, "09c-two-series.png") });

        // 1 本目だけを本体で消す
        const delS = await fetch(`${api}/api/series/${encodeURIComponent(STUDY)}/${encodeURIComponent(sib.uid)}`, { method: "DELETE" });
        inCore = await seriesInCore();
        check(delS.ok && inCore.size === 1 && inCore.has(SERIES), "（準備）本体で 1 本目のシリーズだけを消した", { status: delS.status, left: [...inCore] });
        await hub.getByTestId("odh-tab-local").click();
        await hub.getByTestId("odh-refresh").click();
        const localOf = (key: string): Locator => hub.locator(`[data-testid="odh-local-card"][data-key="${key}"]`);
        await page.waitForFunction((k) => document.querySelector(`[data-testid="odh-local-card"][data-key="${k}"] [data-testid="odh-status"]`)?.getAttribute("data-status") === "removed", sib.key, { timeout: 10_000 }).catch(() => undefined);
        check((await statusOf(localOf(sib.key))) === "removed", "🔴 消したシリーズの記録は「削除済み」（同じ検査が残っていても）", await statusOf(localOf(sib.key)));
        check((await statusOf(localOf(`tcia:${SERIES}`))) === "present", "🔴 残したシリーズの記録は「手元にあり」のまま（「一部だけ」にならない）", await statusOf(localOf(`tcia:${SERIES}`)));
        const detail = await localOf(`tcia:${SERIES}`).getByTestId("odh-local-detail").innerText();
        check(imagesIn(detail) === item.expectedInstances && /(シリーズ|series) 1\/1/.test(detail), "残したシリーズの詳細は、シリーズ 1/1 とそのシリーズの枚数", detail);
        await page.screenshot({ path: path.join(OUT_DIR, "09d-one-series-removed.png") });
        await hub.getByTestId("odh-tab-search").click();
      }
    }

    await hub.getByTestId("odh-source").selectOption("kaggle");
    await hub.getByTestId("odh-query").fill("dicom");
    await hub.getByTestId("odh-search").click();
    const kcards = hub.locator('[data-testid="odh-card"][data-key^="kaggle:"]');
    const kOk = await kcards.first().waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false);
    if (kOk) {
      check((await kcards.count()) >= 1, `Kaggle の検索結果が出る（キーなし・${await kcards.count()} 件）`);
      await page.screenshot({ path: path.join(OUT_DIR, "10-kaggle-search.png") });
    } else {
      notReached(`Kaggle の検索（キーなしでは応答しなかった）: ${await hub.getByTestId("odh-search-error").innerText().catch(() => "")}`);
    }
    notReached("Kaggle の取得（キーつき・大きなデータセット）は通していない");

    // 通信先の確認を断ったときの 403 は、本体が意図して返すもの
    const pluginErrors = rendererErrors.filter((e) => !/status of 403/.test(e));
    check(pluginErrors.length === 0, "画面のエラー（console.error）が無い", pluginErrors.slice(0, 3));
  } finally {
    await driver.stop();
  }
  const failed = summary();
  console.log(`未達 ${pending}`);
  if (failed > 0) process.exitCode = 1;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
