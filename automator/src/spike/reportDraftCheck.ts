/*
 * レポートの［AI の下書き…］の実アプリ検査。
 *
 * 本物の Electron ＋ backend。提供元は、この PC の院内アドレスで待つ偽サーバー（「この PC の外」の扱いになる）。
 * 外部の AI サービスへは送らない。本体の確認の窓は画面を実際に押す。合成画像だけを使う。
 * 見るもの: 取り消すと送信 0 回／キー画像と焼き込みマスク／根拠が実在しない文の表示／チェックは全部外れた状態／
 * 選んだ文だけが「所見」に入る／履歴／確定した SR の 1 行／モデル確認の設定がオンで止まること。
 *
 * 実行: cd automator && node <lane_run> <lane> -- npx tsx src/spike/reportDraftCheck.ts
 * 前提: backend jar、python（pydicom・numpy）
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "report-draft");
const DATA = path.join(OUT, "data");
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const LAN_IP = Object.values(os.networkInterfaces())
  .flatMap((v) => v ?? [])
  .find((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) && !a.address.startsWith("172.27."))?.address;

const PATIENT = "DRAFT^SYNTH";
const SENTENCES = [
  { text: "左肺に小さな結節状の陰影があります。", image: 1, box: [620, 300, 720, 420] },
  { text: "心臓の大きさは目立って拡大していません。", image: 2, box: [380, 420, 620, 700] },
  { text: "両側の肺に明らかな浸潤影はありません。", image: 3, box: [120, 180, 880, 780] },
  { text: "前回と比べて大きさは変わりません。", image: 5, box: [1, 1, 2, 2] },
  { text: "縦隔のリンパ節は腫大していません。" },
  { text: "範囲の外を指す文。", image: 1, box: [900, 100, 1300, 300] },
];

interface Hit { url: string; body: string }
function startFake(host: string): Promise<{ url: string; hits: Hit[]; close: () => void }> {
  const hits: Hit[] = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        hits.push({ url: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "```json\n" + JSON.stringify({ sentences: SENTENCES }) + "\n```" }, finish_reason: "stop" }] }));
      });
    });
    server.listen(0, host, () => resolve({ url: `http://${host}:${(server.address() as net.AddressInfo).port}`, hits, close: () => server.close() }));
  });
}

/** 胸部 CT 風の合成 3 枚。左上の隅の白い四角は「焼き込まれた文字」の代わり（マスクで塗る）。 */
function makePhantom(): void {
  fs.mkdirSync(DATA, { recursive: true });
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python", [
    "-c",
    `
import sys, numpy as np
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import generate_uid, ExplicitVRLittleEndian
study, series, frame = generate_uid(), generate_uid(), generate_uid()
yy, xx = np.mgrid[0:256, 0:256]
def ell(cx, cy, rx, ry): return ((xx-cx)/rx)**2 + ((yy-cy)/ry)**2 <= 1
for i in range(3):
    px = np.zeros((256,256), np.int16)
    px[ell(128,130,110,100)] = 1100
    px[ell(84,122,42,66-i*4)] = 250
    px[ell(172,122,42,66-i*4)] = 250
    px[ell(130,148,28+i*3,28+i*3)] = 1250
    px[ell(128,204,16,16)] = 1900
    px[ell(172+i*5,92+i*12,8,8)] = 1600
    px[8:28, 8:88] = 2000
    d = Dataset(); d.SOPClassUID = '1.2.840.10008.5.1.4.1.1.2'; d.SOPInstanceUID = generate_uid()
    d.StudyInstanceUID, d.SeriesInstanceUID, d.FrameOfReferenceUID = study, series, frame
    d.PatientName, d.PatientID = '${PATIENT}', 'DRAFT1'
    d.Modality, d.SeriesNumber, d.InstanceNumber, d.StudyDate = 'CT', 2, i+1, '20261201'
    d.StudyDescription = 'CT chest synthetic'
    d.Rows = d.Columns = 256; d.SamplesPerPixel = 1; d.PhotometricInterpretation = 'MONOCHROME2'
    d.BitsAllocated = 16; d.BitsStored = 16; d.HighBit = 15; d.PixelRepresentation = 1
    d.PixelSpacing = [1,1]; d.SliceThickness = 5; d.ImageOrientationPatient = [1,0,0,0,1,0]; d.ImagePositionPatient = [-128,-128,i*5]
    d.RescaleIntercept = -1024; d.RescaleSlope = 1; d.WindowCenter = 40; d.WindowWidth = 1800
    d.PixelData = px.tobytes()
    d.file_meta = FileMetaDataset(); d.file_meta.MediaStorageSOPClassUID = d.SOPClassUID
    d.file_meta.MediaStorageSOPInstanceUID = d.SOPInstanceUID; d.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    d.save_as(sys.argv[1] + '/ct%d.dcm' % i, enforce_file_format=True)
`,
    DATA,
  ]);
}

/** 画面の img の、画像の割合 (fx, fy) の明るさ。 */
const brightness = (page: Page, testid: string, index: number, fx: number, fy: number) =>
  page.evaluate(
    async ([testid, index, fx, fy]) => {
      const boxes = document.querySelectorAll(`[data-testid="${testid}"]`);
      const img = boxes[index as number].closest("label")!.querySelector("img")!;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      return g.getImageData(Math.floor((fx as number) * c.width), Math.floor((fy as number) * c.height), 1, 1).data[0];
    },
    [testid, index, fx, fy] as const,
  );

async function main(): Promise<void> {
  if (!LAN_IP) throw new Error("院内アドレス（10./192.168./172.16-31.）を持つネットワークが無い");
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  makePhantom();
  const lan = await startFake(LAN_IP);
  // 手元の開発用の設定は退避して、終わりに戻す
  const devFiles = ["ai-providers.json", "secrets.enc.json"].map((f) => path.join(AUTOMATOR_ROOT, "..", "desktop", f));
  const saved = devFiles.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
  devFiles.forEach((f) => fs.rmSync(f, { force: true }));
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`, "--force-device-scale-factor=1"] });
  try {
    await d.start();
    const api = `http://127.0.0.1:${d.ports.http}`;
    const J = async <T>(p: string, method = "GET", body?: unknown): Promise<T> => {
      const r = await fetch(api + p, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${await r.text()}`);
      const text = await r.text();
      return (text ? JSON.parse(text) : null) as T;
    };
    await resetDb(d.ports.http);
    // モデルの確認は設定に残る（resetDb では消えない）ので、前回の分を取り下げてから始める
    const withdraw = () => J("/api/ai-models/confirmation", "PUT", { pluginId: "@host", modelId: "lan:synthetic-vlm", version: "api", weightsSha256: null, status: "UNCONFIRMED" });
    await withdraw().catch(() => undefined);
    await J("/api/ai-models/policy", "PUT", { confirmedOnly: false });
    const page = d.page;
    await page.evaluate("localStorage.setItem('graphy.locale', 'ja'); localStorage.setItem('graphy.report.editorName', '作例 利用者')");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    const imp = await importPaths(d.ports.http, [DATA]);
    check(imp.imported === 3 && imp.failed === 0, "合成 CT を 3 枚取り込めた");
    const study = (await J<{ studyInstanceUid: string; patientId: string }[]>("/api/studies")).find((s) => s.patientId === "DRAFT1")!;
    const series = (await J<{ seriesInstanceUid: string }[]>(`/api/studies/${study.studyInstanceUid}/series`))[0].seriesInstanceUid;
    const sops = (await J<{ sopInstanceUid: string; instanceNumber: number }[]>(`/api/studies/${study.studyInstanceUid}/series/${series}/instances`))
      .sort((a, b) => a.instanceNumber - b.instanceNumber).map((i) => i.sopInstanceUid);
    await J("/api/anonymizer/masks", "POST", { seriesUid: series, frames: [], rects: [], polygons: [{ xs: [6, 90, 90, 6], ys: [6, 6, 30, 30], sopInstanceUids: [sops[0]], frames: [] }] });
    const bodyText = "## 臨床情報\n\n## 手技\n\n## 所見\n\n## 診断\n";
    const newReport = async (title: string) => {
      const r = await J<{ id: string }>("/api/reports", "POST", { patientId: "DRAFT1", studyInstanceUid: study.studyInstanceUid, title, bodyMarkdown: bodyText, clinicalHistory: "（作例の臨床情報）" });
      return r.id;
    };
    const addKeys = (id: string) =>
      J(`/api/reports/${id}`, "PUT", { keyImages: sops.map((sop, i) => ({ sopInstanceUid: sop, seriesInstanceUid: series, frameNumber: null, label: `画像 ${i + 1}`, annotation: "", sortOrder: i })) });
    const getReport = (id: string) => J<{ bodyMarkdown: string; status: string; srSopInstanceUid: string | null }>(`/api/reports/${id}`);

    await d.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.unmaximize();
      w.setSize(1500, 980);
    });
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT, `${name}.png`) });

    const openReport = async (title: string) => {
      await page.getByTestId("search-patientid-input").fill("DRAFT1");
      await page.getByTestId("search-allperiod-chip").click();
      await page.getByTestId("search-submit-button").click();
      await sleep(1500);
      await page.getByText("DRAFT1", { exact: true }).first().click();
      await sleep(500);
      await page.getByRole("button", { name: /レポート管理/ }).first().click();
      await page.locator("tr", { hasText: title }).getByRole("button", { name: "開く", exact: true }).click();
      await page.getByTestId("report-close").waitFor({ timeout: 15_000 });
      await sleep(1500);
    };
    const closeReport = async () => {
      await page.getByTestId("report-close").click();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    };
    const consent = async (timeout = 8000): Promise<Page | null> => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        const w = d.app.windows().find((x) => !x.isClosed() && x.url().endsWith("aiConsent.html"));
        if (w) {
          await w.getByTestId("ai-consent-ok").waitFor({ state: "visible", timeout: 5000 });
          await sleep(600);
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

    console.log("\n[1] 提供元が未設定・キー画像が無いときは押せず、理由を出す");
    const id = await newReport("下書きの検査");
    await openReport("下書きの検査");
    const button = page.getByTestId("report-ai-draft");
    check(await button.isDisabled(), "キー画像が無いと押せない");
    check((await page.getByTestId("report-ai-draft-reason").innerText()).includes("キー画像"), "理由（キー画像）");
    await closeReport();
    await addKeys(id);
    await openReport("下書きの検査");
    check((await button.isDisabled()) && (await page.getByTestId("report-ai-draft-reason").innerText()).includes("提供元"), "提供元が未設定だと押せず理由を出す");
    await closeReport();

    // 院内の宛先（鍵なし）を画像→文章の提供元にする。承認の窓は本体が出す
    const save = page.evaluate((url) => (window as unknown as { graphyDesktop: { aiProvidersSet: (c: unknown) => Promise<{ ok: boolean }> } }).graphyDesktop.aiProvidersSet({
      providers: [{ id: "lan", label: "院内サーバー", kind: "openai", endpoint: url, auth: "none", models: { "image-to-text": "synthetic-vlm" } }],
      defaults: { "image-to-text": "lan" },
    }), lan.url);
    const approval = await consent();
    if (approval) await answer(approval, true);
    check((await save).ok === true, "偽の院内サーバーを提供元にした");

    console.log("\n[2] 材料を選ぶ");
    await openReport("下書きの検査");
    await shot(page, "01-report-button");
    check(!(await button.isDisabled()), "ボタンが押せる");
    await button.click();
    const dialog = page.getByTestId("ai-draft-dialog");
    await page.getByTestId("ai-draft-image").nth(2).waitFor({ timeout: 60_000 });
    await sleep(800);
    await shot(page, "02-choose");
    check((await page.getByTestId("ai-draft-image").count()) === 3, "キー画像 3 枚が材料に出る");
    check((await page.getByTestId("ai-draft-destination").innerText()).includes("synthetic-vlm"), "送り先とモデルが出る");
    check(!(await page.getByTestId("ai-draft-clinical").isChecked()), "臨床情報は外した状態");
    const painted = await brightness(page, "ai-draft-image", 0, 48 / 256, 18 / 256);
    const unpainted = await brightness(page, "ai-draft-image", 1, 48 / 256, 18 / 256);
    check(painted === 0 && unpainted > 200, `焼き込みマスクは登録した画像だけ塗る（塗った ${painted} / 塗っていない ${unpainted}）`);

    console.log("\n[3] 確認の窓で取り消すと、送信は 0 回");
    await page.getByTestId("ai-draft-next").click();
    let w = await consent();
    check(!!w, "確認の窓が出る");
    if (w) {
      await shot(w, "03-consent");
      const origin = await w.getByTestId("ai-consent-origin").innerText();
      check(origin.includes("レポートのキー画像") && origin.includes("3 枚"), `画像の出所: ${origin}`);
      check((await w.locator("#images img").count()) === 3, "窓に画像 3 枚");
      check(await w.getByTestId("ai-consent-mask").isVisible(), "マスクの無い画像があるので注意が出る");
      await answer(w, false);
    }
    await sleep(1000);
    check(lan.hits.length === 0, `取り消すと送信は 0 回 (${lan.hits.length})`);
    check(await dialog.isVisible(), "材料の窓は残る");

    console.log("\n[4] 送る");
    await page.getByTestId("ai-draft-next").click();
    w = await consent();
    if (w) await answer(w, true);
    await page.getByTestId("ai-draft-sentence").first().waitFor({ timeout: 30_000 });
    await sleep(500);
    check(lan.hits.length === 1, `送信は 1 回 (${lan.hits.length})`);
    const sent = JSON.parse(lan.hits[0].body) as { model: string; messages: { content: { type: string; text?: string }[] }[] };
    const parts = sent.messages[0].content;
    check(sent.model === "synthetic-vlm" && parts.filter((p) => p.type === "image_url").length === 3, "画像 3 枚を 1 回で送る");
    const text = parts.find((p) => p.type === "text")!.text!;
    check(text.includes("JSON") && !text.includes("作例の臨床情報") && !lan.hits[0].body.includes("DRAFT"), "指示に臨床情報・患者の名前や ID は入らない");

    console.log("\n[5] 根拠つきの文");
    const cards = page.getByTestId("ai-draft-sentence");
    check((await cards.count()) === 6, "6 文");
    const problems = await cards.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.problem));
    check(JSON.stringify(problems) === JSON.stringify(["", "", "", "NO_SUCH_IMAGE", "NO_EVIDENCE", "OUT_OF_RANGE"]), `確かめられない文: ${JSON.stringify(problems)}`);
    check((await cards.nth(3).innerText()).includes("画像 5 は送っていません"), "送っていない画像は、そう書く");
    const states = await page.getByTestId("ai-draft-check").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).checked));
    check(states.length === 6 && states.every((x) => !x), "チェックは全部外れている");
    check(await page.getByTestId("ai-draft-insert").isDisabled(), "選ぶまで入れられない");
    const img = (await page.getByTestId("ai-draft-evidence-image").boundingBox())!;
    const box = (await page.getByTestId("ai-draft-evidence-box").boundingBox())!;
    check(Math.abs((box.x - img.x) / img.width - 0.62) < 0.01 && Math.abs((box.y - img.y) / img.height - 0.3) < 0.01 && Math.abs(box.width / img.width - 0.1) < 0.01, "枠は示された位置に出る");
    await cards.nth(3).click();
    check((await page.getByTestId("ai-draft-evidence-box").count()) === 0, "確かめられない文には枠を出さない");
    await cards.nth(0).click();
    await page.getByTestId("ai-draft-check").nth(0).check();
    await page.getByTestId("ai-draft-check").nth(1).check();
    await cards.nth(0).click({ position: { x: 300, y: 8 } });
    await shot(page, "04-result");
    check((await getReport(id)).bodyMarkdown === bodyText, "入れる前は本文が変わらない");
    await page.getByTestId("ai-draft-insert").click();
    await dialog.waitFor({ state: "detached", timeout: 15_000 });

    console.log("\n[6] 選んだ文だけが本文に入る");
    await page.getByTestId("ai-draft-history-row").waitFor({ timeout: 10_000 });
    const after = (await getReport(id)).bodyMarkdown;
    check(after === `## 臨床情報\n\n## 手技\n\n## 所見\n${SENTENCES[0].text}  \n${SENTENCES[1].text}\n\n## 診断\n`, `本文: ${JSON.stringify(after)}`);
    check(SENTENCES.slice(2).every((s) => !after.includes(s.text)), "選ばなかった文は入らない");
    const row = await page.getByTestId("ai-draft-history-row").innerText();
    check(row.includes("作例 利用者") && row.includes("synthetic-vlm") && row.includes("3 枚") && row.includes("2 / 6 文"), `履歴: ${row.replace(/\s+/g, " ")}`);
    await page.getByTestId("ai-draft-history-open").click();
    await page.getByTestId("ai-draft-history").scrollIntoViewIfNeeded();
    await shot(page, "05-history");

    console.log("\n[7] 確定した SR と PDF の 1 行");
    page.once("dialog", (dlg) => void dlg.accept());
    await page.getByRole("button", { name: "確定（SR化）" }).click();
    await page.getByTestId("report-pdf-dicom").waitFor({ timeout: 30_000 });
    const fin = await getReport(id);
    const sr = Buffer.from(await (await fetch(`${api}/api/instances/${fin.srSopInstanceUid}/file`)).arrayBuffer());
    check(fin.status === "FINAL" && sr.includes(Buffer.from("AI の下書きを人が確認・編集", "utf8")), "SR に 1 行がある");
    check((await J<{ aiDraftNote: string }>(`/api/reports/${id}/pdf-info`)).aiDraftNote === "AI の下書きを人が確認・編集", "PDF の欄にも渡る");
    await closeReport();
    const plainId = await newReport("下書きを使わない");
    await J(`/api/reports/${plainId}/finalize`, "POST");
    const plain = Buffer.from(await (await fetch(`${api}/api/instances/${(await getReport(plainId)).srSopInstanceUid}/file`)).arrayBuffer());
    check(plain.includes(Buffer.from("所見", "utf8")) && !plain.includes(Buffer.from("下書きを人が確認", "utf8")), "使っていないレポートの SR には無い");

    console.log("\n[8] 「確認済みのモデルだけ」がオンなら、画像の用意も送信もしない");
    await J("/api/ai-models/policy", "PUT", { confirmedOnly: true });
    const blockedId = await newReport("未確認のモデル");
    await addKeys(blockedId);
    await openReport("未確認のモデル");
    await button.click();
    await page.getByTestId("ai-draft-error").waitFor({ timeout: 15_000 });
    await sleep(1500);
    await shot(page, "06-blocked");
    check((await page.getByTestId("ai-draft-error").innerText()).includes("未確認"), "理由が出る");
    check((await page.getByTestId("ai-draft-image").count()) === 0 && (await consent(1500)) === null && lan.hits.length === 1, "画像も確認の窓も出ず、送信は増えない");
    const ledger = await J<{ models: { pluginId: string; modelId: string; status: string }[] }>("/api/ai-models");
    const host = ledger.models.find((m) => m.pluginId === "@host");
    check(host?.modelId === "lan:synthetic-vlm" && host.status === "UNCONFIRMED", "台帳に載り、利用者が確認できる");
    // 利用者の操作で確認する（環境設定の「AI モデル」）
    await page.getByTestId("ai-draft-close").click();
    await closeReport();
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("settings-cat-aiModels").click();
    await page.getByTestId("ai-models-row").first().waitFor({ timeout: 10_000 });
    await shot(page, "07-ai-models");
    await page.getByTestId("ai-models-confirm-lan:synthetic-vlm").click();
    const terms = page.getByTestId("ai-models-confirm-terms");
    await terms.fill("作例の条文の場所");
    await page.getByTestId("ai-models-confirm-ok").click();
    await page.getByTestId("ai-models-withdraw-lan:synthetic-vlm").waitFor({ timeout: 10_000 });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await openReport("未確認のモデル");
    await button.click();
    await page.getByTestId("ai-draft-image").nth(2).waitFor({ timeout: 60_000 });
    check(true, "確認済みにすると使える");
    await page.getByTestId("ai-draft-close").click();
    await J("/api/ai-models/policy", "PUT", { confirmedOnly: false });
    await withdraw();
    await closeReport();
  } finally {
    await d.stop();
    lan.close();
    devFiles.forEach((f, i) => (saved[i] ? fs.writeFileSync(f, saved[i]!) : fs.rmSync(f, { force: true })));
  }
  process.exit(summary() ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
