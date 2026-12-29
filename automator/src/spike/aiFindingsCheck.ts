/*
 * 所見の記録（host.findings）と、モデルの申告（host.models・inference.open / compute.runJob の model）の実アプリ検査。
 *
 * 実行: cd automator && npx tsx src/spike/aiFindingsCheck.ts
 *
 * 本物の Electron ＋ 本物の backend。推論サーバーは、この検査の中で立てる偽物（呼ばれた回数を数える）。画像は合成 CT。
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
import { writeSyntheticCt } from "./syntheticCt.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "ai-findings-check");
const PLUGIN_ID = "ai-findings-check";
const { check, summary } = createChecker();

const calls: string[] = [];
function fakeServer(): http.Server {
  return http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const route = (req.url ?? "").replace(/^\//, "").split("?")[0];
      calls.push(route);
      res.setHeader("Content-Type", "application/json");
      if (route === "capabilities") return res.end(JSON.stringify({ supported_interactions: { points: true, bbox2d: true }, license: "test" }));
      if (route === "healthz") return res.end("{}");
      res.statusCode = 404;
      res.end();
    });
  });
}

const consentWindow = (driver: DesktopDriver) =>
  driver.app.windows().find((w) => w.url().endsWith("computeConsent.html") && !w.isClosed());

async function consent(driver: DesktopDriver): Promise<Page> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const win = consentWindow(driver);
    if (win) {
      await win.waitForFunction(() => (document.getElementById("dest-url")?.textContent ?? "").length > 0);
      return win;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("同意の窓が開きません");
}

async function start(page: Page, script: string, arg: unknown = null): Promise<void> {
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

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pluginDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID, n), path.join(pluginDir, n));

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
    const root = writeSyntheticCt(phantom);
    await importPaths(driver.ports.http, [phantom]);
    const shot = (p: Page, name: string) => p.screenshot({ path: path.join(OUT_DIR, `${name}.png`) });
    const get = async <T>(p: string): Promise<T> => {
      const res = await fetch(`${base}${p}`);
      if (!res.ok) throw new Error(`${p} → HTTP ${res.status}`);
      return (await res.json()) as T;
    };
    const put = async (p: string, body: unknown) => {
      const res = await fetch(`${base}${p}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`PUT ${p} → HTTP ${res.status}`);
    };
    // 前回の実行で残った確認の状態を消す
    await put("/api/ai-models/policy", { confirmedOnly: false });
    await put("/api/ai-models/confirmation", { pluginId: PLUGIN_ID, modelId: "det", version: "1", status: "UNCONFIRMED" });

    const cwd = await driver.app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      return process.cwd();
    });
    registry = path.join(cwd, "inference-servers.json");
    backup = fs.existsSync(registry) ? fs.readFileSync(registry, "utf8") : null;
    fs.rmSync(registry, { force: true });

    console.log("\n[1] 推論サーバーを登録して、プラグインを開く");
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
    await page.getByTestId("mainscreen-menu-plugins").click();
    await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
    await page.waitForFunction(() => !!(window as unknown as { __inferenceHost?: unknown }).__inferenceHost);

    const [study] = await get<{ studyInstanceUid: string }[]>("/api/studies");
    const list = await get<{ seriesInstanceUid: string }[]>(`/api/studies/${study.studyInstanceUid}/series`);
    const series = { studyUid: study.studyInstanceUid, seriesUid: list[0].seriesInstanceUid };

    console.log("\n[2] 所見を記録する（正例と、外れた値の負例）");
    // 合成 CT の球の中心は画素 (32,24)・5 枚目（k=4）
    const lps = (x: number, y: number, k: number) => [-25.6 + 0.8 * x, -19.2 + 0.8 * y, 2.5 * k];
    const RECORD = "return host.findings.record(arg)";
    const request = (findings: unknown[]) => ({ series, model: { name: "det-net", version: "1" }, allowedClasses: ["nodule"], findings });
    const good = { className: "nodule", probability: 0.82, point: { lps: lps(32, 24, 4) }, needsReview: true };
    const ok = await run(page, RECORD, request([good, { className: "nodule", box: { fromLps: lps(20, 12, 2), toLps: lps(40, 30, 2) } }, { className: "nodule" }]));
    check(ok.ok === true && ok.count === 3, "点・箱・位置なしを記録できる", ok);
    const zero = await run(page, RECORD, request([]));
    check(zero.ok === true && zero.count === 0, "0 件も記録する", zero);
    type Run = { findingCount: number; findings: { sopInstanceUid: string | null; points: string | null }[] };
    const runs = await get<Run[]>(`/api/ai-findings?seriesInstanceUid=${series.seriesUid}`);
    check(runs.length === 2 && runs[0].findings.length === 3 && runs[1].findingCount === 0, "backend に 2 回分ある", runs.map((r) => r.findingCount));
    check(runs[0]?.findings[0]?.sopInstanceUid === `${root}.3.5`, "点は 5 枚目の画像に対応する", runs[0]?.findings[0]);
    check(runs[0]?.findings[1]?.sopInstanceUid === `${root}.3.3`, "箱は 3 枚目の画像に対応する", runs[0]?.findings[1]);
    for (const [label, script, error] of [
      ["画像の外の座標", "return host.findings.record(arg)", "point-outside"],
      ["宣言していない分類", "arg.findings[1].className = 'mass'; return host.findings.record(arg)", "label-out-of-range"],
      ["NaN の座標", "arg.findings[1].point.lps[0] = NaN; return host.findings.record(arg)", "bad-result"],
      ["NaN の確率", "arg.findings[1].probability = NaN; return host.findings.record(arg)", "value-out-of-range"],
    ] as const) {
      const bad = label === "画像の外の座標" ? { ...good, point: { lps: lps(200, 24, 4) } } : { ...good, point: { lps: lps(32, 24, 4) } };
      const r = await run(page, script, request([good, bad]));
      check(r.ok === false && r.error === error && r.index === 1, `${label}は断る`, r);
    }
    check((await get<Run[]>(`/api/ai-findings?seriesInstanceUid=${series.seriesUid}`)).length === 2, "断ったものは 1 件も書かれない");

    console.log("\n[3] 同意の窓の「モデル」の行（確認済みだけ使う: オフ）");
    const CHECK = "return host.models.check(arg)";
    const OPEN = "return host.inference.open(arg)";
    const model = { modelId: "det", version: "1" };
    const req = { serverId: "gpu", series };
    const c0 = await run(page, CHECK, model);
    check(c0.ok && c0.allowed && c0.status === "UNCONFIRMED" && c0.registered, "オフなら未確認でも使える", c0);
    const consentModel = async (arg: unknown, expected: RegExp, name: string) => {
      await start(page, OPEN, arg);
      const win = await consent(driver);
      const line = (await win.getByTestId("consent-model").textContent()) ?? "";
      check(expected.test(line), `モデルの行: ${name}`, line);
      await shot(win, name);
      await win.getByTestId("consent-cancel").click();
      await result(page);
    };
    await consentModel(req, /^(モデルの申告なし|No model declared)$/, "3-consent-undeclared");
    await consentModel({ ...req, model }, /^det-net 1（(未確認|Unconfirmed)）$/, "3-consent-unconfirmed");

    console.log("\n[4] 確認済みだけ使う: オンで、未確認は止める");
    await put("/api/ai-models/policy", { confirmedOnly: true });
    const before = calls.length;
    const stopped = async (script: string, arg: unknown, name: string) => {
      const r = await run(page, script, arg);
      check(r.ok === false && r.error === "model-not-confirmed", `${name}: 止める`, r);
      await page.getByTestId("model-blocked").waitFor({ timeout: 10_000 });
      const text = (await page.getByTestId("model-blocked").textContent()) ?? "";
      check(text.includes("AI Findings Check") && /det-net 1/.test(text), `${name}: 本体の窓にプラグインとモデルが出る`, text);
      await shot(page, `4-blocked-${name}`);
      check(!consentWindow(driver), `${name}: 同意の窓は出ない`);
      await page.getByTestId("model-blocked-close").click();
    };
    await stopped(OPEN, { ...req, model }, "inference");
    await stopped("return host.compute.runJob(arg)", { script: "print(1)", inputs: [series], model }, "runJob");
    check(calls.slice(before).filter((x) => x !== "healthz" && !x.startsWith("logs/")).length === 0, "推論サーバーに何も送らない", calls.slice(before));
    await consentModel(req, /^(モデルの申告なし|No model declared)$/, "4-consent-undeclared-on");

    console.log("\n[5] 確認済みにすると進む");
    await put("/api/ai-models/confirmation", { pluginId: PLUGIN_ID, modelId: "det", version: "1", status: "CONFIRMED", termsLocation: "test" });
    await consentModel({ ...req, model }, /^det-net 1（(確認済み|Confirmed)）$/, "5-consent-confirmed");
    await put("/api/ai-models/policy", { confirmedOnly: false });
    await put("/api/ai-models/confirmation", { pluginId: PLUGIN_ID, modelId: "det", version: "1", status: "UNCONFIRMED" });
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
