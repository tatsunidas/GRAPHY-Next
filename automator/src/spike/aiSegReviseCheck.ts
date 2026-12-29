/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/*
 * MPR の対話型 AI 分割と、AI のマスクを 2D ビューアで直して修正量を残す流れの実アプリ検査。
 *
 * 実行: cd automator && npx tsx src/spike/aiSegReviseCheck.ts
 *
 * 推論サーバーはこの検査の中で立てる<b>偽物</b>（実物への接続は確かめない）。画像は合成 CT。
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { canvasBox, openViewerWith } from "./crossPointHelpers.js";
import { writeSyntheticCt } from "./syntheticCt.js";
import { calls, fakeServer, lastBox, lastScribble, mask, points, shape } from "./fakeNnInteractive.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "ai-seg-revise-check");
const { check, summary } = createChecker();

/** 合成 CT の 1 画素の体積 mL。 */
const VOXEL_ML = (0.8 * 0.8 * 2.5) / 1000;
const COS = Math.cos(Math.PI / 6);
const SIN = Math.sin(Math.PI / 6);
/** 患者座標 → 送った画像の添字 [z, y, x]。向き（面内の回転）を指定して合成 CT と同じ式で作る。 */
const voxelOf = (w: number[], oblique: boolean): number[] => {
  const [c, s] = oblique ? [COS, SIN] : [1, 0];
  const d = [w[0] + 25.6, w[1] + 19.2, w[2]];
  return [d[2] / 2.5, (-s * d[0] + c * d[1]) / 0.8, (c * d[0] + s * d[1]) / 0.8];
};

async function consent(driver: DesktopDriver): Promise<Page> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const win = driver.app.windows().find((w) => w.url().endsWith("computeConsent.html") && !w.isClosed());
    if (win) {
      await win.waitForFunction(() => (document.getElementById("dest-url")?.textContent ?? "").length > 0);
      return win;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("同意の窓が開きません");
}

async function register(page: Page, url: string): Promise<void> {
  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("settings-cat-compute").click();
  await page.getByTestId("inference-add").click();
  await page.getByTestId("inference-field-id").fill("gpu");
  await page.getByTestId("inference-field-label").fill("院内 GPU 機");
  await page.getByTestId("inference-field-url").fill(url);
  await page.getByTestId("inference-field-kind").selectOption("nninteractive");
  await page.getByTestId("inference-form-save").click();
  await page.getByTestId("inference-server-gpu").waitFor({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  if (await page.getByTestId("settings-dialog").isVisible()) await page.getByTestId("settings-close").click();
}

/** ステータス行の患者座標（画面の (fx, fy) にマウスを置いて読む）。 */
async function hover(mpr: Page, pane: number, fx: number, fy: number): Promise<{ at: [number, number]; w: number[] }> {
  const box = (await mpr.getByTestId("mpr-viewport").nth(pane).boundingBox())!;
  const at: [number, number] = [Math.round(box.x + box.width / 2 + fx), Math.round(box.y + box.height / 2 + fy)];
  await mpr.mouse.move(at[0] - 3, at[1] - 3);
  await mpr.mouse.move(at[0], at[1], { steps: 2 });
  await mpr.waitForTimeout(300);
  const text = (await mpr.evaluate(`(function(){var e=Array.from(document.querySelectorAll('div')).filter(function(x){return /IJK/.test(x.innerText)&&x.innerText.length<160});return e.length?e[e.length-1].innerText:''})()`)) as string;
  const m = text.match(/X\s*(-?[\d.]+)\s*Y\s*(-?[\d.]+)\s*Z\s*(-?[\d.]+)/);
  if (!m) throw new Error(`座標が読めません: ${text}`);
  return { at, w: [Number(m[1]), Number(m[2]), Number(m[3])] };
}

const settled = async (p: Page, n: number) => {
  await p.waitForFunction((k) => document.querySelector('[data-testid="ai-seg-count"]')?.getAttribute("data-total") === String(k), n, { timeout: 30_000 });
  await p.getByTestId("ai-seg-busy").waitFor({ state: "detached" });
  await p.waitForTimeout(600);
};
const painted = async (p: Page) =>
  p.getByTestId("ai-mpr-overlay").evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.painted ?? 0)));
const near = (got: number[] | undefined, want: number[], tol = 1.01) => !!got && got.every((v, i) => Math.abs(v - want[i]) <= tol);
const count = () => mask.reduce((n, v) => n + (v ? 1 : 0), 0);
const sha = (b: ArrayBuffer) => crypto.createHash("sha256").update(Buffer.from(b)).digest("hex");

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const server = fakeServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  const driver = new DesktopDriver();
  let registry: string | null = null;
  let backup: string | null = null;
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const plain = path.join(OUT_DIR, "plain");
    const oblique = path.join(OUT_DIR, "oblique");
    const root = writeSyntheticCt(plain, { description: "plain ct" });
    writeSyntheticCt(oblique, { root, description: "oblique ct", orientation: [COS, SIN, 0, -SIN, COS, 0] });
    await importPaths(driver.ports.http, [plain, oblique]);
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const base = `http://localhost:${driver.ports.http}`;
    const get = async <T>(p: string): Promise<T> => {
      const r = await fetch(base + p);
      if (!r.ok) throw new Error(`${p}: ${r.status}`);
      return (await r.json()) as T;
    };
    const putSettings = await fetch(`${base}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ "operator.name": "検査 利用者", "operator.affiliation": "合成データ室", "operator.role": "PHYSICIAN" }),
    });
    check(putSettings.ok, "操作者の名前を登録", putSettings.status);

    const cwd = await driver.app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      return process.cwd();
    });
    registry = path.join(cwd, "inference-servers.json");
    backup = fs.existsSync(registry) ? fs.readFileSync(registry, "utf8") : null;
    fs.rmSync(registry, { force: true });

    const main = driver.page;
    const ready = () => main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await ready();
    await main.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await main.reload();
    await ready();
    await register(main, url);
    await selectFirstStudy(main, createStepRecorder());
    const v = await openViewerWith(driver, "plain ct");
    const errors: string[] = [];
    v.on("pageerror", (e) => errors.push(`2d: ${e}`));

    const openMpr = async (desc: string): Promise<Page> => {
      await main.locator('[data-testid^="series-row-"]').filter({ hasText: desc }).first().click();
      const mpr = await driver.waitForNewPage(() => main.locator('button[title="MPR Viewer"]').click(), (u) => u.includes("mpr"));
      mpr.on("pageerror", (e) => errors.push(`mpr: ${e}`));
      await mpr.getByTestId("mpr-ai-seg").waitFor({ state: "visible", timeout: 120_000 });
      await mpr.waitForTimeout(2500);
      return mpr;
    };
    const connect = async (mpr: Page) => {
      await mpr.getByTestId("ai-seg-connect").click();
      const win = await consent(driver);
      await win.getByTestId("consent-ack").check();
      await win.getByTestId("consent-send").click();
      await mpr.getByTestId("ai-seg-tool-point").waitFor({ timeout: 60_000 });
      await mpr.waitForTimeout(800);
    };
    const images = () => calls.filter((c) => c === "set_image").length;

    console.log("\n[1] MPR で開く・同意");
    let mpr = await openMpr("plain ct");
    await mpr.getByTestId("mpr-ai-seg").click();
    await mpr.getByTestId("ai-seg-connect").click();
    const win = await consent(driver);
    await win.getByTestId("consent-cancel").click();
    await mpr.getByTestId("ai-seg-notice").waitFor();
    check(!calls.includes("claim") && images() === 0, "🔴 同意なしでは何も送らない", calls);
    await connect(mpr);
    check(images() === 1, "同意すると画像を 1 回送る", calls);
    await shot(mpr, "1-mpr-ready");

    console.log("\n[2] 3 面の点が同じ座標系で届く");
    let n = 0;
    for (let pane = 0; pane < 3; pane++) {
      const h = await hover(mpr, pane, 24, -14);
      await mpr.mouse.click(h.at[0], h.at[1]);
      await settled(mpr, ++n);
      const got = points[points.length - 1];
      check(near(got, voxelOf(h.w, false)), `面 ${pane + 1} の点は、ステータス行の座標と同じ画素`, { got, want: voxelOf(h.w, false), w: h.w });
      const after = await hover(mpr, pane, 24, -14);
      check(after.w.every((x, i) => Math.abs(x - h.w[i]) < 0.01), `面 ${pane + 1}: 指定しても十字線と断面が動かない`, [h.w, after.w]);
      check((await painted(mpr))[pane] > 0, `面 ${pane + 1} に仮のマスクが出る`, await painted(mpr));
    }
    check(!(await mpr.getByTestId("ai-seg-tool-box").isDisabled()), "体軸に沿う撮影では箱を使える");
    await shot(mpr, "2-mpr-points");

    await mpr.getByTestId("ai-seg-tool-box").click();
    const a = await hover(mpr, 0, -50, -40);
    const b = await hover(mpr, 0, 30, -5);
    await mpr.mouse.move(a.at[0], a.at[1]);
    await mpr.mouse.down();
    await mpr.mouse.move(b.at[0], b.at[1], { steps: 8 });
    await mpr.mouse.up();
    await settled(mpr, ++n);
    const [va, vb] = [voxelOf(a.w, false), voxelOf(b.w, false)];
    check(lastBox.length === 3 && lastBox[0][1] - lastBox[0][0] === 1
      && [1, 2].every((d) => Math.abs(lastBox[d][0] - Math.min(va[d], vb[d])) <= 1.01 && Math.abs(lastBox[d][1] - 1 - Math.max(va[d], vb[d])) <= 1.01),
      "箱は 1 枚の面内で、2 つの角の座標と合う", { lastBox, va, vb });

    await mpr.getByTestId("ai-seg-tool-scribble").click();
    const c = await hover(mpr, 1, -40, 20);
    await mpr.mouse.move(c.at[0], c.at[1]);
    await mpr.mouse.down();
    await mpr.mouse.move(c.at[0] + 70, c.at[1], { steps: 16 });
    await mpr.mouse.up();
    await settled(mpr, ++n);
    check(!!lastScribble && lastScribble.count > 5, "直交する断面のなぞりも送れる", lastScribble);
    await shot(mpr, "3-mpr-box-scribble");

    console.log("\n[3] 確定");
    const voxels = count();
    await mpr.getByTestId("ai-seg-name").fill("MPR球");
    await mpr.getByTestId("ai-seg-confirm").click();
    await mpr.getByTestId("ai-seg-panel").waitFor({ state: "detached", timeout: 30_000 });
    await mpr.waitForTimeout(1500);
    check((await painted(mpr)).some((x) => x > 0), "確定したマスクは 3 面に出し続ける", await painted(mpr));
    await shot(mpr, "4-mpr-confirmed");

    await v.bringToFront();
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByRole("button", { name: /ROI マネージャ|ROI manager/i }).first().click();
    const row = v.locator('[data-testid="roi-row"][data-kind="painted"]');
    await row.first().waitFor({ timeout: 30_000 });
    check((await row.count()) === 1, "開いている 2D ビューアに塗り ROI が 1 つ出る", await row.count());
    check(((await v.getByTestId("roi-row-note").first().textContent()) ?? "").includes("院内 GPU 機"), "由来の注記が付く");
    const volume = async () => Number(/([\d.]+)\s*mL/.exec((await v.getByTestId("mask-summary").first().innerText()))?.[1] ?? NaN);
    await v.waitForTimeout(1500);
    check(Math.abs((await volume()) - voxels * VOXEL_ML) <= 0.06, "体積が、送られたマスクの画素数と合う", [await volume(), voxels * VOXEL_ML]);
    await shot(v, "5-2d-roi");

    console.log("\n[4] 確定してから保存するまでの修正量");
    const zText = async () => (await v.getByTestId("series-viewer-root").first().locator("xpath=..").innerText()).match(/Z\s*(\d+)\s*\/\s*8/)?.[1];
    /** 消しゴム（直径 4 mm）で、体積が減るまで横線を順に引く。 */
    const eraseUntilSmaller = async (from: number, offsets: number[]) => {
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByRole("button", { name: /消しゴム/ }).first().click();
      await v.waitForTimeout(1200);
      const size = v.getByTestId("brush-diameter");
      await size.fill("4");
      await size.press("Enter");
      const box = await canvasBox(v.getByTestId("series-viewer-root").first());
      const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
      for (const dy of offsets) {
        await v.mouse.move(cx - 150, cy + dy);
        await v.mouse.down();
        await v.mouse.move(cx + 150, cy + dy, { steps: 60 });
        await v.mouse.up();
        await v.waitForTimeout(900);
        if ((await volume()) < from) break;
      }
    };
    // 復元した ROI は、筆のボタンで編集対象にしてから直す
    const brush = row.first().getByTestId("roi-active-brush");
    if ((await brush.getAttribute("data-active")) !== "1") await brush.click();
    await v.waitForTimeout(500);
    await v.getByTestId("mask-slice-next").first().click();
    await v.waitForTimeout(1500);
    const before = await volume();
    await eraseUntilSmaller(before, [0, 16, -16, 32, -32, 48, -48, 64, -64]);
    check((await volume()) < before, "消しゴムで減る", [before, await volume()]);
    await row.first().getByRole("button", { name: "SEG ⬇" }).click();
    type Result = {
      kind: string; studyInstanceUid: string; seriesInstanceUid: string; sopInstanceUid: string;
      savedRevision: { revision: Revision } | null; latest: { revision: Revision | null } | null;
    };
    type Revision = { reason: string | null; labels: { beforeVoxels: number; afterVoxels: number; addedVoxels: number; removedVoxels: number; dice: number | null }[] };
    const results = async () => (await get<{ results: Result[] }>("/api/ai-results")).results.filter((r) => r.kind === "SEG");
    const waitResults = async (k: number) => {
      for (let i = 0; i < 60 && (await results()).length < k; i++) await v.waitForTimeout(500);
      return results();
    };
    // 修正量は SEG の保存の直後に書かれる。一覧に SEG が出ただけでは足りない
    let [first] = await waitResults(1);
    for (let i = 0; i < 40 && !first?.savedRevision; i++) {
      await v.waitForTimeout(500);
      [first] = await results();
    }
    const saved = first?.savedRevision?.revision.labels[0];
    check(!!saved && saved.beforeVoxels === voxels && saved.removedVoxels > 0 && saved.addedVoxels === 0
      && saved.afterVoxels === voxels - saved.removedVoxels, "確定時との差が、保存した SEG に残る", { saved, voxels });
    check(!!saved && Math.abs(saved.dice! - (2 * saved.afterVoxels) / (voxels + saved.afterVoxels)) < 1e-9, "Dice が真値と一致", saved);
    const fileOf = async (r: Result) => sha(await (await fetch(`${base}/api/instances/${r.sopInstanceUid}/file`)).arrayBuffer());
    const originalSha = await fileOf(first);
    v.once("dialog", (d) => void d.accept());
    await row.first().getByTestId("roi-row-delete").click();
    await v.waitForTimeout(1500);
    check((await row.count()) === 0, "元の塗り ROI を消す", await row.count());

    console.log("\n[5] ビューアで直して、修正して採用");
    await main.bringToFront();
    await main.getByTestId("mainscreen-menu-function").click();
    await main.getByTestId("menu-item-ai-review").click();
    const review = main.locator('[data-testid="ai-review-row"][data-kind="SEG"]');
    await review.first().click();
    await main.getByTestId("ai-review-revise").click();
    await main.getByTestId("ai-revise-fix").waitFor();
    check(await main.getByTestId("ai-revise-record").isDisabled(), "版を選ぶまで記録できない");
    await shot(main, "6-revise");
    await main.getByTestId("ai-revise-fix").click();
    const panel = v.getByTestId("seg-revise-panel");
    await panel.waitFor({ timeout: 30_000 });
    await v.waitForFunction(() => document.querySelector('[data-testid="seg-revise-panel"]')?.getAttribute("data-phase") !== "waiting"
      && document.querySelector('[data-testid="seg-revise-panel"]')?.getAttribute("data-phase") !== "loading", null, { timeout: 60_000 });
    check((await panel.getAttribute("data-phase")) === "editing", "元の画像に AI のマスクを塗り ROI で開く", await panel.innerText());
    await v.bringToFront();
    await v.waitForTimeout(1500);
    const loaded = await volume();
    check(Math.abs(loaded - saved!.afterVoxels * VOXEL_ML) <= 0.06, "開いたマスクの体積が SEG と合う", [loaded, saved!.afterVoxels * VOXEL_ML]);
    check((await zText()) !== "1", "マスクのあるスライスを表示して始まる", await zText());
    // 直前に編集対象のマスクを消している（編集を切った状態）。それでも開いたマスクが塗り先になる
    check((await row.first().getByTestId("roi-active-brush").getAttribute("data-active")) === "1", "開いたマスクが編集対象になる");
    await shot(v, "7-fixing");
    // 体積の表示は小数 2 桁なので、画素の多い次の塗ったスライスで直す
    await v.getByTestId("mask-slice-next").first().click();
    await v.waitForTimeout(1500);
    await eraseUntilSmaller(loaded, [-32, 32, -16, 16, -48, 48, 0, -64, 64]);
    const edited = await volume();
    check(edited < loaded, "直せる", [loaded, edited]);
    await shot(v, "7-fixed");
    await v.getByTestId("seg-revise-finish").click();
    await shot(v, "8-fixing-confirm");
    await v.getByTestId("seg-revise-ok").click();
    await panel.waitFor({ state: "detached", timeout: 60_000 });

    await main.bringToFront();
    await main.getByTestId("ai-revise-table").waitFor({ timeout: 60_000 });
    check((await main.getByTestId("ai-revise-pick").inputValue()).length > 0, "直した版が選ばれた状態になる");
    const dice = await main.getByTestId("ai-revise-dice").innerText();
    check(Number(dice) > 0 && Number(dice) < 1, "窓に Dice が出る", dice);
    await shot(main, "9-dice");
    await main.getByTestId("ai-revise-record").click();
    await main.getByTestId("ai-revise-dialog").waitFor({ state: "detached", timeout: 30_000 });
    const all = await waitResults(2);
    const recorded = all.find((r) => r.seriesInstanceUid === first.seriesInstanceUid)!;
    const l = recorded.latest?.revision?.labels[0];
    check(!!l && l.beforeVoxels === saved!.afterVoxels && l.addedVoxels === 0 && l.removedVoxels > 0
      && l.afterVoxels === l.beforeVoxels - l.removedVoxels && Math.abs(l.dice! - (2 * l.afterVoxels) / (l.beforeVoxels + l.afterVoxels)) < 1e-9,
      "台帳の修正量が、独立に分かる値と一致", l);
    check(!!l && Math.abs(edited - l.afterVoxels * VOXEL_ML) <= 0.06, "直した後の体積が、ビューアの表示と一致", [edited, l && l.afterVoxels * VOXEL_ML]);
    check((await fileOf(first)) === originalSha, "🔴 AI の結果の SEG は変わらない");
    const revisedSeg = all.find((r) => r.seriesInstanceUid !== first.seriesInstanceUid);
    check(!!revisedSeg && JSON.stringify(revisedSeg).includes("SEMIAUTOMATIC"), "直した版は SEMIAUTOMATIC", revisedSeg);

    await main.locator(`[data-testid="ai-review-row"][data-kind="SEG"][data-status="ACCEPTED_WITH_CHANGES"]`).click();
    await main.getByTestId("ai-review-history").click();
    await main.getByTestId("ai-history-row").first().waitFor();
    check(((await main.getByTestId("ai-history-revision").first().innerText()).includes("Dice")), "履歴に修正量");
    check((await main.getByTestId("ai-history-saved-revision").count()) === 1, "確定してから保存までの修正量も出る");
    await shot(main, "10-history");
    await main.getByTestId("ai-history-close").click();
    await main.getByTestId("ai-review-csv-copy").click();
    await main.waitForTimeout(800);
    const csv = await driver.app.evaluate(({ clipboard }) => clipboard.readText());
    check(csv.includes("Dice") && csv.includes("直して採用した版"), "CSV に修正量の列", csv.slice(0, 400));
    await main.getByTestId("ai-review-close").click();

    console.log("\n[6] 斜めの撮影");
    await main.bringToFront();
    await main.reload();
    await ready();
    await selectFirstStudy(main, createStepRecorder());
    mpr = await openMpr("oblique ct");
    if ((await mpr.getByTestId("ai-seg-panel").count()) === 0) await mpr.getByTestId("mpr-ai-seg").click();
    await connect(mpr);
    await mpr.getByTestId("ai-seg-oblique").waitFor({ timeout: 10_000 });
    check(await mpr.getByTestId("ai-seg-tool-box").isDisabled(), "斜めの断面では箱を使えない");
    n = 0;
    for (let pane = 0; pane < 3; pane++) {
      const h = await hover(mpr, pane, 20, -12);
      await mpr.mouse.click(h.at[0], h.at[1]);
      await settled(mpr, ++n);
      const got = points[points.length - 1];
      check(near(got, voxelOf(h.w, true)), `斜め: 面 ${pane + 1} の点が同じ画素`, { got, want: voxelOf(h.w, true), w: h.w });
      // 回転を無視した対応では合わない（この検査が向きを見分けられることの確認）
      check(!near(got, voxelOf(h.w, false), 2), `斜め: 面 ${pane + 1} は回転なしの式では合わない`, { got, wrong: voxelOf(h.w, false) });
    }
    await mpr.getByTestId("ai-seg-tool-scribble").click();
    const s0 = await hover(mpr, 1, -30, 16);
    await mpr.mouse.move(s0.at[0], s0.at[1]);
    await mpr.mouse.down();
    await mpr.mouse.move(s0.at[0] + 50, s0.at[1] - 20, { steps: 16 });
    await mpr.mouse.up();
    await settled(mpr, ++n);
    check((await mpr.getByTestId("ai-seg-error").count()) === 0 && !!lastScribble && lastScribble.box.every(([lo, hi], d) => lo >= 0 && hi <= shape[d]),
      "斜めの断面のなぞりも受け付ける", lastScribble);
    await shot(mpr, "11-oblique");
    await mpr.getByTestId("ai-seg-cancel").click();
    await mpr.getByTestId("ai-seg-discard").click().catch(() => undefined);

    check(errors.length === 0, "画面の例外が無い", errors);
  } finally {
    await driver.stop();
    server.closeAllConnections();
    server.close();
    if (registry) {
      if (backup !== null) fs.writeFileSync(registry, backup);
      else fs.rmSync(registry, { force: true });
    }
  }
  if (summary() > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
