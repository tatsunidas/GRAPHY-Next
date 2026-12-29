/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/*
 * 2D ビューアの対話型 AI 分割と、AI が生成した画像の表示の実アプリ検査。
 *
 * 実行: cd automator && npx tsx src/spike/aiSegCheck.ts
 *
 * 本物の Electron ＋ 本物の backend。推論サーバーは、この検査の中で立てる<b>偽物</b>
 * （公式の口の形を真似る。実物のサーバーへの接続は確かめない）。画像はこの検査の中で作る合成 CT。
 *
 * 前提: backend jar（`cd backend && mvn -q -Dfrontend.skip=true -DskipTests package`）。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { selectFirstStudy } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { addTile, openViewerWith } from "./crossPointHelpers.js";
import { writeSyntheticCt } from "./syntheticCt.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "ai-seg-check");
const { check, summary } = createChecker();

// ── 偽の推論サーバー ──────────────────────────────────────

const calls: string[] = [];
let disconnect = false;
let shape = [0, 0, 0]; // z, y, x
let mask: Uint8Array = new Uint8Array(0);
const history: Uint8Array[] = [];
const points: number[][] = [];
let lastBox: number[][] = [];
let lastScribble: { box: number[][]; count: number } | null = null;

function nnia(dtype: string, dims: number[], data: Buffer): Buffer {
  const head = Buffer.alloc(8 + dtype.length + dims.length * 8 + 4);
  head.write("NNIA", 0);
  head[4] = 1;
  head[5] = 1;
  head[6] = dims.length;
  head[7] = dtype.length;
  head.write(dtype, 8);
  dims.forEach((s, i) => head.writeBigInt64LE(BigInt(s), 8 + dtype.length + i * 8));
  head.writeInt32LE(1, head.length - 4);
  const chunk = Buffer.alloc(16 + 32);
  chunk.writeBigInt64LE(BigInt(data.length), 0);
  chunk.writeBigInt64LE(BigInt(data.length + 32), 8);
  chunk.set([5, 1, 0x17, 1], 16);
  chunk.writeInt32LE(data.length, 20);
  chunk.writeInt32LE(data.length, 24);
  chunk.writeInt32LE(data.length + 32, 28);
  return Buffer.concat([head, chunk, data]);
}

const at = (z: number, y: number, x: number) => (z * shape[1] + y) * shape[2] + x;

/** 前の状態との差がある範囲を、今の値で返す。 */
function reply(res: http.ServerResponse, before: Uint8Array): void {
  const lo = [...shape];
  const hi = [0, 0, 0];
  for (let z = 0; z < shape[0]; z++) {
    for (let y = 0; y < shape[1]; y++) {
      for (let x = 0; x < shape[2]; x++) {
        if (before[at(z, y, x)] === mask[at(z, y, x)]) continue;
        [z, y, x].forEach((v, i) => {
          lo[i] = Math.min(lo[i], v);
          hi[i] = Math.max(hi[i], v + 1);
        });
      }
    }
  }
  if (!hi[0]) {
    res.setHeader("X-Meta", JSON.stringify({ ran_prediction: false, bbox: null }));
    res.end();
    return;
  }
  const dims = hi.map((h, i) => h - lo[i]);
  const data = Buffer.alloc(dims[0] * dims[1] * dims[2]);
  let n = 0;
  for (let z = lo[0]; z < hi[0]; z++) {
    for (let y = lo[1]; y < hi[1]; y++) for (let x = lo[2]; x < hi[2]; x++) data[n++] = mask[at(z, y, x)];
  }
  res.setHeader("X-Meta", JSON.stringify({ ran_prediction: true, bbox: lo.map((l, i) => [l, hi[i]]) }));
  res.end(nnia("uint8", dims, data));
}

function prompt(res: http.ServerResponse, paint: () => void): void {
  const before = mask.slice();
  history.push(before);
  paint();
  reply(res, before);
}

function fakeServer(): http.Server {
  return http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d as Buffer));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const route = (req.url ?? "").replace(/^\//, "").split("?")[0];
      calls.push(route);
      const json = (o: unknown) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(o));
      };
      if (disconnect) return void req.socket.destroy();
      if (route === "capabilities") {
        return json({
          supported_interactions: { points: true, bbox2d: true, scribble: true }, supports_undo: true, undo_levels: 10,
          preferred_scribble_thickness: [1, 1, 1], license: "CC BY-NC-SA 4.0", inference_session_version: "fake-1",
        });
      }
      if (route === "healthz") return json({ ok: true });
      if (route === "claim") return json({ lease_token: "abc123", liveness_timeout_seconds: 600 });
      if (route === "set_image") {
        const nd = body[6];
        const nameLen = body[7];
        const dims = Array.from({ length: nd }, (_, i) => Number(body.readBigInt64LE(8 + nameLen + i * 8)));
        shape = dims.slice(1);
        mask = new Uint8Array(shape[0] * shape[1] * shape[2]);
        history.length = 0;
        return json({ original_image_shape: dims });
      }
      if (route === "set_target_buffer" || route === "release" || route === "heartbeat") return json({});
      if (route === "reset_interactions") {
        mask.fill(0);
        history.length = 0;
        return json({});
      }
      if (route === "add_point_interaction") {
        const [z, y, x] = (JSON.parse(body.toString()) as { coordinates: number[] }).coordinates;
        points.push([z, y, x]);
        return prompt(res, () => {
          for (let j = 0; j < shape[1]; j++) {
            for (let i = 0; i < shape[2]; i++) if (Math.hypot(i - x, j - y) <= 5) mask[at(z, j, i)] = 1;
          }
        });
      }
      if (route === "add_bbox_interaction") {
        lastBox = (JSON.parse(body.toString()) as { bbox_coords: number[][] }).bbox_coords;
        const [[z0, z1], [y0, y1], [x0, x1]] = lastBox;
        return prompt(res, () => {
          for (let z = z0; z < z1; z++) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[at(z, y, x)] = 1;
        });
      }
      if (route === "add_scribble_interaction") {
        const meta = JSON.parse(String(req.headers["x-meta"])) as { interaction_bbox: number[][] };
        const [[z0, z1], [y0, y1], [x0, x1]] = meta.interaction_bbox;
        const data = body.subarray(body.length - (z1 - z0) * (y1 - y0) * (x1 - x0));
        lastScribble = { box: meta.interaction_bbox, count: data.reduce((a, b) => a + b, 0) };
        return prompt(res, () => {
          let n = 0;
          for (let z = z0; z < z1; z++) {
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[n++]) mask[at(z, y, x)] = 1;
          }
        });
      }
      if (route === "undo") {
        const before = mask.slice();
        mask = history.pop() ?? mask;
        return reply(res, before);
      }
      res.statusCode = 404;
      res.end();
    });
  });
}

// ── 偽の MONAI Label サーバー（確率を返す） ─────────────────

/** 合成 CT と同じ格子の NIfTI（float32・sform は RAS）。確率は画像の中央から離れるほど下がる。 */
const PROB = (() => {
  const [nx, ny, nz] = [64, 48, 8];
  const data = new Float32Array(nx * ny * nz);
  for (let i = 0; i < data.length; i++) {
    const [x, y] = [i % nx, Math.floor(i / nx) % ny];
    data[i] = Math.max(0, 1 - (Math.hypot(x - 32, y - 24) * 0.8) / 16);
  }
  return { dims: [nx, ny, nz], data };
})();

function nifti(): Buffer {
  const h = Buffer.alloc(352);
  h.writeInt32LE(348, 0);
  [3, ...PROB.dims, 1, 1, 1, 1].forEach((v, i) => h.writeInt16LE(v, 40 + i * 2));
  h.writeInt16LE(16, 70);
  h.writeInt16LE(32, 72);
  [1, 0.8, 0.8, 2.5].forEach((v, i) => h.writeFloatLE(v, 76 + i * 4));
  h.writeFloatLE(352, 108);
  h.writeFloatLE(1, 112);
  h.writeInt16LE(1, 254);
  [-0.8, 0, 0, 25.6, 0, -0.8, 0, 19.2, 0, 0, 2.5, 0].forEach((v, i) => h.writeFloatLE(v, 280 + i * 4));
  h.write("n+1", 344);
  return Buffer.concat([h, Buffer.from(PROB.data.buffer)]);
}

const atLeast = (t: number) => PROB.data.reduce((n, p) => n + (p >= t ? 1 : 0), 0);

function fakeMonai(): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const route = (req.url ?? "").replace(/^\//, "").split("?")[0];
      const json = (o: unknown) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(o));
      };
      if (route === "info/") return json({ name: "fake", version: "1", models: { prob: { type: "segmentation", labels: { x: 1 }, dimension: 3 } } });
      if (route === "session/") return json({ session_id: "s1" });
      if (route.startsWith("session/")) return json({});
      if (route === "infer/prob") {
        res.setHeader("Content-Type", "multipart/form-data; boundary=BB");
        return res.end(Buffer.concat([
          Buffer.from('--BB\r\nContent-Disposition: form-data; name="image"; filename="r.nii"\r\n\r\n'),
          nifti(),
          Buffer.from("\r\n--BB--\r\n"),
        ]));
      }
      res.statusCode = 404;
      res.end();
    });
  });
}

const PROB_PLUGIN = "ai-prob-check";

function writeProbPlugin(): string {
  const dir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PROB_PLUGIN);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id: PROB_PLUGIN, name: "AI Probability Check", version: "0.1.0", engines: { graphy: ">=0.3.5" },
    contributes: ["viewer2d.menu"], ui: "ui.js", permissions: ["remote-compute"],
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, "ui.js"), "export function activate(host) { window.__inferenceHost = host; }\n");
  return dir;
}

// ── 画面の操作 ───────────────────────────────────────────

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

async function register(page: Page, url: string, id = "gpu", label = "院内 GPU 機", kind = "nninteractive"): Promise<void> {
  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("settings-cat-compute").click();
  await page.getByTestId("inference-add").click();
  await page.getByTestId("inference-field-id").fill(id);
  await page.getByTestId("inference-field-label").fill(label);
  await page.getByTestId("inference-field-url").fill(url);
  await page.getByTestId("inference-field-kind").selectOption(kind);
  await page.getByTestId("inference-form-save").click();
  await page.getByTestId(`inference-server-${id}`).waitFor({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  if (await page.getByTestId("settings-dialog").isVisible()) await page.getByTestId("settings-close").click();
}

const aiMenu = async (v: Page) => {
  await v.getByTestId("viewer2d-menu-roiTools").click();
  const item = v.getByTestId("menu-ai-seg");
  await item.waitFor();
  await v.waitForTimeout(500); // サーバーの一覧の取得を待つ
  return item;
};

const voxels = async (v: Page) => Number(await v.getByTestId("ai-seg-draft").getAttribute("data-voxels"));
const total = async (v: Page) => Number(await v.getByTestId("ai-seg-count").getAttribute("data-total"));
const settled = async (v: Page, n: number) => {
  await v.waitForFunction((k) => document.querySelector('[data-testid="ai-seg-count"]')?.getAttribute("data-total") === String(k), n, { timeout: 30_000 });
  await v.getByTestId("ai-seg-busy").waitFor({ state: "detached" });
  await v.waitForTimeout(500);
};

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const server = fakeServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  const monai = fakeMonai();
  await new Promise<void>((r) => monai.listen(0, "127.0.0.1", r));
  const monaiUrl = `http://127.0.0.1:${(monai.address() as AddressInfo).port}/`;
  const pluginDir = writeProbPlugin();

  const driver = new DesktopDriver();
  let registry: string | null = null;
  let backup: string | null = null;
  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const plain = path.join(OUT_DIR, "plain");
    const derived = path.join(OUT_DIR, "derived");
    const root = writeSyntheticCt(plain, { description: "plain ct" });
    writeSyntheticCt(derived, { root, description: "derived ai", ai: { name: "fake-denoise", version: "2.1" } });
    await importPaths(driver.ports.http, [plain, derived]);
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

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
    await selectFirstStudy(main, createStepRecorder());
    const v = await openViewerWith(driver, "plain ct");
    const errors: string[] = [];
    v.on("pageerror", (e) => errors.push(String(e)));

    console.log("\n[1] サーバーが無いとき");
    let item = await aiMenu(v);
    check(await item.isDisabled(), "登録が無いとメニューは押せない");
    await shot(v, "1-menu-disabled");
    await v.keyboard.press("Escape");
    await v.mouse.click(5, 300);

    await register(main, url);
    await v.bringToFront();

    console.log("\n[2] 同意");
    item = await aiMenu(v);
    check(!(await item.isDisabled()), "登録するとメニューを押せる");
    await item.click();
    await v.getByTestId("ai-seg-connect").waitFor();
    check(((await v.getByTestId("ai-seg-license").textContent()) ?? "").match(/非商用|non-commercial/i) !== null, "接続の前から利用条件が出る");
    await shot(v, "2-panel-setup");
    await v.getByTestId("ai-seg-connect").click();
    let win = await consent(driver);
    check(!calls.includes("set_image"), "同意の前は画像を送らない");
    await shot(win, "3-consent");
    await win.getByTestId("consent-cancel").click();
    await v.getByTestId("ai-seg-notice").waitFor();
    check(!calls.includes("claim") && !calls.includes("set_image"), "🔴 同意なしでは何も送らない", calls);

    const connect = async () => {
      await v.getByTestId("ai-seg-connect").click();
      win = await consent(driver);
      await win.getByTestId("consent-ack").check();
      await win.getByTestId("consent-send").click();
      await v.getByTestId("ai-seg-tool-point").waitFor({ timeout: 60_000 });
      await v.waitForTimeout(800);
    };
    await connect();
    check(calls.filter((c) => c === "set_image").length === 1, "同意すると画像を 1 回送る", calls);
    await shot(v, "4-ready");

    console.log("\n[3] 点・箱・なぞり");
    const overlay = v.getByTestId("ai-overlay").first();
    const box = (await overlay.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    /** 画像の外の背景ではなく、指定から離れた画像の場所（W/L が変わると値が変わる）。 */
    const probe = () => v.screenshot({ clip: { x: cx - 20, y: cy + Math.min(box.width * 0.3, box.height * 0.45), width: 40, height: 8 } });
    const before = await probe();

    // 「点」は接続した直後の既定（そのまま置く）
    await v.mouse.click(cx, cy);
    await settled(v, 1);
    await v.mouse.click(cx + box.width * 0.2, cy);
    await settled(v, 2);
    const [p0, p1] = points;
    check(!!p0 && Math.abs(p0[2] - 32) <= 1 && Math.abs(p0[1] - 24) <= 1, "画面の中央の点は、画像の中央 [z,y,x]", p0);
    check(!!p1 && p1[2] > p0[2] + 5 && p1[1] === p0[1] && p1[0] === p0[0], "右へ置いた点は x だけが増える（行と列）", points);
    check((await voxels(v)) > 100, "仮のマスクが出る", await voxels(v));
    await shot(v, "5-points");

    await v.getByTestId("ai-seg-tool-box").click();
    await v.mouse.move(cx - 90, cy - 90);
    await v.mouse.down();
    await v.mouse.move(cx + 30, cy - 50, { steps: 8 });
    await v.mouse.up();
    await settled(v, 3);
    check(lastBox.length === 3 && lastBox[0][1] - lastBox[0][0] === 1 && lastBox[2][1] - lastBox[2][0] > lastBox[1][1] - lastBox[1][0],
      "箱は 1 枚の面内で、横長は x が広い", lastBox);
    await shot(v, "6-box");

    await v.getByTestId("ai-seg-tool-scribble").click();
    const beforeStroke = await voxels(v);
    await v.mouse.move(cx - 80, cy + 60);
    await v.mouse.down();
    await v.mouse.move(cx + 80, cy + 60, { steps: 20 });
    await v.mouse.up();
    await settled(v, 4);
    const s = lastScribble as { box: number[][]; count: number } | null;
    check(!!s && s.box[0][1] - s.box[0][0] === 1 && s.box[1][1] - s.box[1][0] <= 2 && s.box[2][1] - s.box[2][0] > 10,
      "横になぞった線は、y が 1〜2 画素・x が長い", s);
    check((await voxels(v)) > beforeStroke, "なぞりがマスクに足される");
    check(Buffer.compare(before, await probe()) === 0, "🔴 左ドラッグで W/L などの道具が動かない");
    await shot(v, "7-scribble");

    console.log("\n[4] 取り消しと確定");
    const withStroke = await voxels(v);
    await v.getByTestId("ai-seg-undo").click();
    await settled(v, 3);
    check((await voxels(v)) === beforeStroke && withStroke > beforeStroke, "取り消すと 1 つ前に戻る", [beforeStroke, withStroke]);
    check(calls.filter((c) => c === "set_image").length === 1, "🔴 画像の送信は 1 回だけ");

    // 下書きがあるときに閉じると確認する
    await v.getByTestId("ai-seg-cancel").click();
    await v.getByTestId("ai-seg-close-confirm").waitFor();
    await shot(v, "8-close-confirm");
    await v.getByTestId("ai-seg-back").click();
    check((await voxels(v)) === beforeStroke, "「戻る」で下書きが残る");

    await v.getByTestId("ai-seg-name").fill("球");
    await v.getByTestId("ai-seg-confirm").click();
    await v.getByTestId("ai-seg-panel").waitFor({ state: "detached", timeout: 30_000 });
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByText(/^(ROI マネージャ|ROI manager)$/i).first().click();
    const note = v.getByTestId("roi-row-note");
    await note.first().waitFor({ timeout: 15_000 });
    check((await note.first().textContent())!.includes("院内 GPU 機"), "塗り ROI に由来の注記が付く");
    await v.waitForTimeout(1000);
    await shot(v, "9-roi");
    await v.keyboard.press("Control+z");
    await v.waitForTimeout(1500);
    check((await note.count()) === 0, "取り消し（Ctrl+Z）で ROI が消える");
    await v.keyboard.press("Control+Shift+Z");
    await v.waitForTimeout(1500);
    check((await note.count()) === 1, "やり直しで戻る");
    await v.keyboard.press("Control+z");
    await v.waitForTimeout(1000);

    console.log("\n[5] 切断");
    item = await aiMenu(v);
    await item.click();
    await connect();
    // 「点」は接続した直後の既定（そのまま置く）
    await v.mouse.click(cx, cy);
    await settled(v, 1);
    disconnect = true;
    await v.getByTestId("ai-seg-error").waitFor({ timeout: 30_000 });
    check((await v.getByTestId("ai-seg-draft").count()) === 0 && (await v.getByTestId("ai-seg-confirm").count()) === 0,
      "🔴 切断すると途中のマスクを残さない");
    await v.waitForTimeout(500);
    await shot(v, "10-disconnected");
    disconnect = false;
    await v.getByTestId("ai-seg-cancel").click();
    await v.getByTestId("ai-seg-panel").waitFor({ state: "detached" });

    console.log("\n[6] AI が生成した画像の表示");
    check((await v.getByTestId("ai-generated-badge").count()) === 0, "ふつうの画像には札が出ない");
    await addTile(v, "derived ai");
    await v.getByTestId("ai-generated-badge").waitFor({ timeout: 20_000 });
    check((await v.getByTestId("ai-generated-badge").count()) === 1, "AI の来歴があるタイルにだけ札が出る");
    check(((await v.getByTestId("ai-generated-model").textContent()) ?? "").includes("fake-denoise 2.1"), "モデル名と版が出る");
    check((await v.getByTestId("ai-generated-thumb").count()) === 1, "一覧の縮小画像にも印が出る");
    await shot(v, "11-badge");
    await v.getByTestId("tile-capture-download").nth(1).click();
    await v.waitForTimeout(2500);
    await shot(v, "12-export-screen");

    const onImage = await v.evaluate(() => Array.from(document.querySelectorAll('[data-testid="ai-generated-badge"]'))
      .every((e) => e.parentElement?.classList.contains("viewport-element")));
    check(onImage, "札は画像の表示域の中にある");
    await v.getByTestId("image-export-cancel").click();

    console.log("\n[7] 確率のしきい値（プラグインの推論の結果）");
    await register(main, monaiUrl, "monai", "院内 MONAI", "monailabel");
    await v.bringToFront();
    await v.getByTestId("viewer2d-menu-plugins").click();
    await v.getByTestId(`plugin-item-${PROB_PLUGIN}`).click();
    await v.waitForFunction(() => !!(window as unknown as { __inferenceHost?: unknown }).__inferenceHost);
    const base = `http://localhost:${driver.ports.http}`;
    const study = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0].studyInstanceUid;
    const series = ((await (await fetch(`${base}/api/studies/${study}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string }[])
      .find((s) => s.seriesDescription === "plain ct")!.seriesInstanceUid;
    await v.evaluate(([studyUid, seriesUid]) => {
      const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      w.__run = async (threshold?: number) => {
        w.__session ??= await w.__inferenceHost.inference.open({ serverId: "monai", series: { studyUid, seriesUid } });
        const r = await w.__inferenceHost.inference.infer(w.__session.sessionId, { model: "prob", output: "probability", threshold, resultName: "確率" });
        return r.ok ? "ok" : String(r.error);
      };
    }, [study, series]);
    const infer = (t?: number) => v.evaluate((x) => (window as unknown as { __run(t?: number): Promise<string> }).__run(x ?? undefined), t ?? null);
    const first = infer(0.7);
    win = await consent(driver);
    await win.getByTestId("consent-ack").check();
    await win.getByTestId("consent-send").click();
    const done = await first;
    check(done === "ok", "推論が通る", done);
    const value = () => v.getByTestId("ai-prob-value").inputValue();
    const count = async () => Number(await v.getByTestId("ai-prob-volume").getAttribute("data-voxels"));
    await v.getByTestId("ai-prob-panel").waitFor();
    check((await value()) === "0.7" && (await count()) === atLeast(0.7), "初期値はプラグインの指定 0.70。塗る数が一致する", [await value(), await count(), atLeast(0.7)]);
    await v.waitForTimeout(800);
    await shot(v, "13-prob-given");
    await v.getByTestId("ai-prob-close").click();
    check((await infer()) === "ok", "もう一度推論できる");
    await v.getByTestId("ai-prob-panel").waitFor();
    check((await value()) === "0.5" && (await count()) === atLeast(0.5), "指定が無ければ 0.50", [await value(), await count(), atLeast(0.5)]);
    await v.getByTestId("ai-prob-mode-heat").click();
    await v.waitForTimeout(800);
    await shot(v, "14-prob-heat");
    await v.getByTestId("ai-prob-mode-fill").click();
    await v.getByTestId("ai-prob-slider").focus();
    await v.keyboard.press("ArrowLeft");
    const lowered = await count();
    check(lowered > atLeast(0.5), "しきい値を下げると塗る数が増える", [lowered, await value()]);
    await v.getByTestId("ai-prob-make").click();
    await v.waitForTimeout(2000);
    await v.getByTestId("viewer2d-menu-roiTools").click();
    await v.getByText(/^(ROI マネージャ|ROI manager)$/i).first().click();
    if ((await note.count()) === 0) {
      // 開いていたマネージャを閉じた場合は開き直す
      await v.getByTestId("viewer2d-menu-roiTools").click();
      await v.getByText(/^(ROI マネージャ|ROI manager)$/i).first().click();
    }
    await note.first().waitFor({ timeout: 15_000 });
    check((await note.count()) === 1, "しきい値の結果が塗り ROI になる");
    await v.waitForTimeout(1000);
    await shot(v, "15-prob-roi");

    check(errors.length === 0, "画面の例外が無い", errors);
  } finally {
    await driver.stop();
    server.closeAllConnections();
    if (server.listening) server.close();
    monai.closeAllConnections();
    monai.close();
    fs.rmSync(pluginDir, { recursive: true, force: true });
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
