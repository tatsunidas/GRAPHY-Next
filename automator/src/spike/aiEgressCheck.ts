/*
 * AI へ画像を送る経路の実機検証（送る前の確認・付帯情報の除去・焼き込みマスク・送信の記録・鍵なしの院内サーバー・
 * Anthropic の電文・画像生成・音声ファイル）。
 *
 * 実行:  cd automator && npx tsx src/spike/aiEgressCheck.ts   （python に pydicom と numpy が要る）
 *
 * 本物の Electron ＋ backend。提供元は、この PC の院内アドレスで待つ偽サーバー（「この PC の外」の扱いになる）と
 * ループバックの偽サーバー。外部の AI サービスへは送らない。本体の確認の窓は画面を実際に押す。
 * 合成画像だけを使う。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { analyze, burnFrameMaskSection, openBurnFrameViewer } from "./burnFrameShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "ai-egress-check");
const DATA = path.join(OUT, "data");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LAN_IP = Object.values(os.networkInterfaces())
  .flatMap((v) => v ?? [])
  .find((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) && !a.address.startsWith("172.27."))?.address;

interface Hit {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** 偽の提供元。受けた要求をそのまま記録する。 */
function startFake(host: string, imageB64: () => string): Promise<{ url: string; hits: Hit[]; close: () => void }> {
  const hits: Hit[] = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const url = req.url ?? "";
        hits.push({ method: req.method ?? "", url, headers: req.headers, body });
        const json = (o: unknown) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(o));
        };
        if (url.startsWith("/v1/images/edits")) return json({ data: [{ b64_json: imageB64() }] });
        if (url.startsWith("/v1/audio/transcriptions")) return json({ text: "所見は特にありません" });
        if (url.startsWith("/v1/models")) return json({ data: [{ id: "claude-opus-5-6" }], has_more: false });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (url.startsWith("/v1/messages")) {
          const ev = (type: string, o: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
          ev("message_start", { message: { model: "claude-opus-5-6", usage: { input_tokens: 1, output_tokens: 0 } } });
          ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
          ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Messages の返答" } });
          ev("content_block_stop", { index: 0 });
          ev("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } });
          ev("message_stop", {});
          return res.end();
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "了解" }, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    server.listen(0, host, () => resolve({ url: `http://${host}:${(server.address() as net.AddressInfo).port}`, hits, close: () => server.close() }));
  });
}

/** 一様な灰色の合成 CT（256×256、1 枚）。塗った所が黒くなるのを見分けられるようにする。 */
function makePhantom(): void {
  const tmp = path.join(OUT, "ph");
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python", [path.join(AUTOMATOR_ROOT, "scripts", "make-roi-series-phantom.py"), tmp]);
  fs.mkdirSync(DATA, { recursive: true });
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python", [
    "-c",
    `
import sys, glob, pydicom, numpy as np
from pydicom.uid import generate_uid
d = pydicom.dcmread(sorted(glob.glob(sys.argv[1] + "/s1_*"))[0])
px = np.full((256, 256), 1000, dtype=d.pixel_array.dtype)
d.Rows = d.Columns = 256
d.PixelData = px.tobytes()
d.RescaleSlope = 1; d.RescaleIntercept = 0
d.WindowCenter = 1000; d.WindowWidth = 1000
d.StudyInstanceUID = generate_uid(); d.SeriesInstanceUID = generate_uid()
d.SOPInstanceUID = generate_uid(); d.file_meta.MediaStorageSOPInstanceUID = d.SOPInstanceUID
d.save_as(sys.argv[2] + "/gray.dcm")
`,
    tmp,
    DATA,
  ]);
}

type Gd = Record<string, (...a: unknown[]) => Promise<unknown>>;
type Res = { ok: boolean; error?: string; canceled?: boolean; problems?: string[] };
const call = <T>(page: Page, method: string, ...args: unknown[]) =>
  page.evaluate(([m, a]) => (window as unknown as { graphyDesktop: Gd }).graphyDesktop[m as string](...(a as unknown[])), [method, args] as const) as Promise<T>;

async function main(): Promise<void> {
  if (!LAN_IP) throw new Error("院内アドレス（10./192.168./172.16-31.）を持つネットワークが無い");
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  makePhantom();
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const pluginDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "ai-egress-check");
  fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", "ai-egress-check"), pluginDir, { recursive: true });

  let generated = "";
  const lan = await startFake(LAN_IP, () => generated);
  const pc = await startFake("127.0.0.1", () => generated);
  // 開発版の設定と鍵は desktop/ に残る。前の検査の分を消してから始める（終わりにも消す）
  // 手元の開発用の設定は退避して、終わりに戻す
  const devFiles = ["ai-providers.json", "secrets.enc.json"].map((f) => path.join(AUTOMATOR_ROOT, "..", "desktop", f));
  const saved = devFiles.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
  const restore = () => devFiles.forEach((f, i) => (saved[i] ? fs.writeFileSync(f, saved[i]!) : fs.rmSync(f, { force: true })));
  devFiles.forEach((f) => fs.rmSync(f, { force: true }));
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  try {
    await d.start();
    await resetDb(d.ports.http);
    const api = `http://127.0.0.1:${d.ports.http}`;
    await importPaths(d.ports.http, [DATA]);
    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload();
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await d.app.evaluate(({ dialog, shell }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      const g = globalThis as unknown as { __opened: string[] };
      g.__opened = [];
      shell.openPath = async (p: string) => (g.__opened.push(p), "");
    });
    const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

    /** 本体の確認の窓が開くのを待つ。開かなければ null。 */
    const consent = async (timeout = 8000): Promise<Page | null> => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        const w = d.app.windows().find((x) => !x.isClosed() && x.url().endsWith("aiConsent.html"));
        if (w) {
          await w.getByTestId("ai-consent-ok").waitFor({ state: "visible", timeout: 5000 });
          await sleep(500);
          return w;
        }
        await sleep(100);
      }
      return null;
    };
    const answer = async (w: Page, ok: boolean) => {
      const closed = w.waitForEvent("close").catch(() => undefined);
      await w.getByTestId(ok ? "ai-consent-ok" : "ai-consent-cancel").click().catch(() => undefined);
      await closed;
    };

    const provider = (id: string, kind: string, endpoint: string, models: Record<string, string>, auth?: string) => ({ id, label: id, kind, endpoint, models, ...(auth ? { auth } : {}) });
    const openaiModels = { "text-to-text": "tiny", "image-to-text": "vlm", "image-to-image": "gpt-image-2.6-flare", "speech-to-text": "gpt-transcribe" };
    const save = (providers: unknown[], use: string) =>
      call<Res>(main, "aiProvidersSet", {
        providers,
        defaults: Object.fromEntries(Object.keys((providers as { id: string; models: Record<string, string> }[]).find((p) => p.id === use)!.models).map((c) => [c, use])),
      });

    // ── 1. 鍵なし ────────────────────────────────────────────────
    console.log("\n[1] 鍵なしの院内サーバー");
    const bad = await save([provider("pub", "openai", "https://api.example.test", openaiModels, "none")], "pub");
    check(bad.ok === false && !!bad.problems?.some((p) => p.includes("auth-none-needs-local")), `公開アドレスの鍵なしは保存できない (${bad.problems?.join(",")})`);

    await main.getByTestId("mainscreen-menu-system").click();
    await main.getByTestId("menu-item-settings").click();
    await main.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await main.getByTestId("settings-cat-ai").click();
    await main.getByTestId("ai-panel").waitFor({ state: "visible", timeout: 10_000 });
    await main.getByTestId("ai-provider-add").click();
    await main.getByTestId("ai-provider-preset").selectOption("other");
    await main.getByTestId("ai-provider-field-id").fill("lan");
    await main.getByTestId("ai-provider-field-label").fill("院内サーバー");
    await main.getByTestId("ai-provider-field-endpoint").fill("https://api.example.test");
    await main.getByTestId("ai-provider-field-keyless").check();
    for (const [cap, m] of Object.entries(openaiModels)) await main.getByTestId(`ai-provider-field-model-${cap}`).fill(m);
    await main.getByTestId("ai-provider-form-error").waitFor({ state: "visible", timeout: 5000 });
    await main.getByTestId("ai-provider-form-error").scrollIntoViewIfNeeded();
    await shot(main, "01-keyless-public-error");
    check(await main.getByTestId("ai-provider-form-save").isDisabled(), "公開アドレスのままでは保存を押せない");
    check(await main.getByTestId("ai-provider-field-apikey").isDisabled(), "API キーの欄は使えない");
    await main.getByTestId("ai-provider-field-endpoint").fill(lan.url);
    await main.getByTestId("ai-provider-form-error").waitFor({ state: "detached", timeout: 5000 });
    await main.getByTestId("ai-provider-form-save").click();
    let w = await consent();
    check(!!w, "院内の鍵なしを保存すると、本体の窓で承認を求める");
    if (w) {
      check(!(await w.getByTestId("ai-consent-images").isVisible()), "承認の窓に画像の枠は出ない");
      await shot(w, "02-keyless-approval");
      await answer(w, false);
    }
    await sleep(500);
    check((await main.getByTestId("ai-provider-lan").count()) === 0, "取り消すと保存されない");
    await main.getByTestId("ai-provider-add").click().catch(() => undefined);
    await main.getByTestId("ai-provider-preset").selectOption("other");
    await main.getByTestId("ai-provider-field-id").fill("lan");
    await main.getByTestId("ai-provider-field-label").fill("院内サーバー");
    await main.getByTestId("ai-provider-field-endpoint").fill(lan.url);
    await main.getByTestId("ai-provider-field-keyless").check();
    for (const [cap, m] of Object.entries(openaiModels)) await main.getByTestId(`ai-provider-field-model-${cap}`).fill(m);
    await main.getByTestId("ai-provider-form-save").click();
    w = await consent();
    if (w) await answer(w, true);
    await main.getByTestId("ai-provider-lan").waitFor({ state: "visible", timeout: 10_000 });
    check((await main.getByTestId("ai-keyless-lan").textContent()) === "鍵なし・承認済み", "一覧に「鍵なし・承認済み」と出る");
    check((await main.getByText("知らない項目は無視しました").count()) === 0, "保存で表示用の項目の警告が出ない");
    await shot(main, "03-settings-list");
    await main.getByTestId("ai-sendlog-open").click();
    await sleep(300);
    const opened = await d.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
    check(opened.length === 1 && opened[0].endsWith("ai-send-log"), "［送信の記録のフォルダを開く］が記録のフォルダを開く");
    // Anthropic の欄（使えない用途とモデル名の初期値）
    await main.getByTestId("ai-provider-add").click();
    await main.getByTestId("ai-provider-preset").selectOption("anthropic");
    check(await main.getByTestId("ai-provider-field-model-image-to-image").isDisabled(), "Anthropic は画像→画像の欄が使えない");
    check((await main.getByTestId("ai-provider-field-model-text-to-text").inputValue()) === "claude-opus-5-6", "モデル名の初期値が入る");
    await main.getByTestId("ai-provider-field-model-text-to-text").scrollIntoViewIfNeeded();
    await shot(main, "04-settings-anthropic");
    await main.getByTestId("ai-provider-form-cancel").click();
    await main.getByTestId("dialog-close-button").click();

    check((await save([provider("lan", "openai", lan.url, openaiModels, "none")], "lan")).ok === true, "送信先の既定を院内サーバーにできる（承認済みは聞き直さない）");

    // ── 2. 表示中の画像 ──────────────────────────────────────────
    console.log("\n[2] 表示中の画像: 確認・マスク・取り消し");
    await openFirstSeriesInViewer(main, createStepRecorder());
    const viewer = await d.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(3000);
    const win = await d.waitForNewPage(async () => {
      await main.getByTestId("mainscreen-menu-system").click();
      await main.getByTestId("menu-item-assistant").click();
    }, (u) => u.includes("#assistant"));
    const reopen = async () => {
      await win.reload({ waitUntil: "domcontentloaded" });
      await win.getByTestId("assistant-root").waitFor({ state: "visible", timeout: 20_000 });
      await win.setViewportSize({ width: 560, height: 900 });
      await sleep(1000);
    };
    await reopen();

    type Cap = { ok: boolean; error?: string; image?: { base64: string; mimeType: string; mask?: string; source?: { seriesUid: string; sopUid?: string } } };
    const capture = () => call<Cap>(win, "assistantViewerCmd", "probe", { kind: "captureView" });
    /** 2 枚の画像で違う画素の外接矩形と、その中で 2 枚目が黒い割合。 */
    const diffBox = (a: string, b: string) =>
      win.evaluate(`(async function () {
        async function load(u) { var i = new Image(); i.src = u; await i.decode(); var c = document.createElement("canvas"); c.width = i.naturalWidth; c.height = i.naturalHeight; var x = c.getContext("2d"); x.drawImage(i, 0, 0); return x.getImageData(0, 0, c.width, c.height); }
        var p = await load(${JSON.stringify(a)}), q = await load(${JSON.stringify(b)});
        var x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0, black = 0;
        for (var y = 0; y < p.height; y++) for (var x = 0; x < p.width; x++) {
          var k = (y * p.width + x) * 4;
          if (Math.abs(p.data[k] - q.data[k]) > 8) { n++; if (q.data[k] < 8) black++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        }
        return { n: n, black: n ? black / n : 0, x0: x0, y0: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
      })()`) as Promise<{ n: number; black: number; x0: number; y0: number; w: number; h: number }>;
    // 塗った矩形の内側の 2 辺は、境界の 1 画素が中間色になる。その分（2 辺の画素数 / 面積）より多くは許さない
    const edgeFloor = (b: { w: number; h: number }) => 1 - (b.w + b.h) / (b.w * b.h) - 0.002;
    const dataUrl = (c: Cap) => `data:${c.image!.mimeType};base64,${c.image!.base64}`;

    const plain = await capture();
    check(plain.ok && plain.image!.mask === "none", `マスクが無い状態 (${plain.image?.mask ?? plain.error})`);
    const seriesUid = plain.image!.source!.seriesUid;
    const setMask = async (w_: number, h_: number) => {
      const r = await fetch(`${api}/api/anonymizer/masks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesUid, frames: [], rects: [{ x: 0, y: 0, w: w_, h: h_ }], polygons: [] }) });
      if (!r.ok) throw new Error(`mask ${r.status}`);
    };

    // マスクなしの確認の窓（送れる。そのまま送られることを知らせる）
    const sendView = async (text: string) => {
      await win.getByTestId("assistant-attach-view").click();
      await win.locator('[data-testid="assistant-viewimage-warn"]').waitFor({ state: "visible", timeout: 15_000 });
      await win.getByTestId("assistant-input").fill(text);
      await win.getByTestId("assistant-send").click();
    };
    const before = lan.hits.length;
    await sendView("この画像を説明してください");
    w = await consent();
    check(!!w, "院内（この PC の外）へ画像を送る前に、本体の窓が出る");
    if (w) {
      check((await w.getByTestId("ai-consent-mask").textContent())!.includes("マスクが無い"), "マスクが無いことを知らせる");
      await shot(w, "05-consent-nomask");
      await answer(w, false);
    }
    await win.getByTestId("assistant-msg-error").waitFor({ state: "visible", timeout: 10_000 });
    check(lan.hits.length === before, `取り消すと送信は 0 回 (${lan.hits.length - before})`);
    check((await win.getByTestId("assistant-input").inputValue()) === "この画像を説明してください", "書いた文は入力欄に戻る");
    await shot(win, "06-canceled");

    // 全面のマスク → 画像の写る範囲 / 左上 1/4 のマスク → その左上 1/4
    await setMask(256, 256);
    const full = await capture();
    await setMask(128, 128);
    const quarter = await capture();
    check(full.image!.mask === "masked" && quarter.image!.mask === "masked", "マスクありは masked");
    const B = await diffBox(dataUrl(plain), dataUrl(full));
    const Q = await diffBox(dataUrl(plain), dataUrl(quarter));
    check(B.n > 1000 && B.black > 0.99, `全面のマスクは画像の範囲が黒くなる (${JSON.stringify(B)})`);
    check(
      Q.black > edgeFloor(Q) && Math.abs(Q.x0 - B.x0) <= B.w * 0.03 && Math.abs(Q.y0 - B.y0) <= B.h * 0.03 && Q.w > B.w * 0.47 && Q.w < B.w * 0.55 && Q.h > B.h * 0.47 && Q.h < B.h * 0.55,
      `左上 1/4 のマスクは左上 1/4 が黒くなる (${JSON.stringify(Q)} / ${JSON.stringify(B)})`,
    );

    await reopen();
    await sendView("マスクした画像を説明してください");
    w = await consent();
    if (w) {
      await shot(w, "07-consent-masked");
      await answer(w, true);
    }
    await win.getByTestId("assistant-msg-bot").filter({ hasText: "了解" }).waitFor({ state: "visible", timeout: 15_000 });
    check(lan.hits.length === before + 1, `承認すると送信は 1 回 (${lan.hits.length - before})`);
    const chatBody = lan.hits.at(-1)!;
    check(!chatBody.headers.authorization, "鍵なしの宛先へ認証ヘッダは付かない");
    const sentUrl = /"url":"(data:image\/[a-z]+;base64,[^"]+)"/.exec(chatBody.body.toString("utf8"))?.[1] ?? "";
    const S = await diffBox(dataUrl(plain), sentUrl);
    check(S.black > edgeFloor(S) && Math.abs(S.w - Q.w) <= 2 && Math.abs(S.h - Q.h) <= 2, `実際に送った画像にマスクが塗られている (${JSON.stringify(S)})`);

    // ── 3. ファイルの画像の付帯情報 ──────────────────────────────
    console.log("\n[3] ファイルの画像: 付帯情報を落とす");
    await reopen();
    const jpeg = Buffer.from(
      await win.evaluate(`(function(){ var c=document.createElement("canvas"); c.width=64; c.height=48; var x=c.getContext("2d"); x.fillStyle="#3a7"; x.fillRect(0,0,64,48); return c.toDataURL("image/jpeg").split(",")[1]; })()`) as string,
      "base64",
    );
    const exif = Buffer.from("Exif\0\0GPS-SECRET-35.6");
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
    const withExif = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
    await win.locator('input[type="file"]').setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: withExif });
    await win.getByTestId("assistant-input").fill("この写真は何ですか");
    const n3 = lan.hits.length;
    await win.getByTestId("assistant-send").click();
    w = await consent();
    check(!!w, "ファイルの画像でも確認の窓が出る");
    if (w) await answer(w, true);
    await win.getByTestId("assistant-msg-bot").filter({ hasText: "了解" }).waitFor({ state: "visible", timeout: 15_000 });
    const fileBody = lan.hits.at(-1)!.body.toString("utf8");
    const fileB64 = /"url":"data:image\/[a-z]+;base64,([^"]+)"/.exec(fileBody)?.[1] ?? "";
    check(lan.hits.length === n3 + 1 && fileB64.length > 100 && !Buffer.from(fileB64, "base64").includes("GPS-SECRET"), "送った画像に撮影場所などの付帯情報は無い");

    // ── 4. プラグイン ────────────────────────────────────────────
    console.log("\n[4] プラグインの画像");
    generated = await win.evaluate(`(function(){ var c=document.createElement("canvas"); c.width=480; c.height=360; var x=c.getContext("2d"); var g=x.createLinearGradient(0,0,480,360); g.addColorStop(0,"#246"); g.addColorStop(1,"#fc8"); x.fillStyle=g; x.fillRect(0,0,480,360); x.fillStyle="#fff"; x.beginPath(); x.arc(240,200,90,0,7); x.fill(); return c.toDataURL("image/png").split(",")[1]; })()`) as string;
    const pluginReq = { capability: "image-to-image", claimedPluginId: "ai-egress-check", prompt: "プラグインからの指示", imageBase64: generated, mimeType: "image/png" };
    for (const ok of [false, true]) {
      const n = lan.hits.length;
      const p = call<Res>(main, "aiGenerate", pluginReq);
      w = await consent();
      check(!!w, `プラグインの送信でも確認の窓が出る（${ok ? "承認" : "取り消し"}）`);
      if (w) {
        if (!ok) await shot(w, "08-consent-plugin");
        await answer(w, ok);
      }
      const r = await p;
      if (ok) check(r.ok === true && lan.hits.length === n + 1, `承認で 1 回送る (${r.error ?? "ok"})`);
      else check(r.ok === false && r.error === "canceled" && lan.hits.length === n, `取り消しは canceled で送信 0 回 (${r.error})`);
    }

    // ── 5. 画像生成 ──────────────────────────────────────────────
    console.log("\n[5] 画像を作る");
    await reopen();
    await win.getByTestId("assistant-attach-view").click();
    await win.locator('[data-testid="assistant-viewimage-warn"]').waitFor({ state: "visible", timeout: 15_000 });
    await win.getByTestId("assistant-input").fill("模式図にしてください");
    await win.getByTestId("assistant-imagegen-run").click();
    w = await consent();
    check(!!w, "画像生成でも確認の窓が出る");
    if (w) await answer(w, true);
    await win.getByTestId("assistant-imagegen-image").waitFor({ state: "visible", timeout: 20_000 });
    await win.getByTestId("assistant-imagegen-result").scrollIntoViewIfNeeded();
    await shot(win, "09-imagegen-result");
    const shown = (await win.getByTestId("assistant-imagegen-image").getAttribute("src"))!;
    fs.writeFileSync(path.join(OUT, "10-generated-pixels.png"), Buffer.from(shown.split(",")[1], "base64"));
    const seriesList = async () => {
      const studies = (await (await fetch(`${api}/api/studies`)).json()) as { studyInstanceUid: string }[];
      return (await (await fetch(`${api}/api/studies/${studies[0].studyInstanceUid}/series`)).json()) as { seriesDescription?: string; seriesNumber?: number }[];
    };
    const n5 = (await seriesList()).length;
    await win.getByTestId("assistant-imagegen-dicom").click();
    await win.getByTestId("assistant-imagegen-saved").waitFor({ state: "visible", timeout: 20_000 });
    const after = await seriesList();
    check(after.length === n5 + 1 && after.some((s) => s.seriesDescription === "AI generated - not for diagnosis"), `派生シリーズが 1 つ増える (${after.map((s) => s.seriesDescription).join(" / ")})`);
    await win.getByTestId("assistant-imagegen-dicom").scrollIntoViewIfNeeded();
    await shot(win, "11-imagegen-saved");

    // ── 6. 音声ファイル ──────────────────────────────────────────
    console.log("\n[6] 音声ファイル");
    await reopen();
    const rate = 16000;
    const wav = Buffer.alloc(44 + rate * 2 * 2);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
    const n6 = lan.hits.length;
    await win.locator('input[type="file"]').setInputFiles({ name: "memo.wav", mimeType: "audio/wav", buffer: wav });
    await win.getByTestId("assistant-audio-run").waitFor({ state: "visible", timeout: 5000 });
    await sleep(800);
    check(lan.hits.length === n6, "添付しただけでは送らない");
    await shot(win, "12-audio-chip");
    await win.getByTestId("assistant-audio-run").click();
    await win.getByTestId("assistant-audio").waitFor({ state: "detached", timeout: 15_000 });
    check((await win.getByTestId("assistant-input").inputValue()) === "所見は特にありません", "文字にした結果が入力欄に入る");
    check(lan.hits.length === n6 + 1 && lan.hits.at(-1)!.url === "/v1/audio/transcriptions", "文字起こしは 1 回");

    // ── 7. Messages の電文 ───────────────────────────────────────
    console.log("\n[7] Anthropic の電文");
    const lanP = provider("lan", "openai", lan.url, openaiModels, "none");
    const an = provider("an", "anthropic", lan.url, { "text-to-text": "claude-opus-5-6", "image-to-text": "claude-opus-5-6" });
    check((await save([lanP, an], "an")).ok === true, "Anthropic の系統で保存できる");
    await call(main, "secretSet", "ai.provider.an.apiKey", "spike-dummy");
    await reopen();
    await win.locator('input[type="file"]').setInputFiles({ name: "p.jpg", mimeType: "image/jpeg", buffer: withExif });
    await win.getByTestId("assistant-input").fill("説明してください");
    await win.getByTestId("assistant-send").click();
    w = await consent();
    if (w) await answer(w, true);
    await win.getByTestId("assistant-msg-bot").filter({ hasText: "Messages の返答" }).waitFor({ state: "visible", timeout: 15_000 });
    const m = lan.hits.at(-1)!;
    const mb = JSON.parse(m.body.toString("utf8"));
    const blocks = mb.messages.at(-1).content as { type: string }[];
    check(m.url === "/v1/messages" && m.headers["x-api-key"] === "spike-dummy" && m.headers["anthropic-version"] === "2026-10-21", `パスとヘッダ (${m.url})`);
    check(!("temperature" in mb) && mb.max_tokens > 0 && mb.stream === true && blocks[0].type === "image", "temperature を送らず、画像を先に置く");
    check(!m.body.includes("GPS-SECRET"), "付帯情報は無い");

    // ── 8. この PC の中は確認を出さない ─────────────────────────
    console.log("\n[8] ループバックは確認なし");
    check((await save([provider("pc", "openai", pc.url, openaiModels, "none")], "pc")).ok === true, "この PC の鍵なしは承認の窓なしで保存できる");
    await reopen();
    await win.locator('input[type="file"]').setInputFiles({ name: "p.jpg", mimeType: "image/jpeg", buffer: withExif });
    await win.getByTestId("assistant-input").fill("説明してください");
    await win.getByTestId("assistant-send").click();
    await win.getByTestId("assistant-msg-bot").filter({ hasText: "了解" }).waitFor({ state: "visible", timeout: 15_000 });
    check((await consent(1500)) === null && pc.hits.length === 1 && !pc.hits[0].body.includes("GPS-SECRET"), "確認なしで送り、付帯情報は落とす");

    // ── 9. 承認を消すと送らない ─────────────────────────────────
    console.log("\n[9] 承認の無い院内の鍵なし");
    check((await (async () => { const p = save([lanP], "lan"); const x = await consent(4000); if (x) await answer(x, true); return (await p).ok; })()) === true, "保存し直せる");
    fs.rmSync(path.join(userData, "ai-keyless-approved.json"), { force: true });
    await reopen();
    const n9 = lan.hits.length;
    await win.getByTestId("assistant-input").fill("こんにちは");
    await win.getByTestId("assistant-send").click();
    await win.getByTestId("assistant-msg-error").waitFor({ state: "visible", timeout: 15_000 });
    check(lan.hits.length === n9, "承認が無ければ送信は 0 回");
    await shot(win, "13-keyless-not-approved");

    // ── 10. 送信の記録 ───────────────────────────────────────────
    console.log("\n[9b] 複数フレームの画像の焼き込みマスク（実際に送る画像）");
    {
      check((await (async () => { const p = save([lanP], "lan"); const x = await consent(4000); if (x) await answer(x, true); return (await p).ok; })()) === true, "院内の送信先に戻せる");
      const burn = await openBurnFrameViewer(d, OUT);
      await reopen();
      type BurnCap = { ok: boolean; error?: string; image?: { base64: string; mimeType: string; mask?: string; source?: { sopUid?: string; frame?: number } } };
      const burnCapture = async () => {
        const c = await call<BurnCap>(win, "assistantViewerCmd", "probe", { kind: "captureView" });
        if (!c.ok || !c.image) throw new Error(`captureView: ${c.error}`);
        return { dataUrl: `data:${c.image.mimeType};base64,${c.image.base64}`, mask: c.image.mask, source: c.image.source };
      };
      await burnFrameMaskSection(burn, burnCapture, check, OUT);
      // 3 枚目を表示した状態で、全フレーム対象のマスクを置いて実際に送る
      const t = { xs: [8, 56, 56, 8], ys: [8, 8, 24, 24], sopInstanceUids: [burn.sop], frames: [] as number[] };
      const r = await fetch(`${api}/api/anonymizer/masks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seriesUid: burn.seriesUid, frames: [], rects: [], polygons: [t] }) });
      check(r.ok, "マスクを登録できる", r.status);
      await reopen();
      const sent0 = lan.hits.length;
      await sendView("複数フレームの画像を説明してください");
      const cw = await consent();
      check(!!cw, "複数フレームの画像でも確認の窓が出る");
      if (cw) {
        const note = (await cw.getByTestId("ai-consent-mask").textContent()) ?? "";
        check(!note.includes("マスクが無い"), "確認の窓は「マスクが無い」と出さない", note);
        await shot(cw, "09-consent-frames");
        await answer(cw, true);
      }
      await win.getByTestId("assistant-msg-bot").filter({ hasText: "了解" }).waitFor({ state: "visible", timeout: 15_000 });
      check(lan.hits.length === sent0 + 1, "1 回送る", lan.hits.length - sent0);
      const url = /"url":"(data:image\/[a-z]+;base64,[^"]+)"/.exec(lan.hits.at(-1)!.body.toString("utf8"))?.[1] ?? "";
      fs.writeFileSync(path.join(OUT, "burn-sent.png"), Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
      const white = url ? (await analyze(burn.viewer, url)).white : -1;
      check(white === 0, "実際に送った画像の白い矩形が塗りつぶされている", { white });
    }

    console.log("\n[9c] 焼き込みありと記録された画像は、確認の窓に出る（マスクなし）");
    for (const burned of ["YES", "NO"] as const) {
      await openBurnFrameViewer(d, OUT, burned);
      await reopen();
      const n = lan.hits.length;
      await sendView(`焼き込みの記録 ${burned}`);
      const cw = await consent();
      check(!!cw, `確認の窓が出る（${burned}）`);
      if (cw) {
        const note = (await cw.getByTestId("ai-consent-mask").textContent()) ?? "";
        check(note.includes("マスクが無い") || note.includes("マスクは"), `前提（${burned}）: マスクの無い画像の注意が出ている`, note);
        check(note.includes("焼き込まれている」と記録") === (burned === "YES") && !note.includes("確かめられません"), `焼き込みの記録の文は YES のときだけ（${burned}）`, note);
        await shot(cw, `09c-consent-burned-${burned}`);
        await answer(cw, false);
      }
      check(lan.hits.length === n, `取り消したので送らない（${burned}）`);
    }

    console.log("\n[10] 送信の記録");
    const csv = fs.readFileSync(path.join(userData, "ai-send-log", "ai-sends.csv"), "utf8");
    fs.writeFileSync(path.join(OUT, "ai-sends.csv"), csv);
    check(csv.split(/\r?\n/).filter(Boolean).length >= 7, "送った・取り消したが行として残る");
    check(!csv.includes(generated.slice(0, 40)) && !csv.includes("説明してください") && !csv.includes("プラグインからの指示"), "画像と本文は書かない");
  } catch (e) {
    check(false, `例外: ${e instanceof Error ? e.stack : String(e)}`);
    for (const [i, p] of d.app.windows().entries()) await p.screenshot({ path: path.join(OUT, `error-${i}.png`) }).catch(() => undefined);
  } finally {
    await d.stop().catch(() => undefined);
    restore();
    lan.close();
    pc.close();
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
  process.exitCode = summary() ? 1 : 0;
}

void main();
