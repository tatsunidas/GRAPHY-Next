/*
 * アシスタントの「施設の資料」モード（段 1。LLM なし）の実アプリ検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=… GRAPHY_AUTOMATOR_SCP_PORT=… GRAPHY_AUTOMATOR_VITE_PORT=… npx tsx src/spike/facilityAskCheck.ts
 * 前提: backend jar（再ビルド済み）。専用ポートで他のセッションと分ける。
 *
 *   [1] 未設定: 切り替えが出ない（前回の保存を開始時に消す）
 *   [2] 設定ファイルを指す → 切り替えが出る
 *   [3] 対照: 製品の使い方で送ると、偽の AI サーバーに要求が届く（検査が「いつも 0」でないこと）
 *   [4] 施設の資料で質問 → カードが出る。偽サーバーへの要求は 0 件のまま。［開く］が main の openExternal に設定の URL で届く
 *   [5] 資料に無い質問 → 「該当なし」と連絡先。偽サーバーへの要求は 0 件のまま
 *   [6] 設定ファイルを書き換える（再起動しない）→ 次の質問が更新後の内容で答える
 *   [6b] AI で要約（ローカル宛）: カード＋要約。偽サーバーが受けた本文は「資料の断片＋質問」の 2 つだけで、製品マニュアルの語・当たらなかった項目を含まない
 *   [6c] 偽サーバーが偽の URL・画像つきの返答を返す → 偽の URL は押せず、画像の要求は外へ出ない。設定の URL は押せて openExternal に届く
 *   [6d] 資料に無い質問は、要約オンでも偽サーバーへの要求が増えない
 *   [6e] 外部宛（非 loopback）: 確認が出る。［やめる］で要求 0・カードだけ。［送信する］で 1 回、2 回目は確認なし
 *   [7] MCP: get_facility_resources が設定の項目をすべて返す（リンクの URL が一致）。MCP をオフにすると呼べない
 *   [8] 通信: 本体と偽サーバー（loopback）以外へのリクエストが 0 件
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const { check, summary } = createChecker();
const OUT = path.join(AUTOMATOR_ROOT, ".results", "facility-ask-check");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const URL_HEAD = "https://intranet.example.org/protocols/mri-head";

const cfg = (headTitle: string, extra: object[] = []) => JSON.stringify({
  schemaVersion: 1,
  title: "放射線科 院内資料",
  updatedAt: "2026-11-18",
  contact: "mailto:rad-info@example.org",
  groups: [
    { id: "contacts", title: "連絡先", items: [
      { id: "duty-phone", type: "card", title: "当直・緊急の連絡先", body: "放射線科の当直の内線は 1234。時間外の緊急の撮影依頼は、まず当直の技師へ電話する。", note: "平日 17:00 から翌朝 8:30" },
      { id: "it-help", type: "card", title: "システム障害のときの連絡", body: "PACS・レポートシステムが使えないときは、情報システム課の内線 5678 へ。" },
    ] },
    { id: "protocols", title: "撮影プロトコル", items: [], groups: [
      { id: "mri", title: "MRI", items: [
        { id: "mri-head", type: "link", title: headTitle, url: URL_HEAD, note: "脳卒中疑いは拡散強調像と MRA を先に撮る" },
        { id: "mri-safety", type: "card", title: "MRI 検査の安全確認", body: "ペースメーカー・人工内耳・動脈瘤クリップは、機種を確認するまで検査室へ入れない。" },
      ] },
      { id: "ct", title: "CT", items: [{ id: "ct-chest", type: "link", title: "胸部 CT の撮影プロトコル", url: "https://intranet.example.org/protocols/ct-chest", note: "薄いスライスで肺野条件を追加" }] },
    ] },
    { id: "contrast", title: "造影剤", items: [
      { id: "contrast-allergy", type: "card", title: "造影剤アレルギーの対応", body: "過去に副作用があった人は、ステロイド前投薬の可否を主治医と決める。症状が出たら投与を止める。" },
    ] },
    ...extra,
  ],
});
const ITEM_COUNT = 6; // 書き換え前の項目数（連絡先 2・MRI 2・CT 1・造影剤 1）。書き換えで小児の鎮静が 1 つ増える

function startFake(port: number, host = "127.0.0.1"): { server: http.Server; count: () => number; bodies: string[]; reply: { text: string } } {
  let n = 0;
  const bodies: string[] = [];
  const reply = { text: "製品の答え（偽サーバー）" };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      n++;
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      const body = reply.text;
      if (req.url?.includes("chat/completions")) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ model: "fake", choices: [{ delta: { content: body }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ model: "fake", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.listen(port, host);
  return { server, count: () => n, bodies, reply };
}

async function main(): Promise<number> {
  fs.mkdirSync(OUT, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "facility-ask-"));
  const file = path.join(work, "facility-config.json");
  fs.writeFileSync(file, cfg("頭部 MRI の撮影プロトコル"), "utf8");
  const userData = path.join(OUT, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const setPrefs = (enabled: boolean) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled, includePhi: false, allowAnalysis: false, allowViewerControl: false }));
  setPrefs(true);

  const fakePort = Number(process.env.GRAPHY_AUTOMATOR_FAKE_PORT ?? 19794);
  const fake = startFake(fakePort);
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  const requests: string[] = [];
  let mcp: McpStdio | null = null;
  const api = (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${driver.ports.http}${p}`, init);
  const putSetting = (kv: object) => api("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(kv) });
  try {
    await driver.start();
    const page = driver.page;
    page.on("request", (r) => requests.push(r.url()));
    await page.evaluate("localStorage.setItem('graphy.locale','ja')");
    const info = await driver.app.evaluate(({ app, dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      (globalThis as unknown as { __opened: string[] }).__opened = [];
      return { dataDir: process.cwd(), userData: app.getPath("userData") };
    });
    await driver.app.evaluate(({ shell }) => {
      shell.openExternal = async (u: string) => { (globalThis as unknown as { __opened: string[] }).__opened.push(u); };
    });
    for (const f of ["ai-providers.json", "secrets.enc.json"]) fs.rmSync(path.join(info.dataDir, f), { force: true });
    // 🔴 前回の痕跡を開始時に消す（残っていると「出る」の検査が空振りする）
    check((await putSetting({ "facility.configPath": "" })).ok, "（前提）前回の施設の資料の設定を消した");
    await page.reload({ waitUntil: "domcontentloaded" });
    const local = { id: "local", label: "ローカル LLM", kind: "openai", endpoint: `http://127.0.0.1:${fakePort}`, auth: "none", models: { "text-to-text": "tiny" } };
    const set = await page.evaluate((c) => (window as unknown as { graphyDesktop: { aiProvidersSet: (c: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.aiProvidersSet(c), { providers: [local], defaults: { "text-to-text": "local" } });
    check(set.ok === true, "（前提）偽サーバーの提供元を保存した", set);
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    // 起動直後に出る更新の案内（最新版の通知）は、検査の対象外。出ていれば［後で］で閉じる。
    const later = page.getByRole("button", { name: /^(後で|Later)$/ });
    if (await later.first().isVisible({ timeout: 4000 }).catch(() => false)) await later.first().click();
    const win = await driver.waitForNewPage(async () => {
      await page.getByTestId("mainscreen-menu-system").evaluate((el) => (el as HTMLElement).click());
      await page.getByTestId("menu-item-assistant").click();
    }, (u) => u.includes("#assistant"));
    await win.setViewportSize({ width: 520, height: 780 });
    win.on("request", (r) => requests.push(r.url()));
    await win.getByTestId("assistant-input").waitFor({ state: "visible", timeout: 30_000 });
    await sleep(3000);

    console.log("\n[1] 未設定");
    check((await win.getByTestId("assistant-mode-facility").count()) === 0, "施設の資料が未設定のとき、切り替えが出ない");

    console.log("\n[2] 設定ファイルを指す");
    check((await putSetting({ "facility.configPath": file })).ok, "設定 facility.configPath を保存した");
    const t0 = Date.now();
    await win.getByTestId("assistant-mode-facility").waitFor({ timeout: 20_000 });
    check(true, `切り替えが出る（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
    const input = win.getByTestId("assistant-input");
    const ask = async (q: string) => { await input.fill(q); await win.getByTestId("assistant-send").click(); };

    console.log("\n[3] 対照: 製品の使い方で送ると偽サーバーに届く");
    check(fake.count() === 0, "（前提）ここまで偽サーバーへの要求は 0 件", fake.count());
    await ask("画面の拡大のしかたは？");
    const gotModel = await (async () => { for (let i = 0; i < 60 && fake.count() === 0; i++) await sleep(250); return fake.count(); })();
    check(gotModel >= 1, "製品の使い方では、質問が偽の AI サーバーに届く（検査が「いつも 0」でない）", gotModel);
    await win.getByTestId("assistant-msg-bot").first().waitFor();
    await sleep(1500);
    const baseline = fake.count();

    console.log("\n[4] 施設の資料で質問");
    await win.getByTestId("assistant-mode-facility").click();
    await ask("頭部 MRI のプロトコルは？");
    const card = win.getByTestId("facility-answer-card-mri-head");
    await card.waitFor({ timeout: 10_000 });
    check((await card.innerText()).includes("撮影プロトコル › MRI"), "カードに親グループの道筋と題名が出る", await card.innerText());
    check(fake.count() === baseline, "🔴 偽サーバーへの要求が増えていない（モデルを呼んでいない）", { baseline, now: fake.count() });
    await win.screenshot({ path: path.join(OUT, "1-card.png") });
    await win.getByTestId("facility-answer-open-mri-head").click();
    const opened = (await driver.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)) as string[];
    check(opened.length === 1 && opened[0] === URL_HEAD, "［開く］で main の openExternal に設定の URL が完全一致で届く", opened);

    console.log("\n[5] 資料に無い質問");
    await ask("明日の天気と夕食のレシピを教えて");
    const none = win.getByTestId("facility-answer-none");
    await none.waitFor({ timeout: 10_000 });
    check((await none.innerText()).includes("見つかりません"), "「該当なし」が出る", await none.innerText());
    check(fake.count() === baseline, "🔴 該当なしのときも偽サーバーへの要求は増えない", { baseline, now: fake.count() });
    await win.getByTestId("facility-answer-contact").last().click();
    const opened2 = (await driver.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)) as string[];
    check(/^mailto:rad-info@example\.org\?subject=/.test(opened2[1] ?? ""), "「管理者に連絡」は設定の mailto に届く", opened2[1]);
    await win.screenshot({ path: path.join(OUT, "2-none.png") });

    console.log("\n[6] 設定ファイルを書き換える（再起動しない）");
    fs.writeFileSync(file, cfg("頭部 MRI の撮影プロトコル（改訂）", [{ id: "sedation", title: "小児", items: [{ id: "sed", type: "card", title: "小児の鎮静", body: "MRI で鎮静が必要な小児は、麻酔科の評価と絶食の確認を済ませてから予約する。" }] }]), "utf8");
    const t6 = Date.now();
    let updated = false;
    for (let i = 0; i < 40 && !updated; i++) {
      await ask("子どもの MRI で鎮静が必要な場合の手順");
      updated = await win.getByTestId("facility-answer-card-sed").first().isVisible({ timeout: 700 }).catch(() => false);
      if (!updated) await sleep(500);
    }
    check(updated, `書き換えが次の質問に反映された（${((Date.now() - t6) / 1000).toFixed(1)} 秒。再起動なし）`);
    await ask("頭部 MRI のプロトコルは？");
    await win.getByTestId("facility-answer-card-mri-head").last().waitFor({ timeout: 10_000 });
    check((await win.getByTestId("facility-answer-card-mri-head").last().innerText()).includes("（改訂）"), "更新後の題名で答える");
    check(fake.count() === baseline, "🔴 この間も偽サーバーへの要求は増えていない", { baseline, now: fake.count() });
    await win.screenshot({ path: path.join(OUT, "3-updated.png") });

    console.log("\n[6b] AI で要約（ローカル宛）");
    const before6 = fake.count();
    const box = win.getByTestId("facility-summarize");
    check(!(await box.isChecked()), "既定はオフ");
    await box.check();
    fake.reply.text = "頭部 MRI の撮影プロトコルを見てください。";
    await ask("頭部 MRI のプロトコルは？");
    await win.getByTestId("facility-summary").last().waitFor({ timeout: 15_000 });
    check(fake.count() === before6 + 1, "要約で偽サーバーへ 1 回届いた", fake.count() - before6);
    check((await win.getByTestId("facility-summary").last().innerText()).includes("撮影プロトコルを見てください"), "要約の文が出る");
    check((await win.getByTestId("facility-answer-card-mri-head").count()) >= 1, "カードも出る");
    check((await win.getByTestId("assistant-facility-confirm").count()) === 0, "ローカル宛では確認が出ない");
    const sent = JSON.parse(fake.bodies[fake.bodies.length - 1]) as { messages: { role: string; content?: string | unknown }[] };
    const text = (m: { content?: unknown }) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
    check(sent.messages.length === 2 && sent.messages[0].role === "system" && sent.messages[1].role === "user", "受けた本文は system と user の 2 つだけ", sent.messages.map((m) => m.role));
    check(text(sent.messages[1]) === "頭部 MRI のプロトコルは？", "user は質問文そのもの", text(sent.messages[1]));
    const sys = text(sent.messages[0]);
    check(sys.includes("RESOURCES:") && sys.includes(URL_HEAD) && sys.includes("頭部 MRI の撮影プロトコル"), "system に当たった項目の断片（題名・URL）が入る");
    check(!sys.includes("DOCUMENTS") && !sys.includes("2D ビューア") && !sys.includes("当直の内線は 1234") && !sys.includes("造影剤アレルギー"), "🔴 製品マニュアルの語・当たらなかった項目は送っていない");
    await win.screenshot({ path: path.join(OUT, "4-summary.png") });

    console.log("\n[6c] 偽の URL・画像つきの返答");
    const reqBefore = requests.length;
    fake.reply.text = "[頭部 MRI](" + URL_HEAD + ") と [偽](https://evil.example/x) と https://evil.example/auto ![画像](https://evil.example/p.png)";
    await ask("頭部 MRI のプロトコルは？");
    await win.getByTestId("facility-summary-link").last().waitFor({ timeout: 15_000 });
    const sum = win.getByTestId("facility-summary").last();
    check((await sum.locator('[data-testid="facility-summary-link"]').count()) === 1, "押せるリンクは設定の URL の 1 つだけ");
    check((await sum.locator("a").count()) === 0 && (await sum.locator("img").count()) === 0, "🔴 a 要素も img 要素も無い");
    check((await sum.innerText()).includes("https://evil.example/x"), "偽の URL は隠さず、文字で見える");
    const openedBefore = ((await driver.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)) as string[]).length;
    await sum.locator('[data-testid="facility-summary-link"]').click();
    const openedAfter = (await driver.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)) as string[];
    check(openedAfter.length === openedBefore + 1 && openedAfter[openedAfter.length - 1] === URL_HEAD, "設定の URL は押せて、main の openExternal に届く", openedAfter.slice(-1));
    check(!requests.slice(reqBefore).some((u) => u.includes("evil.example")), "🔴 偽の URL・画像への要求が 0 件", requests.slice(reqBefore).filter((u) => u.includes("evil")));
    await win.screenshot({ path: path.join(OUT, "5-summary-links.png") });

    console.log("\n[6d] 資料に無い質問は、要約オンでも呼ばない");
    const before6d = fake.count();
    await ask("明日の天気と夕食のレシピを教えて");
    await win.getByTestId("facility-answer-none").last().waitFor({ timeout: 10_000 });
    await sleep(800);
    check(fake.count() === before6d, "🔴 偽サーバーへの要求が増えない", fake.count() - before6d);

    console.log("\n[6e] 外部宛（https。到達しない宛先。送信の記録の行数で見る）");
    // 🔴 127.x と RFC1918（192.168 など）は main が「ローカル」と判定する。外部の検査には https の宛先が要る（到達しなくてよい。確認の前後で記録の行数を見る）。
    const logFile = path.join(info.userData, "ai-requests.jsonl");
    const rows = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { destination?: string }) : []);
    await page.evaluate(() => (window as unknown as { graphyDesktop: { secretSet: (k: string, v: string) => Promise<unknown> } }).graphyDesktop.secretSet("ai.provider.ext.apiKey", "dummy-key-for-test"));
    const extProvider = { id: "ext", label: "外部の AI", kind: "openai", endpoint: "https://llm.example.invalid", models: { "text-to-text": "tiny" } };
    const extSet = await page.evaluate((cfg) => (window as unknown as { graphyDesktop: { aiProvidersSet: (c: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.aiProvidersSet(cfg), { providers: [local, extProvider], defaults: { "text-to-text": "ext" } });
    check(extSet.ok === true, "（前提）外部（https）の提供元を既定にした", extSet);
    await win.reload({ waitUntil: "domcontentloaded" });
    await win.getByTestId("assistant-mode-facility").waitFor({ timeout: 20_000 });
    await win.getByTestId("assistant-mode-facility").click();
    await win.getByTestId("facility-summarize").check();
    const rows0 = rows().length;
    await win.getByTestId("assistant-input").fill("頭部 MRI のプロトコルは？");
    await win.getByTestId("assistant-send").click();
    const conf = win.getByTestId("assistant-facility-confirm");
    await conf.waitFor({ timeout: 10_000 });
    check((await conf.innerText()).includes("llm.example.invalid"), "確認に宛先が出る", await conf.innerText());
    await win.screenshot({ path: path.join(OUT, "6-confirm.png") });
    await sleep(800);
    check(rows().length === rows0, "🔴 確認の間は、まだ送っていない（送信の記録が増えない）", rows().length - rows0);
    await win.getByTestId("assistant-facility-confirm-no").click();
    await sleep(1000);
    check(rows().length === rows0, "🔴 ［やめる］で送っていない（記録が増えない）", rows().length - rows0);
    check((await win.getByTestId("facility-answer-card-mri-head").count()) >= 1, "カードだけは出る");
    await win.getByTestId("assistant-input").fill("頭部 MRI のプロトコルは？");
    await win.getByTestId("assistant-send").click();
    await conf.waitFor({ timeout: 10_000 });
    await win.getByTestId("assistant-facility-confirm-yes").click();
    let sentRows = 0;
    for (let i = 0; i < 40 && sentRows === 0; i++) { await sleep(500); sentRows = rows().length - rows0; }
    check(sentRows === 1 && rows()[rows().length - 1].destination === "external", "［送信する］で 1 回送ろうとした（記録は宛先 external の 1 行）", rows().slice(rows0));
    await sleep(1500);
    await win.getByTestId("assistant-input").fill("胸部 CT の撮影条件を知りたい");
    await win.getByTestId("assistant-send").click();
    await sleep(1500);
    check((await conf.count()) === 0, "同じ会話の 2 回目は確認が出ない", await conf.count());

    console.log("\n[7] MCP");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 300 && !fs.existsSync(endpoint); i++) await sleep(200);
    mcp = McpStdio.fromRepo(endpoint, "facility-ask-check");
    await mcp.init();
    const r = await mcp.call("get_facility_resources", {});
    check(!r.isError, "get_facility_resources が成功する", r.text);
    const out = JSON.parse(r.text) as { state: string; items: { id: string; title: string; url: string | null; path: string[] }[]; contact: string };
    check(out.state === "ok" && out.items.length === ITEM_COUNT + 1, `設定の項目をすべて返す（${ITEM_COUNT + 1} 件）`, out.items.length);
    const head = out.items.find((i) => i.id === "mri-head");
    check(head?.url === URL_HEAD && head.title.includes("（改訂）") && head.path.join("/") === "撮影プロトコル/MRI", "リンクの URL・題名・グループの並びが設定のとおり", head);
    check(out.contact === "mailto:rad-info@example.org", "連絡先が設定のとおり", out.contact);
    setPrefs(false);
    const refused = await mcp.call("get_facility_resources", {});
    check(refused.isError, "MCP をオフにすると呼べない", refused.text);

    console.log("\n[8] 通信");
    const hosts = new Set(requests.map((u) => { try { return new URL(u).host; } catch { return u; } }));
    console.log(`  リクエスト先: ${[...hosts].join(", ")}`);
    const external = [...hosts].filter((h) => !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h) && h !== "");
    check(external.length === 0, "本体・偽サーバー（loopback）以外へのリクエストが 0 件", external);
  } finally {
    mcp?.close();
    await putSetting({ "facility.configPath": "" }).catch(() => undefined);
    await driver.stop().catch(() => undefined);
    fake.server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
  return summary();
}

main().then((c) => process.exit(c === 0 ? 0 : 1), (e) => { console.error(e); process.exit(1); });
