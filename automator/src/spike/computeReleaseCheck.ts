/*
 * 実行中のジョブがある Colab の GPU を解放する前の確認（desktop/computeRelease.js）と、
 * 同意の監査に残る経路（ボタン・閉じた）・窓の表示時間の実機検証。
 *
 * 実行:  cd backend && mvn -q -Dfrontend.skip=true -DskipTests clean package
 *        cd automator && GRAPHY_JUPYTER_PYTHON=/path/to/python npx tsx src/spike/computeReleaseCheck.ts
 *
 * 🔴 本物の Google へは何も送らない。main の global fetch を差し替え（Electron の -r）、
 * Google の 4 つの宛先を 127.0.0.1 の偽サーバーへ向け、それ以外の外向きは断る。確保されるランタイムの実体は
 * この PC の jupyter_server。差し替えが効いていることを確かめてからログインする。
 * 未達: 本物の Colab でのジョブの実行中の解放。
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { Page } from "@playwright/test";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { consentWindow, createChecker, launchRunJobPlugin as launchPlugin } from "./computeSpikeShared.js";

const { check, summary } = createChecker();

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "compute-release-check");
const DESKTOP_DIR = path.join(AUTOMATOR_ROOT, "..", "desktop");
const PLUGIN_ID = "compute-runjob-check";
const COLAB_ID = "colab-t4";
const OTHER_ID = "automator-jobs";
const AUDIT = path.join(DESKTOP_RUN_DATA_DIR, "compute-audit.jsonl");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
    s.on("error", reject);
  });
}

async function waitFor<T>(what: string, f: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await f();
    if (v) return v;
    await sleep(150);
  }
  throw new Error(`待っても起きなかった: ${what}`);
}

/** Colab のカーネルは /content/… へ移る。この PC の jupyter では作業用の根の下へ読み替える。 */
async function startJupyter(python: string, port: number, root: string): Promise<ChildProcess> {
  const ipy = path.join(OUT_DIR, "ipython");
  fs.mkdirSync(path.join(ipy, "profile_default", "startup"), { recursive: true });
  fs.writeFileSync(
    path.join(ipy, "profile_default", "startup", "00-content.py"),
    [
      "import os",
      "_real_chdir = os.chdir",
      `os.chdir = lambda p: _real_chdir(${JSON.stringify(root.replace(/\\/g, "/"))} + p if str(p).startswith('/content/') else p)`,
      "",
    ].join("\n"),
  );
  const proc = spawn(python, [
    "-m", "jupyter_server",
    "--ServerApp.ip=127.0.0.1", `--ServerApp.port=${port}`, "--ServerApp.port_retries=0",
    "--ServerApp.open_browser=False", "--IdentityProvider.token=", "--ServerApp.disable_check_xsrf=True",
    `--ServerApp.root_dir=${root}`,
  ], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, IPYTHONDIR: ipy } });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/status`)).ok) return proc;
    } catch {
      /* まだ */
    }
    await sleep(300);
  }
  proc.kill();
  throw new Error("jupyter_server did not start");
}

/** 偽の Google（OAuth と Colab API）。解放（DELETE）の回数を数える。 */
function startFakeGoogle(jupyterUrl: string): Promise<{ server: http.Server; port: number; deletes: () => number; requests: string[] }> {
  let deletes = 0;
  const requests: string[] = [];
  const idToken = `x.${Buffer.from(JSON.stringify({ email: "tester@example.invalid" })).toString("base64url")}.y`;
  const runtime = () => ({
    name: "runtimes/fake1",
    connectionInfo: { url: jupyterUrl, token: "fake-runtime-token", expireTime: new Date(Date.now() + 3_600_000).toISOString() },
  });
  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    requests.push(`${req.method} ${url.split("?")[0]}`);
    const send = (body: unknown) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    if (url.startsWith("/oauth2.googleapis.com/token")) {
      return send({
        access_token: "fake-access", expires_in: 3600, refresh_token: "fake-refresh", id_token: idToken,
        scope: "openid email https://www.googleapis.com/auth/colaboratory",
      });
    }
    if (url.startsWith("/oauth2.googleapis.com/revoke")) return send({});
    if (url.startsWith("/openidconnect.googleapis.com/")) return send({ email: "tester@example.invalid" });
    if (url.startsWith("/colaboratory.googleapis.com/v1beta/subscription")) return send({ tier: "SUBSCRIPTION_TIER_NONE" });
    if (url.startsWith("/colaboratory.googleapis.com/v1beta/runtimespecs")) {
      return send({ runtimeSpecs: [{ key: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" }, eligible: true }] });
    }
    if (url.startsWith("/colaboratory.googleapis.com/v1beta/runtimes")) {
      if (req.method === "POST") return send({ done: true, response: runtime() });
      if (req.method === "DELETE") {
        deletes++;
        return send({});
      }
      return send(runtime());
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as net.AddressInfo).port, deletes: () => deletes, requests });
    });
  });
}

const PRELOAD = `
const real = globalThis.fetch;
const HOSTS = ["oauth2.googleapis.com", "openidconnect.googleapis.com", "colaboratory.googleapis.com", "accounts.google.com"];
globalThis.__fakeGoogle = true;
globalThis.fetch = (input, init) => {
  const u = new URL(typeof input === "string" ? input : input.url ?? String(input));
  if (HOSTS.includes(u.hostname)) {
    return real("http://127.0.0.1:" + process.env.GRAPHY_FAKE_GOOGLE_PORT + "/" + u.hostname + u.pathname + u.search, init);
  }
  if (["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return real(input, init);
  return Promise.reject(new Error("blocked by computeReleaseCheck: " + u.hostname));
};
`;

const LOOP = "import time\nfor i in range(900):\n    print('__progress__', i / 900, 'loop')\n    time.sleep(0.1)";

async function main(): Promise<void> {
  const python = process.env.GRAPHY_JUPYTER_PYTHON;
  if (!python || !fs.existsSync(python)) throw new Error("GRAPHY_JUPYTER_PYTHON を設定してください");
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", PLUGIN_ID, n), path.join(dst, n));
  fs.rmSync(AUDIT, { force: true });

  // 開発者の手元のログインや設定を壊さない（在れば控えて、終わりに戻す。無かったものは消す）
  const owned = ["secrets.enc.json", "colab-oauth-client.json", "compute-endpoints.json"].map((n) => path.join(DESKTOP_DIR, n));
  const backups = owned.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));

  const jPort = await freePort();
  const jRoot = fs.mkdtempSync(path.join(OUT_DIR, "jroot-"));
  const jupyter = await startJupyter(python, jPort, jRoot);
  const jBase = `http://127.0.0.1:${jPort}/`;
  const google = await startFakeGoogle(jBase);
  const preload = path.join(OUT_DIR, "fake-google.cjs");
  fs.writeFileSync(preload, PRELOAD);
  fs.writeFileSync(owned[1], JSON.stringify({ installed: { client_id: "fake-client", client_secret: "fake-secret" } }));

  const driver = new DesktopDriver({}, {
    mainPreload: preload,
    extraEnv: { GRAPHY_FAKE_GOOGLE_PORT: String(google.port) },
  });
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept()); // 削除・ログアウトの window.confirm
    const fake = await driver.app.evaluate(({ dialog, shell }) => {
      const g = globalThis as unknown as { __fakeGoogle?: boolean };
      if (!g.__fakeGoogle) return false;
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync; // 計算機の追加の確認
      shell.openExternal = async (url: string) => {
        const u = new URL(url);
        await fetch(`${u.searchParams.get("redirect_uri")}/?code=fake&state=${u.searchParams.get("state")}`);
      };
      return true;
    });
    if (!fake) throw new Error("fetch の差し替えが効いていません。ログインせずに中止します");
    await resetDb(driver.ports.http);
    await importFixtureCategory(driver.ports.http, "ct-basic");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });

    const reg = await page.evaluate(
      async ({ colab, other, url }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const d = (window as unknown as { graphyDesktop: any }).graphyDesktop;
        const a = await d.computeEndpointsSet({
          endpoints: [
            { id: colab, label: "Colab T4 GPU", kind: "colab", spec: { variant: "VARIANT_GPU", accelerator: "T4", shape: "SHAPE_STANDARD" } },
            { id: other, label: "Local Jupyter", url },
          ],
        });
        const b = await d.secretSet(`compute.endpoint.${other}.token`, "unused");
        const c = await d.computeColabSignIn();
        const e = await d.computeColabEnsure(colab);
        return { a, b, c, e };
      },
      { colab: COLAB_ID, other: OTHER_ID, url: jBase },
    );
    if (!reg.a.ok || !reg.c.ok || !reg.e.ok) throw new Error("準備に失敗: " + JSON.stringify(reg));

    const base = `http://localhost:${driver.ports.http}`;
    const jobs = async (): Promise<Row[]> => (await (await fetch(`${base}/api/compute/jobs`)).json()) as Row[];
    const jobBy = async (id: string): Promise<Row> => (await (await fetch(`${base}/api/compute/jobs/${id}`)).json()) as Row;
    const study = ((await (await fetch(`${base}/api/studies`)).json()) as Row[])[0];
    const series = (await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as Row[];
    const ct = series.find((s) => s.modality === "CT") ?? series[0];
    const known = new Set<string>((await jobs()).map((j) => j.id));
    const events = (): Row[] => fs.readFileSync(AUDIT, "utf8").trim().split("\n").map((l) => JSON.parse(l));

    const launch = async (endpointId: string, script: string): Promise<Row> => {
      await launchPlugin(page, { studyUid: study.studyInstanceUid, seriesUid: ct.seriesInstanceUid, endpointId, script });
      const win = await consentWindow(driver);
      await win.getByTestId("consent-ack").check();
      await sleep(600); // 表示時間が 0 でないことを見る
      await win.getByTestId("consent-send").click();
      const row = await waitFor("台帳に行が増える", async () => (await jobs()).find((j) => !known.has(j.id)));
      known.add(row.id);
      return row;
    };
    const running = (id: string) => waitFor("実行中で進んでいる", async () => {
      const j = await jobBy(id);
      if (["FAILED", "CANCELLED", "DONE"].includes(j.state)) throw new Error("実行中になる前に終わった: " + JSON.stringify(j));
      return j.state === "RUNNING" && j.progress > 0.2;
    });

    const openSettings = async () => {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-settings").click();
      await page.getByTestId("settings-cat-compute").click();
      await page.getByTestId("compute-panel").waitFor({ state: "visible" });
      await page.getByTestId(`compute-endpoint-${COLAB_ID}`).waitFor({ state: "visible" });
    };
    const closeSettings = async () => {
      await page.getByTestId("dialog-close-button").click();
    };
    const releaseButton = () => page.getByTestId(`compute-colab-release-${COLAB_ID}`);
    const releaseWindow = async (timeoutMs = 8000): Promise<Page | null> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const w = driver.app.windows().find((x) => x.url().endsWith("computeRelease.html"));
        if (w) {
          await w.getByTestId("release-keep").waitFor();
          await w.waitForFunction(() => document.querySelectorAll("#job-body tr").length > 0);
          return w;
        }
        await sleep(150);
      }
      return null;
    };
    const gone = () => waitFor("確認の窓が閉じる", async () => !driver.app.windows().some((x) => x.url().endsWith("computeRelease.html")), 10_000);
    const ensure = () => page.evaluate((id) => (window as unknown as { graphyDesktop: { computeColabEnsure: (i: string) => Promise<unknown> } }).graphyDesktop.computeColabEnsure(id), COLAB_ID);

    // ── [1] ジョブが無い → 確認なしで解放 ──
    console.log("\n[1] ジョブが無いときは確認なし");
    await openSettings();
    await releaseButton().click();
    check((await releaseWindow(3000)) === null, "確認の窓は出ない");
    await waitFor("解放される", async () => google.deletes() === 1, 10_000);
    check(google.deletes() === 1, "解放された（偽の Colab に DELETE 1 回）", google.deletes());
    await ensure();
    await closeSettings();

    // ── [2] 別の計算機にだけジョブ ──
    console.log("\n[2] 別の計算機のジョブだけのときは確認なし");
    const other = await launch(OTHER_ID, LOOP);
    await running(other.id);
    await openSettings();
    await releaseButton().click();
    check((await releaseWindow(3000)) === null, "確認の窓は出ない");
    await waitFor("解放される", async () => google.deletes() === 2, 10_000);
    check((await jobBy(other.id)).state === "RUNNING", "別の計算機のジョブは実行中のまま");
    await ensure();
    await closeSettings();
    await fetch(`${base}/api/compute/jobs/${other.id}/cancel`, { method: "POST" });
    await waitFor("中止", async () => (await jobBy(other.id)).state === "CANCELLED", 30_000);

    // ── [3] この計算機にジョブ → 確認、「やめる」 ──
    console.log("\n[3] 実行中のジョブがある → 確認して「やめる」");
    const job = await launch(COLAB_ID, LOOP);
    await running(job.id);
    const unchanged = async (label: string) => {
      await sleep(700);
      const state = (await jobBy(job.id)).state;
      check(state === "RUNNING" && google.deletes() === 2, `${label}: ジョブは実行中のまま・解放していない`, { state, deletes: google.deletes() });
    };
    await openSettings();
    await releaseButton().click();
    let w = await releaseWindow();
    check(!!w, "［解放する］で確認の窓が出る");
    if (w) {
      const text = (await w.locator("body").innerText()) ?? "";
      check(text.includes("Colab T4 GPU") && text.includes("1") && text.includes("Compute RunJob Check"), "計算機・件数・ジョブ名が出る", text);
      check(await w.getByTestId("release-keep").evaluate((el) => el === document.activeElement), "最初に選ばれているのは「やめる」");
      await w.screenshot({ path: path.join(OUT_DIR, "1-confirm.png") });
      await w.getByTestId("release-keep").click();
      await gone();
      await unchanged("やめる");

      await releaseButton().click();
      w = await releaseWindow();
      await w!.keyboard.press("Escape").catch(() => {}); // 押した瞬間に窓が閉じる
      await gone();
      await unchanged("Esc");

      await releaseButton().click();
      w = await releaseWindow();
      await w!.close();
      await gone();
      await unchanged("窓を閉じる");

      await page.getByTestId(`compute-delete-${COLAB_ID}`).click();
      w = await releaseWindow();
      check(!!w, "✕（削除）でも確認の窓が出る");
      if (w) await w.getByTestId("release-keep").click();
      await gone();
      await sleep(500);
      check((await page.getByTestId(`compute-endpoint-${COLAB_ID}`).count()) === 1, "やめる: 計算機は消えていない");
      await unchanged("削除をやめる");

      await page.getByTestId("compute-colab-signout").click();
      w = await releaseWindow();
      check(!!w, "ログアウトでも確認の窓が出る");
      if (w) await w.getByTestId("release-keep").click();
      await gone();
      await sleep(500);
      check((await page.getByTestId("compute-colab-signout").count()) === 1, "やめる: ログインしたまま");
      await unchanged("ログアウトをやめる");
      await page.screenshot({ path: path.join(OUT_DIR, "2-settings-after-keep.png") });

      // プラグインの解放（H61）が使う口
      const p = page.evaluate((id) => (window as unknown as { graphyDesktop: { computeColabRelease: (i: string) => Promise<Row> } }).graphyDesktop.computeColabRelease(id), COLAB_ID);
      w = await releaseWindow();
      check(!!w, "プラグインが使う解放の口でも確認の窓が出る");
      if (w) await w.getByTestId("release-keep").click();
      const r = await p;
      check(r.released === false && r.canceled === true, "やめる: released:false を返す", r);
      await unchanged("プラグインの口をやめる");
    }

    // ── [4] 「解放する」 ──
    console.log("\n[4] 「解放する」");
    await releaseButton().click();
    w = await releaseWindow();
    check(!!w, "確認の窓が出る");
    if (w) await w.getByTestId("release-ok").click();
    await waitFor("解放される", async () => google.deletes() === 3, 15_000);
    const end = await waitFor("ジョブが終わる", async () => {
      const j = await jobBy(job.id);
      return j.state !== "RUNNING" ? j : null;
    }, 30_000).catch(() => jobBy(job.id));
    check(end.state === "FAILED" && end.reason === "runtime-released", "ジョブは失敗（理由 runtime-released）", { state: end.state, reason: end.reason });
    check(end.remoteCleanup !== "failed", "後始末は失敗扱いにしない", end.remoteCleanup);
    check(events().some((e) => e.event === "compute-runtime-released" && e.jobId === job.id), "監査に解放で中断した記録が残る");
    await closeSettings();

    const jobsWin = await driver.waitForNewPage(async () => {
      await page.getByTestId("mainscreen-menu-system").click();
      await page.getByTestId("menu-item-compute-jobs").click();
    }, (url) => url.includes("#computejobs"));
    const status = jobsWin.getByTestId(`computejobs-status-${job.id}`);
    await status.waitFor({ state: "visible", timeout: 20_000 });
    const statusText = (await status.textContent()) ?? "";
    check(/実行中に GPU を解放したため、中断されました。|GPU was released/.test(statusText), "ジョブの窓に理由が出る", statusText);
    await jobsWin.screenshot({ path: path.join(OUT_DIR, "3-jobs-window.png") });
    await jobsWin.close();

    // ── [5] 同意の監査: 経路と表示時間 ──
    console.log("\n[5] 同意の監査");
    for (const how of ["cancel", "close"] as const) {
      await ensure();
      await launchPlugin(page, { studyUid: study.studyInstanceUid, seriesUid: ct.seriesInstanceUid, endpointId: OTHER_ID, script: "print(1)" });
      const win = await consentWindow(driver);
      await sleep(600);
      if (how === "cancel") await win.getByTestId("consent-cancel").click();
      else await win.close();
      await sleep(1000);
    }
    const decided = events().filter((e) => e.event === "egress-approved" || e.event === "egress-denied");
    const approved = decided.filter((e) => e.event === "egress-approved");
    const denied = decided.filter((e) => e.event === "egress-denied");
    check(approved.length === 2 && approved.every((e) => e.via === "button" && e.shownMs >= 500), "承認の行に経路 button と表示時間", approved);
    check(denied.map((e) => e.via).join() === "button,closed" && denied.every((e) => e.shownMs >= 500), "取り消しは button・窓を閉じたは closed", denied);

    // ── [6] 描画の異常終了の案内 ──
    console.log("\n[6] 表示の異常終了の後の［GPU を解放する］");
    await ensure();
    const last = await launch(COLAB_ID, LOOP);
    await running(last.id);
    const before = google.deletes();
    await driver.app.evaluate(({ dialog, BrowserWindow }) => {
      dialog.showMessageBox = (async (..._a: unknown[]) => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
      const main = BrowserWindow.getAllWindows().find((x: { webContents: { getURL(): string } }) => x.webContents.getURL().startsWith("http://localhost"));
      main?.webContents.forcefullyCrashRenderer();
    });
    w = await releaseWindow(20_000);
    check(!!w, "異常終了の後の解放でも確認の窓が出る");
    if (w) await w.getByTestId("release-keep").click();
    await sleep(1500);
    check((await jobBy(last.id)).state === "RUNNING" && google.deletes() === before, "やめる: ジョブは実行中のまま・解放していない");
    await fetch(`${base}/api/compute/jobs/${last.id}/cancel`, { method: "POST" });
    await waitFor("中止", async () => (await jobBy(last.id)).state === "CANCELLED", 30_000);
    check(google.requests.every((r) => /^(GET|POST|DELETE) \/(oauth2|openidconnect|colaboratory)\.googleapis\.com\//.test(r)), "偽の Google に来た要求は想定の宛先だけ");
  } finally {
    await driver.stop();
    jupyter.kill();
    google.server.close();
    owned.forEach((f, i) => {
      const b = backups[i];
      if (b) fs.writeFileSync(f, b);
      else fs.rmSync(f, { force: true });
    });
  }
  process.exit(summary() === 0 ? 0 : 1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
