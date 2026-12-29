/*
 * 院内の推論サーバー（fw/inference-server-design.md）の実アプリ検査。
 *
 * 実行: cd automator && npx tsx src/spike/inferenceServerCheck.ts
 *
 * 本物の Electron ＋ 本物の backend ＋ 本物の匿名化。推論サーバーは、この検査の中で立てる<b>偽物</b>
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
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "inference-server-check");
const AUDIT = path.join(DESKTOP_RUN_DATA_DIR, "compute-audit.jsonl");
const PLUGIN_ID = "inference-check";
const TOKEN = "automator-inference-token";
const { check, summary } = createChecker();

// ── 合成 CT（64×48・8 枚・2.5 mm 間隔・球 1 つ）────────────────

function writeSyntheticCt(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const root = `1.2.826.0.1.3680043.8.498.78.${Date.now()}`; // UID は実行ごとに変える
  const el = (g: number, e: number, vr: string, v: Buffer) => {
    if (v.length % 2) v = Buffer.concat([v, Buffer.from([vr === "UI" ? 0 : 0x20])]);
    const long = vr === "OW" || vr === "OB";
    const h = Buffer.alloc(long ? 12 : 8);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4);
    if (long) h.writeUInt32LE(v.length, 8);
    else h.writeUInt16LE(v.length, 6);
    return Buffer.concat([h, v]);
  };
  const str = (g: number, e: number, vr: string, v: string) => el(g, e, vr, Buffer.from(v, "ascii"));
  const us = (g: number, e: number, v: number) => el(g, e, "US", Buffer.from([v & 0xff, v >> 8]));
  const CT = "1.2.840.10008.5.1.4.1.1.2";
  const [cols, rows] = [64, 48];
  for (let k = 0; k < 8; k++) {
    const sop = `${root}.3.${k + 1}`;
    const px = Buffer.alloc(cols * rows * 2);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const inside = Math.hypot((x - 32) * 0.8, (y - 24) * 0.8, (k - 4) * 2.5) < 10;
        px.writeInt16LE(inside ? 1064 : 24 + x, (y * cols + x) * 2);
      }
    }
    const meta = Buffer.concat([str(2, 2, "UI", CT), str(2, 3, "UI", sop), str(2, 0x10, "UI", "1.2.840.10008.1.2.1")]);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(meta.length);
    const body = Buffer.concat([
      str(8, 0x16, "UI", CT), str(8, 0x18, "UI", sop), str(8, 0x20, "DA", "20260101"), str(8, 0x60, "CS", "CT"),
      str(0x10, 0x10, "PN", "SYNTH^INFERENCE"), str(0x10, 0x20, "LO", "SYNTH-INF-01"),
      str(0x20, 0x0d, "UI", `${root}.1`), str(0x20, 0x0e, "UI", `${root}.2`), str(0x20, 0x13, "IS", String(k + 1)),
      str(0x20, 0x32, "DS", `-25.6\\-19.2\\${k * 2.5}`), str(0x20, 0x37, "DS", "1\\0\\0\\0\\1\\0"),
      str(0x20, 0x52, "UI", `${root}.4`),
      us(0x28, 2, 1), str(0x28, 4, "CS", "MONOCHROME2"), us(0x28, 0x10, rows), us(0x28, 0x11, cols),
      str(0x28, 0x30, "DS", "0.8\\0.8"), us(0x28, 0x100, 16), us(0x28, 0x101, 16), us(0x28, 0x102, 15), us(0x28, 0x103, 1),
      str(0x28, 0x1052, "DS", "-1024"), str(0x28, 0x1053, "DS", "1"),
      el(0x7fe0, 0x10, "OW", px),
    ]);
    fs.writeFileSync(path.join(dir, `ct${k}.dcm`),
      Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), el(2, 0, "UL", len), meta, body]));
  }
}

// ── 偽の推論サーバー ──────────────────────────────────────

const calls: string[] = [];
let mode: "ok" | "label" | "disconnect" = "ok";
let imageShape: number[] = [];
let imageHasPhi: (body: Buffer) => boolean = () => false;
let phiSeen = false;

/** 公式の配列形式（NNIA ＋ 圧縮しない blosc2 のチャンク 1 個）。 */
function nnia(dtype: string, shape: number[], data: Buffer): Buffer {
  const head = Buffer.alloc(8 + dtype.length + shape.length * 8 + 4);
  head.write("NNIA", 0);
  head[4] = 1;
  head[5] = 1;
  head[6] = shape.length;
  head[7] = dtype.length;
  head.write(dtype, 8);
  shape.forEach((s, i) => head.writeBigInt64LE(BigInt(s), 8 + dtype.length + i * 8));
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

const SMI = [
  "|-----------------------------------------+------------------------+----------------------+",
  "|   0  NVIDIA RTX A4000               Off |   00000000:01:00.0 Off |                  Off |",
  "| 41%   36C    P8             13W /  140W |    3174MiB /  16376MiB |      2%      Default |",
  "|-----------------------------------------+------------------------+----------------------+",
].join("\n");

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
      if (route === "capabilities") return json({ supported_interactions: { points: true, bbox2d: true }, license: "CC BY-NC-SA 4.0" });
      if (route === "healthz") return json({ ok: true });
      if (route === "claim") return json({ lease_token: "abc123", liveness_timeout_seconds: 600 });
      if (route === "info/") return json({ name: "fake", version: "0", models: { seg: { type: "segmentation", labels: { liver: 1 } } } });
      if (route === "logs/gpu") return res.end(SMI);
      if (route === "set_image") {
        phiSeen = imageHasPhi(body);
        const nd = body[6];
        const nameLen = body[7];
        imageShape = Array.from({ length: nd }, (_, i) => Number(body.readBigInt64LE(8 + nameLen + i * 8)));
        return json({ original_image_shape: imageShape });
      }
      if (route === "set_target_buffer" || route === "release" || route === "heartbeat") return json({});
      if (route === "add_point_interaction") {
        if (mode === "disconnect") return void req.socket.destroy();
        const [z, y, x] = (JSON.parse(body.toString()) as { coordinates: number[] }).coordinates;
        const box = [[z, z + 1], [Math.max(0, y - 6), Math.min(imageShape[2], y + 7)], [Math.max(0, x - 6), Math.min(imageShape[3], x + 7)]];
        const shape = box.map(([a, b]) => b - a);
        res.setHeader("X-Meta", JSON.stringify({ ran_prediction: true, bbox: box }));
        return res.end(nnia("uint8", shape, Buffer.alloc(shape[0] * shape[1] * shape[2], mode === "label" ? 7 : 1)));
      }
      res.statusCode = 404;
      res.end();
    });
  });
}

// ── 画面の操作 ───────────────────────────────────────────

async function openSettings(page: Page): Promise<void> {
  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("settings-cat-compute").click();
  await page.getByTestId("inference-section").scrollIntoViewIfNeeded();
}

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

/** host の呼び出しを始め、結果は後で受け取る（同意や確認の窓を挟むため）。 */
async function start(page: Page, script: string, arg: unknown): Promise<void> {
  await page.evaluate(
    ({ script, arg }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__pending = undefined;
      const f = new Function("host", "arg", `return (async () => { ${script} })()`) as (h: unknown, a: unknown) => Promise<unknown>;
      void f(w.__inferenceHost, arg).then((r) => (w.__pending = { r }));
    },
    { script, arg },
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function result(page: Page): Promise<any> {
  await page.waitForFunction(() => (window as unknown as { __pending?: unknown }).__pending !== undefined, null, { timeout: 60_000 });
  return page.evaluate(() => (window as unknown as { __pending: { r: unknown } }).__pending.r);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(page: Page, script: string, arg: unknown = null): Promise<any> {
  await start(page, script, arg);
  return result(page);
}

const OPEN = "return host.inference.open(arg)";
const POINT = `const r = await host.inference.addPoint(arg.sessionId, { lps: arg.lps });
  if (!r.ok) return r;
  const d = r.results[0].data;
  const on = []; for (let i = 0; i < d.length; i++) if (d[i]) on.push(i);
  return { ok: true, foreground: r.foreground, length: d.length, on };`;

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pluginDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID, n), path.join(pluginDir, n));
  fs.rmSync(AUDIT, { force: true });

  const server = fakeServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  const driver = new DesktopDriver();
  let registry: string | null = null;
  let backup: string | null = null;
  try {
    await driver.start();
    const base = `http://localhost:${driver.ports.http}`;
    const page = driver.page;
    await resetDb(driver.ports.http);
    const phantom = path.join(OUT_DIR, "phantom");
    writeSyntheticCt(phantom);
    await importPaths(driver.ports.http, [phantom]);
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });

    const cwd = await driver.app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __asked: string[]; __answer: number };
      g.__asked = [];
      g.__answer = 1;
      dialog.showMessageBoxSync = ((_w: unknown, o: { detail?: string }) => {
        g.__asked.push(String(o?.detail ?? ""));
        return g.__answer;
      }) as typeof dialog.showMessageBoxSync;
      return process.cwd();
    });
    registry = path.join(cwd, "inference-servers.json");
    backup = fs.existsSync(registry) ? fs.readFileSync(registry, "utf8") : null;
    fs.rmSync(registry, { force: true });
    const answer = (n: number) =>
      driver.app.evaluate((_e, v) => void ((globalThis as unknown as { __answer: number }).__answer = v), n);

    console.log("\n[1] 登録（設定の画面）");
    check((await page.locator('[data-testid^="statusbar-inference-"]').count()) === 0, "登録が無いと状態バーに札は出ない");
    await openSettings(page);
    await page.getByText("推論サーバーは登録されていません。").or(page.getByText("No inference server is registered.")).waitFor();
    await shot(page, "1-settings-empty");
    const fill = async (id: string, label: string, u: string, kind: string) => {
      await page.getByTestId("inference-add").click();
      await page.getByTestId("inference-field-id").fill(id);
      await page.getByTestId("inference-field-label").fill(label);
      await page.getByTestId("inference-field-url").fill(u);
      await page.getByTestId("inference-field-kind").selectOption(kind);
      await page.getByTestId("inference-form-save").click();
    };
    await fill("out", "公開の宛先", "http://gpu.example.org:8000/", "nninteractive");
    await page.getByTestId("inference-form").locator("li").first().waitFor();
    check(!fs.existsSync(registry), "🔴 公開アドレスの平文 http は登録しない");
    await shot(page, "2-settings-error");
    await page.getByTestId("inference-form").getByRole("button", { name: /取り消す|キャンセル|Cancel/ }).click();

    await fill("gpu", "院内 GPU 機", url, "nninteractive");
    await page.waitForTimeout(800);
    check(!fs.existsSync(registry), "🔴 main の確認で取り消すと登録しない");
    await answer(0);
    await page.getByTestId("inference-form-save").click();
    await page.getByTestId("inference-server-gpu").waitFor({ timeout: 10_000 });
    await fill("monai", "院内 MONAI", url, "monailabel");
    await page.getByTestId("inference-server-monai").waitFor({ timeout: 10_000 });
    await page.getByTestId("inference-token-gpu").fill(TOKEN);
    await page.getByTestId("inference-server-gpu").getByRole("button", { name: /^(保存|Save)$/ }).click();
    await page.waitForTimeout(800);
    check(!fs.readFileSync(registry, "utf8").includes(TOKEN), "🔴 トークンは登録ファイルに書かない");
    for (const id of ["gpu", "monai"]) {
      await page.getByTestId(`inference-test-${id}`).click();
      await page.getByTestId(`inference-server-${id}`).getByTestId("inference-test-result").waitFor({ timeout: 20_000 });
    }
    const tested = (await page.getByTestId("inference-server-monai").textContent()) ?? "";
    check(tested.includes("RTX A4000") && tested.includes("seg"), "接続の確認に GPU とモデルが出る", tested);
    check(!calls.includes("set_image"), "接続の確認では画像を送らない");
    await page.getByTestId("inference-section").scrollIntoViewIfNeeded();
    await shot(page, "3-settings-registered");
    await page.keyboard.press("Escape");
    if (await page.getByTestId("settings-dialog").isVisible()) await page.getByTestId("settings-close").click();

    console.log("\n[2] 同意して画像を 1 回送り、点ごとに差分を受け取る");
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await page.waitForFunction(() => !!(window as unknown as { __inferenceHost?: unknown }).__inferenceHost);
    const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientName: string; patientId: string }[];
    const study = studies[0];
    const list = (await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; modality: string }[];
    const ct = list.find((s) => s.modality === "CT") ?? list[0];
    const series = { studyUid: study.studyInstanceUid, seriesUid: ct.seriesInstanceUid };
    imageHasPhi = (b) => [study.patientId, study.studyInstanceUid].some((s) => !!s && b.includes(s));
    const req = { serverId: "gpu", series };

    await start(page, OPEN, req);
    let win = await consent(driver);
    check(calls.filter((c) => c === "set_image").length === 0, "同意の前は画像を送らない");
    check((await win.getByTestId("consent-url").textContent()) === url, "宛先の URL が出る");
    check(await win.locator("#code").isHidden(), "コードの欄は出ない");
    check(await win.getByTestId("consent-send").isDisabled(), "確認のチェックまで送れない");
    await shot(win, "4-consent");
    await win.getByTestId("consent-cancel").click();
    const denied = await result(page);
    check(denied.ok === false && denied.cancelled === true, "取り消すと開かない", denied);
    check(!calls.includes("claim") && !calls.includes("set_image"), "🔴 同意なしでは何も送らない", calls);

    const openOk = async () => {
      await start(page, OPEN, req);
      win = await consent(driver);
      await win.getByTestId("consent-ack").check();
      await win.getByTestId("consent-send").click();
      return result(page);
    };
    calls.length = 0;
    const opened = await openOk();
    check(opened.ok === true, "同意すると開く", opened);
    check(!phiSeen, "送った画像に患者 ID・検査 UID が無い");
    const g = opened.grid;
    const [nx, ny, nz] = g.dims as number[];
    check(imageShape.join() === [1, nz, ny, nx].join(), "送った配列は [1, z, y, x]", imageShape);
    const voxel = [Math.floor(nx / 2), Math.floor(ny / 2), Math.floor(nz / 2)];
    const lpsOf = (i: number, j: number, k: number) =>
      [0, 1, 2].map((q) => g.ipp[q] + g.iop[q] * g.spacing[0] * i + g.iop[3 + q] * g.spacing[1] * j + g.sliceStep[q] * k);
    for (const [n, di] of [[1, 0], [2, 20]]) {
      const r = await run(page, POINT, { sessionId: opened.sessionId, lps: lpsOf(voxel[0] + di, voxel[1], voxel[2]) });
      const at = voxel[2] * nx * ny + voxel[1] * nx + voxel[0] + di;
      check(r.ok && r.length === nx * ny * nz && r.on.includes(at), `点 ${n}: 指した画素が塗られる`, { ok: r.ok, error: r.error });
      check(r.ok && r.foreground === 169 * n, `点 ${n}: 差分が積み上がる`, r.foreground);
    }
    check(calls.filter((c) => c === "set_image").length === 1, "🔴 画像の送信は 1 回だけ", calls);

    console.log("\n[3] 状態バー");
    const pill = page.getByTestId("statusbar-inference-monai");
    await pill.waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => (document.querySelector('[data-testid="statusbar-inference-monai"]')?.textContent ?? "").includes("A4000"), null, { timeout: 25_000 });
    check(((await page.getByTestId("statusbar-inference-gpu").textContent()) ?? "").includes("GPU"), "取れないサーバーは GPU の情報なし");
    await pill.click();
    await page.getByTestId("statusbar-inference-detail").waitFor();
    await shot(page, "5-statusbar");
    await pill.click();

    console.log("\n[4] 数値・分類・文章の窓と、点・箱の保存");
    const report = await run(page, `return host.inference.showReport(arg)`, {
      title: "検査の結果",
      model: "fake 0",
      values: [{ name: "volume", value: 12.5, unit: "mL", min: 0, max: 5000 }],
      allowedClasses: ["normal"],
      classes: [{ name: "normal", probability: 0.9 }],
      texts: ["<img src=x onerror=alert(1)>\n=1+1"],
    });
    check(report.ok === true, "範囲内の数値は出る", report);
    await page.getByTestId("inference-report").waitFor();
    check((await page.locator('[data-testid="inference-report"] img').count()) === 0, "文章は HTML として解釈しない");
    await shot(page, "6-report");
    await page.keyboard.press("Escape");
    const bad = await run(page, `return host.inference.showReport(arg)`, { values: [{ name: "v", value: -1, unit: "mL", min: 0 }] });
    check(bad.ok === false && bad.error === "value-out-of-range", "範囲外の数値は出さない", bad);
    check((await page.getByTestId("inference-report").count()) === 0, "窓も開かない");

    await start(
      page,
      `const a = host.inference.toAnnotations(arg.sessionId, arg.shapes);
       if (!a.ok) return a;
       return host.saveAnnotationState({ reference: arg.series, items: a.items, seriesDescription: "inference check" });`,
      { sessionId: opened.sessionId, series, shapes: { points: [{ lps: lpsOf(...(voxel as [number, number, number])), label: "p" }] } },
    );
    await page.getByTestId("plugin-save-confirm").waitFor({ timeout: 20_000 }).catch(async (e) => {
      console.log("save dialog did not open:", JSON.stringify(await page.evaluate(() => (window as unknown as { __pending?: unknown }).__pending)));
      await shot(page, "x-debug");
      throw e;
    });
    await page.getByTestId("plugin-save-confirm-button").click();
    const saved = await result(page);
    check(saved.ok === true && !!saved.seriesInstanceUid, "点を GSPS として保存できる", saved);

    console.log("\n[5] 止める場合");
    for (const [m, error] of [["label", "label-out-of-range"], ["disconnect", "server-unreachable"]] as const) {
      mode = "ok";
      const s = m === "label" ? opened : await openOk();
      mode = m;
      const r = await run(page, POINT, { sessionId: s.sessionId, lps: lpsOf(voxel[0], voxel[1], voxel[2]) });
      check(r.ok === false && r.error === error, `${m}: ${error} で止める`, r);
      const after = await run(page, POINT, { sessionId: s.sessionId, lps: lpsOf(voxel[0], voxel[1], voxel[2]) });
      check(after.ok === false && after.error === "unknown-session", `${m}: 結果は残さない`, after);
    }

    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await page.waitForFunction(
      () => /接続できません|Cannot connect/.test(document.querySelector('[data-testid="statusbar-inference-monai"]')?.textContent ?? ""),
      null,
      { timeout: 30_000 },
    );
    check(true, "サーバーが止まると状態バーに出る");
    await shot(page, "7-statusbar-unreachable");

    const audit = fs.readFileSync(AUDIT, "utf8");
    check(["inference-approved", "inference-denied", "inference-sent"].every((e) => audit.includes(e)), "監査ログに残る");
    check(!audit.includes(TOKEN) && !audit.includes(study.patientId), "監査ログにトークン・患者 ID は無い");
  } finally {
    await driver.stop();
    if (server.listening) server.close();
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
