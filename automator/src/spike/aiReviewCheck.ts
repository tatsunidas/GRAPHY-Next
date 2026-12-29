/*
 * 実機検証: 利用者の名前、AI 結果の採否（一覧・採用・却下・修正して採用・履歴・CSV）、AI モデルの台帳と host API、
 * レポートの 1 行目への自動入力、MCP の読み取り。合成 CT だけを使う（scripts/make-roi-series-phantom.py の #1）。
 *
 * 実行（本体の automator フォルダで）:
 *   GRAPHY_TEST_PYTHON=<pydicom と numpy のある python> npx tsx src/spike/aiReviewCheck.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { openViewerWith } from "./crossPointHelpers.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "ai-review-check");
const DATA = path.join(OUT, "data");
const PLUGIN_IDS = ["ai-ledger-provider", "ai-ledger-caller"];
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function installPlugins(): void {
  for (const id of PLUGIN_IDS) {
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(path.join(AUTOMATOR_ROOT, "plugins", id), dst, { recursive: true });
  }
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync(process.env.GRAPHY_TEST_PYTHON ?? "python3", [path.join(AUTOMATOR_ROOT, "scripts", "make-roi-series-phantom.py"), DATA]);
  for (const f of fs.readdirSync(DATA)) if (!f.startsWith("s1_")) fs.rmSync(path.join(DATA, f));
  installPlugins();
  const userData = path.join(OUT, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (allowAnalysis: boolean, includePhi = false) =>
    fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled: true, includePhi, allowAnalysis }));
  prefs(false);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  try {
    await d.start();
    await resetDb(d.ports.http);
    const api = `http://127.0.0.1:${d.ports.http}`;
    const req = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(api + url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    };
    const ok = async (method: string, url: string, body?: unknown) => {
      const r = await req(method, url, body);
      if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.json)}`);
      return r.json;
    };
    // 前回の実行の名前・確認が残っていない状態から始める
    await ok("PUT", "/api/settings", { "operator.name": "", "operator.affiliation": "", "operator.role": "" });
    await ok("PUT", "/api/ai-models/policy", { confirmedOnly: false });
    for (const [modelId, version] of [["phantom-seg", "1.0"], ["phantom-nc", "2.0"]]) {
      await req("PUT", "/api/ai-models/confirmation", { pluginId: "ai-ledger-provider", modelId, version, status: "UNCONFIRMED" });
    }
    await importPaths(d.ports.http, [DATA]);

    const main = d.page;
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload();
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    const shot = async (page: Page, name: string) => {
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    };
    const openReview = async () => {
      await main.getByTestId("mainscreen-menu-function").click();
      await main.getByTestId("menu-item-ai-review").click();
      await main.getByTestId("ai-review-dialog").waitFor({ state: "visible", timeout: 15_000 });
    };
    const closeReview = () => main.getByTestId("ai-review-close").click();

    console.log("\n[1] 一覧の空・読込中・エラー");
    await openReview();
    await main.getByTestId("ai-review-empty").waitFor({ state: "visible", timeout: 15_000 });
    await shot(main, "1-empty");
    check((await main.getByTestId("ai-review-row").count()) === 0, "AI の結果が無い間は空の表示");
    await closeReview();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    await main.route("**/api/ai-results*", async (route) => {
      await held;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "test failure" }) });
    });
    await openReview();
    await main.getByTestId("ai-review-loading").waitFor({ state: "visible", timeout: 10_000 });
    await shot(main, "2-loading");
    release();
    await main.getByTestId("ai-review-error").waitFor({ state: "visible", timeout: 15_000 });
    await shot(main, "3-error");
    check((await main.getByTestId("ai-review-row").count()) === 0 && (await main.getByTestId("ai-review-empty").count()) === 0,
      "読めないときは、空とは言わずにエラーを出す", await main.getByTestId("ai-review-error").textContent());
    await main.unroute("**/api/ai-results*");
    await closeReview();

    console.log("\n[2] AI の結果を保存する");
    const study = (await ok("GET", "/api/studies"))[0].studyInstanceUid as string;
    const series = (await ok("GET", `/api/studies/${study}/series`))[0].seriesInstanceUid as string;
    const layout = await ok("GET", `/api/studies/${study}/series/${series}/layout`);
    const sops = [...layout.cells].sort((a: { z: number }, b: { z: number }) => a.z - b.z).map((c: { sopInstanceUid: string }) => c.sopInstanceUid);
    const ipp = (z: number) => [0.5, 0.5, z * 2];
    const rect = (x0: number) => {
      const m = Buffer.alloc(64 * 64);
      for (let y = 8; y < 40; y++) for (let x = x0; x < x0 + 32; x++) m[y * 64 + x] = 1;
      return m.toString("base64");
    };
    const algorithm = (name: string, version: string) => ({ type: "AUTOMATIC", name, version });
    const producer = (name: string, version: string) => ({ id: "ai-ledger-provider", name: "Ledger Provider", version: "0.1.0", algorithm: algorithm(name, version) });
    const seg = (description: string, frames: [number, number][], by: ReturnType<typeof producer> | null, spacing = 2) =>
      ok("POST", "/api/dicom/seg", {
        studyInstanceUid: study, seriesInstanceUid: series, rows: 64, columns: 64, imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        pixelSpacing: [1, 1], sliceThickness: 2, spacingBetweenSlices: spacing, seriesDescription: description,
        producer: by,
        segments: [{ number: 1, label: "square", color: [255, 0, 0], frames: frames.map(([z, x0]) => ({ sopInstanceUid: sops[z], imagePositionPatient: ipp(z), mask: rect(x0) })) }],
      });
    await seg("phantom mask AI", [[1, 8], [2, 8]], producer("phantom-seg", "1.0"));
    await seg("phantom mask fixed", [[1, 16], [2, 16], [3, 16]], null);
    await seg("phantom mask no spacing", [[1, 8]], null, 0);
    await seg("phantom mask one more", [[1, 8], [2, 8], [3, 8]], null);
    const derived = (description: string, parametricMap: object | null, by: ReturnType<typeof producer>) => {
      const pixels = Buffer.alloc(64 * 64 * (parametricMap ? 4 : 2)).toString("base64");
      return ok("POST", "/api/series/derived", {
        studyInstanceUid: study, seriesInstanceUid: series, seriesDescription: description, rows: 64, columns: 64, pixelSpacing: [1, 1],
        sliceThickness: 2, spacingBetweenSlices: 2, imageOrientationPatient: [1, 0, 0, 0, 1, 0], producer: by, parametricMap,
        frames: [0, 1].map((z) => ({ instanceNumber: z + 1, imagePositionPatient: ipp(z), pixels })),
      });
    };
    await derived("phantom map", { label: "PHANTOM", explanation: "phantom", unitCode: "1", unitMeaning: "no units" }, producer("phantom-map", "0.1"));
    await derived("phantom derived", null, producer("phantom-seg", "1.0"));
    await ok("POST", "/api/dicom/gsps", {
      studyInstanceUid: study, seriesInstanceUid: series, seriesDescription: "phantom marks", producer: producer("phantom-seg", "1.0"),
      graphics: [{ sopInstanceUid: sops[1], type: "POLYLINE", points: [8, 8, 40, 8, 40, 40, 8, 40, 8, 8] }], texts: [],
    });
    const listed = (await ok("GET", "/api/ai-results")).results as { kind: string; status: string }[];
    check(listed.length === 4 && ["SEG", "PARAMETRIC_MAP", "DERIVED", "PRESENTATION_STATE"].every((k) => listed.some((r) => r.kind === k)),
      "AI の来歴がある 4 件だけが一覧に出る（手で直した 2 件は出ない）", listed.map((r) => r.kind));

    console.log("\n[3] 名前の入力と、採用・却下・取り消し・履歴");
    await openReview();
    const rows = main.getByTestId("ai-review-row");
    await rows.first().waitFor({ state: "visible", timeout: 15_000 });
    const row = (kind: string) => main.locator(`[data-testid="ai-review-row"][data-kind="${kind}"]`);
    const statusOf = (kind: string) => row(kind).getAttribute("data-status");
    const waitStatus = async (kind: string, status: string) => {
      for (let i = 0; i < 50 && (await statusOf(kind)) !== status; i++) await sleep(200);
      return statusOf(kind);
    };
    await row("SEG").click();
    await main.getByTestId("ai-review-accept").click();
    await main.getByTestId("operator-prompt").waitFor({ state: "visible", timeout: 10_000 });
    await shot(main, "4-name-prompt");
    check(await main.getByTestId("operator-prompt-save").isDisabled(), "名前が空のままは保存できない");
    await main.getByTestId("operator-prompt-cancel").click();
    check((await ok("GET", "/api/ai-results")).results.every((r: { status: string }) => r.status === "UNREVIEWED"), "やめたら何も記録しない");
    check((await req("POST", "/api/ai-reviews", { seriesInstanceUid: series, decision: "ACCEPTED" })).status >= 400, "AI の来歴の無いシリーズへの記録は断る");
    await main.getByTestId("ai-review-accept").click();
    await main.getByTestId("operator-prompt-name").fill("検査 利用者");
    await main.getByTestId("operator-prompt-affiliation").fill("合成データ室");
    await main.getByTestId("operator-prompt-role").selectOption("PHYSICIAN");
    await main.getByTestId("operator-prompt-save").click();
    check((await waitStatus("SEG", "ACCEPTED")) === "ACCEPTED", "名前を入れると採用が記録される");
    check(!!(await main.getByTestId("statusbar-operator").textContent())?.includes("検査 利用者"), "状態バーに操作者の名前", await main.getByTestId("statusbar-operator").textContent());
    await row("PARAMETRIC_MAP").click();
    await main.getByTestId("ai-review-comment").fill("合成の値, \"引用\"");
    await main.getByTestId("ai-review-reject").click();
    check((await waitStatus("PARAMETRIC_MAP", "REJECTED")) === "REJECTED", "却下が記録される（コメントつき）");
    check(await main.getByTestId("operator-prompt").count() === 0, "名前があれば聞き直さない");
    await row("DERIVED").click();
    await main.getByTestId("ai-review-accept").click();
    await waitStatus("DERIVED", "ACCEPTED");
    await main.getByTestId("ai-review-history").click();
    await main.getByTestId("ai-history-dialog").waitFor({ state: "visible" });
    await main.getByTestId("ai-history-comment").fill("取り消しの確認");
    await main.getByTestId("ai-history-revoke").click();
    await main.waitForFunction(() => document.querySelectorAll('[data-testid="ai-history-row"]').length === 2, undefined, { timeout: 15_000 });
    await shot(main, "5-history");
    const decisions = await main.getByTestId("ai-history-row").evaluateAll((e) => e.map((x) => x.getAttribute("data-decision")));
    check(decisions.includes("ACCEPTED") && decisions.includes("REVOKED"), "履歴に採用と取り消しが残る", decisions);
    await main.getByTestId("ai-history-close").click();
    check((await waitStatus("DERIVED", "UNREVIEWED")) === "UNREVIEWED", "取り消すと未確認に戻る");

    console.log("\n[4] 修正して採用");
    await row("SEG").click();
    await main.getByTestId("ai-review-revise").click();
    await main.getByTestId("ai-revise-dialog").waitFor({ state: "visible" });
    const pick = main.getByTestId("ai-revise-pick");
    await pick.locator("option").nth(1).waitFor({ state: "attached", timeout: 15_000 });
    const option = async (text: string) => (await pick.locator("option").filter({ hasText: text }).getAttribute("value"))!;
    await pick.selectOption(await option("phantom mask no spacing"));
    await main.getByTestId("ai-revise-reason").waitFor({ state: "visible", timeout: 30_000 });
    await shot(main, "6-revise-reason");
    check((await main.getByTestId("ai-revise-reason").getAttribute("data-reason")) === "sliceSpacing" && (await main.getByTestId("ai-revise-table").count()) === 0,
      "間隔の書かれていない版は、理由を出して数値を出さない", await main.getByTestId("ai-revise-reason").textContent());
    await pick.selectOption(await option("phantom mask fixed"));
    await main.getByTestId("ai-revise-table").waitFor({ state: "visible", timeout: 30_000 });
    const cell = async (id: string) => (await main.getByTestId(`ai-revise-${id}`).textContent())!;
    const volumes = [await cell("before"), await cell("after"), await cell("added"), await cell("removed")];
    // 32×32 画素 × 1×1×2 mm = 2.048 mL/枚。前 2 枚、後 3 枚、共通の 2 枚は x を 8 画素ずらした（1 枚につき 256 画素＝0.512 mL の追加と削除）。追加は 3 枚目の 2.048 mL を含め 3.072 mL
    check(volumes.join("|") === "4.1 mL|6.1 mL|3.1 mL|1.0 mL", "体積の差が既知値", volumes);
    // 変化が最大なのは直した版にしか無い 3 枚目（1024 画素）だが、両方の版が見えるスライス（2 枚目）を描く
    const caption = () => main.getByTestId("ai-revise-slice").textContent();
    const total = (layout.nZ as number).toString();
    await main.getByTestId("ai-revise-slice").waitFor({ state: "visible", timeout: 15_000 });
    check((await caption()) === `元の画像のスライス 2 / ${total}`, "差の図にスライス番号が出る", await caption());
    check((await main.getByTestId("ai-revise-slice-note").count()) === 0, "両方の版が見えるスライスに、片方だけの断りは出ない");
    // 図の中の、色のある画素の数（背景 42,48,56 以外）
    const painted = async (key: string) => main.getByTestId(`ai-revise-canvas-${key}`).evaluate((c: HTMLCanvasElement) => {
      const px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] !== 42 || px[i + 1] !== 48 || px[i + 2] !== 56) n++;
      return n;
    });
    const counts = [await painted("before"), await painted("after"), await painted("diff")];
    check(counts.join("|") === "1024|1024|1280", "AI の結果の図も直した版の図も、マスクが写っている", counts);
    await shot(main, "7-revise-diff");
    await pick.selectOption(await option("phantom mask one more"));
    await main.getByTestId("ai-revise-slice-note").waitFor({ state: "visible", timeout: 30_000 });
    check((await caption()) === `元の画像のスライス 4 / ${total}` && (await main.getByTestId("ai-revise-slice-note").getAttribute("data-side")) === "onlyAfter",
      "違いが片方の版にしか無いときは、理由を出してそのスライスを描く", [await caption(), await main.getByTestId("ai-revise-slice-note").textContent()]);
    await shot(main, "7b-revise-one-side");
    await pick.selectOption(await option("phantom mask fixed"));
    await main.getByTestId("ai-revise-slice").waitFor({ state: "visible", timeout: 30_000 });
    await main.getByTestId("ai-revise-record").click();
    check((await waitStatus("SEG", "ACCEPTED_WITH_CHANGES")) === "ACCEPTED_WITH_CHANGES", "修正して採用が記録される");
    await shot(main, "8-list");

    console.log("\n[5] CSV");
    await main.getByTestId("ai-review-csv-copy").click();
    await sleep(500);
    const csv: string = await d.app.evaluate(({ clipboard }) => clipboard.readText());
    const lines: string[] = csv.split("\r\n").filter(Boolean);
    check(!lines.some((l) => l.startsWith("未確認") && l.includes("取り消しの確認")), "未確認の行に、取り消した人のコメントは出ない", lines);
    check(lines.length === 5 && csv.includes("修正して採用") && csv.includes("却下") && csv.includes('""引用""'), "CSV は見出しと 4 件", lines);
    const saved = path.join(OUT, "ai-results.csv");
    await d.app.evaluate(({ session }, target) => {
      session.defaultSession.removeAllListeners("will-download");
      session.defaultSession.on("will-download", (_e: unknown, item: { setSavePath(p: string): void }) => item.setSavePath(target));
    }, saved);
    await main.getByTestId("ai-review-csv-save").click();
    for (let i = 0; i < 50 && !fs.existsSync(saved); i++) await sleep(200);
    await sleep(500);
    const file = fs.existsSync(saved) ? fs.readFileSync(saved, "utf8") : "";
    check(file.startsWith("﻿") && file.includes("検査 利用者"), "保存した CSV は BOM つきで日本語が読める", file.slice(0, 200));
    await closeReview();

    console.log("\n[6] 環境設定");
    await main.getByTestId("statusbar-operator").click();
    await main.getByTestId("settings-dialog").waitFor({ state: "visible" });
    await shot(main, "9-settings-operator");
    check((await main.getByTestId("settings-field-operator.name").inputValue()) === "検査 利用者", "利用者の設定に入力した名前");
    await main.getByTestId("settings-cat-aiModels").click();
    await main.getByTestId("ai-models-row").first().waitFor({ state: "visible", timeout: 15_000 });
    const model = (id: string) => main.locator(`[data-testid="ai-models-row"][data-model="${id}"]`);
    check((await model("phantom-seg").getAttribute("data-status")) === "UNCONFIRMED" && (await model("phantom-nc").getAttribute("data-status")) === "NONCOMMERCIAL",
      "申告の無いままは未確認、非商用の申告は非商用");
    await main.getByTestId("ai-models-expand-phantom-nc").click();
    check((await main.getByTestId("ai-models-confirm-phantom-nc").count()) === 0, "非商用には確認のボタンが無い");
    await main.getByTestId("ai-models-confirmed-only").click();
    for (let i = 0; i < 50 && !(await main.getByTestId("ai-models-confirmed-only").isChecked()); i++) await sleep(200);
    check(await main.getByTestId("ai-models-confirmed-only").isChecked() && (await ok("GET", "/api/ai-models")).confirmedOnly === true, "「確認済みだけ使う」がオンで保存される");
    await shot(main, "10-models");

    const settingsClose = async () => {
      await main.getByTestId("dialog-close-button").click();
      await main.getByTestId("settings-dialog").waitFor({ state: "hidden", timeout: 10_000 });
    };
    await settingsClose();
    console.log("\n[7] host API（確認済みだけ使う）");
    await selectFirstStudy(main, createStepRecorder());
    const viewer = await openViewerWith(d, "phantom recon A");
    for (const id of ["ai-ledger-provider", "ai-ledger-caller"]) {
      await viewer.getByTestId("viewer2d-menu-plugins").click();
      await viewer.getByTestId(`plugin-item-${id}`).click();
      await sleep(700);
    }
    type Item = { pluginId?: string; compatible: boolean; reason?: string; models?: { modelId: string; status: string; selectable: boolean }[] };
    const list = () => viewer.evaluate(() => (window as unknown as { __alList(): Promise<unknown[]> }).__alList()) as Promise<Item[]>;
    const runs = () => viewer.evaluate(() => (window as unknown as { __alRuns?: number }).__alRuns ?? 0);
    const before = await list();
    check(before.length === 1 && before[0].compatible === false && before[0].reason === "model-not-confirmed" && before[0].models?.[0]?.status === "UNCONFIRMED",
      "未確認の提供側は理由つきで使えない", before);
    const refused = await viewer.evaluate(() => (window as unknown as { __alCall(): Promise<unknown> }).__alCall()) as { ok: boolean; error?: string; message?: string };
    check(refused.ok === false && refused.error === "model-not-confirmed" && (await runs()) === 0 && (await viewer.getByTestId("plugincall-dialog").count()) === 0,
      "呼んでも断り、相手は動かず確認も出ない", refused);

    await main.getByTestId("statusbar-operator").click();
    await main.getByTestId("settings-cat-aiModels").click();
    await main.getByTestId("ai-models-expand-phantom-seg").click();
    await main.getByTestId("ai-models-confirm-phantom-seg").click();
    await main.getByTestId("ai-models-confirm-dialog").waitFor({ state: "visible" });
    check(await main.getByTestId("ai-models-confirm-ok").isDisabled(), "条文の場所が空では確認済みにできない");
    await main.getByTestId("ai-models-confirm-terms").fill("https://example.org/terms");
    await shot(main, "11-confirm");
    await main.getByTestId("ai-models-confirm-ok").click();
    for (let i = 0; i < 50 && (await model("phantom-seg").getAttribute("data-status")) !== "CONFIRMED"; i++) await sleep(200);
    check((await model("phantom-seg").getAttribute("data-status")) === "CONFIRMED", "利用者の操作で確認済みになる");
    const inside = async (id: string) => {
      const b = (await main.getByTestId(id).boundingBox())!;
      const dlg = (await main.getByTestId("settings-dialog").boundingBox())!;
      return b.x >= dlg.x && b.x + b.width <= dlg.x + dlg.width;
    };
    check(await inside("ai-models-withdraw-phantom-seg"), "確認を取り下げるボタンが窓の内側に収まる");
    await shot(main, "12-models-confirmed");
    await settingsClose();
    const after = await list();
    check(after[0].compatible === true && after[0].models?.[0]?.selectable === true, "確認後は使える", after);
    const call = viewer.evaluate(() => (window as unknown as { __alCall(): Promise<unknown> }).__alCall()) as Promise<{ ok: boolean }>;
    await viewer.getByTestId("plugincall-allow").click({ timeout: 15_000 });
    check((await call).ok === true && (await runs()) === 1, "呼べて相手が動く");

    console.log("\n[8] レポートの 1 行目");
    await main.getByTestId("report-toolbar-button").click();
    await main.getByTestId("report-close").waitFor({ state: "visible", timeout: 20_000 });
    await main.waitForFunction(() => Array.from(document.querySelectorAll('input[placeholder="氏名"]')).some((e) => (e as HTMLInputElement).value !== ""), undefined, { timeout: 30_000 });
    const author = main.getByPlaceholder("氏名").first();
    await author.scrollIntoViewIfNeeded();
    await shot(main, "13-report");
    check((await author.inputValue()) === "検査 利用者", "新しいレポートの 1 行目に利用者が入る", await author.inputValue());
    const stored = await ok("GET", `/api/reports?studyUid=${study}`);
    const detail = await ok("GET", `/api/reports/${stored[0].id}`);
    check(detail.participants?.[0]?.participationType === "AUTHOR" && detail.participants[0].organization === "合成データ室", "著者・所属つきで保存される", detail.participants);
    await author.fill("別の 記載者");
    check((await author.inputValue()) === "別の 記載者", "利用者が直せる");
    await main.getByTestId("report-close").click();

    console.log("\n[9] MCP");
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
    await d.app.evaluate(({ dialog }) => {
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    mcp = McpStdio.fromRepo(endpoint, "ai-review-check");
    await mcp.init();
    const toolNames = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    check(!(await toolNames()).some((n) => n.startsWith("list_ai_")), "解析の実行がオフならツールが一覧に出ない");
    const off = await mcp.call("list_ai_results", {});
    check(off.isError && /analysis-disabled/.test(off.text), "オフで呼んでも断る", off.text);
    prefs(true);
    const results = await mcp.call("list_ai_results", {});
    check(!results.isError && /ACCEPTED_WITH_CHANGES/.test(results.text) && !/PHANTOM|検査 利用者|合成の値|phantom mask|1\.2\.826|2\.25\./.test(results.text),
      "採否は返り、名前・コメント・説明・UID は返らない", results.text.slice(0, 500));
    const models = await mcp.call("list_ai_models", {});
    check(!models.isError && /"CONFIRMED"/.test(models.text) && !/検査 利用者|example\.org/.test(models.text), "モデルは返り、確認した人と条文の場所は返らない", models.text.slice(0, 500));
    prefs(true, true);
    const phi = await mcp.call("list_ai_results", {});
    check(phi.text.includes("検査 利用者"), "患者情報を返す設定がオンなら名前が出る（伏せる検査が空振りでない）", phi.text.slice(0, 300));
  } finally {
    mcp?.close();
    await d.stop();
    for (const id of PLUGIN_IDS) fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", id), { recursive: true, force: true });
  }
  if (summary()) process.exitCode = 1;
}

void main();
