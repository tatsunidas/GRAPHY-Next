/*
 * vis-ich-ct の AI ツール（MCP の plugin__vis-ich-ct__*）を、実際の中継（stdio）から呼んで確かめる。計算機は Colab。
 *
 * 🔴 症例の画像（匿名化されたもの）が Google のサーバーへ送られる。送ってよいデータだけで使う。
 *
 * 実行:  cd automator && ICH_CASE_DIR=<dcm/ を持つ場所> npx tsx src/spike/computeIchMcpCheck.ts
 *        （前提: desktop で npm run build:mcp）
 *
 * 負例: 公開前は出ない／ライセンスの確認前は断る／MCP の確認を断る／同意の画面で取り消す。
 * 正例: 2 つとも承認すると体積が返る → undo で消える。監査ログ・stderr・結果に UID が無い。
 */
import fs from "node:fs";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { consentWindow, createChecker, openAnalysisPlugin } from "./computeSpikeShared.js";
import { McpStdio } from "./mcpStdioClient.js";

const PLUGIN_ID = "vis-ich-ct";
const CASE_DIR = process.env.ICH_CASE_DIR ?? "";
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "compute-ich-mcp");
const RUN = `plugin__${PLUGIN_ID}__ich_segment_run`;
const UNDO = `plugin__${PLUGIN_ID}__ich_segment_undo`;
const { check, summary } = createChecker();

type Gd = { graphyDesktop: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function installPlugin(): void {
  const src = path.join(AUTOMATOR_ROOT, "..", "..", "graphy-next-plugin-ich-ct");
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "plugin.json"), "utf8"));
  manifest.engines = { ...manifest.engines, graphy: ">=0.0.0" };
  fs.writeFileSync(path.join(dst, "plugin.json"), JSON.stringify(manifest, null, 2));
  fs.copyFileSync(path.join(src, "ui.js"), path.join(dst, "ui.js"));
}

async function main(): Promise<void> {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const writePrefs = (plugins: string[]) => fs.writeFileSync(path.join(userData, "mcp.json"),
    JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: true, pluginTools: plugins }));
  writePrefs([]);
  installPlugin();
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  let endpointId: string | null = null;
  let endpointsFile: string | null = null;
  try {
    await driver.start();
    const page = driver.page;
    page.on("dialog", (d) => void d.accept().catch(() => undefined)); // 先に閉じられていることがある
    const cwd = await driver.app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = (() => 0) as typeof dialog.showMessageBoxSync;
      const st = { log: [] as string[], mode: "accept" };
      (globalThis as unknown as { __dlg: unknown }).__dlg = st;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
        const o = (a.length > 1 ? a[1] : a[0]) as { message: string; buttons: string[]; cancelId?: number };
        st.log.push(o.message);
        return { response: st.mode === "accept" ? 0 : (o.cancelId ?? o.buttons.length - 1), checkboxChecked: false };
      };
      return process.cwd();
    });
    const setMode = (mode: string) => driver.app.evaluate((_a, m) => { (globalThis as unknown as { __dlg: { mode: string } }).__dlg.mode = m; }, mode);
    endpointsFile = path.join(cwd, "compute-endpoints.json");
    fs.rmSync(endpointsFile, { force: true });
    const base = `http://localhost:${driver.ports.http}`;
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [path.join(CASE_DIR, "dcm")]);
    check(imp.failed === 0 && imp.imported > 0, `取り込む（${imp.imported} 件）`, imp);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await dismissStartupDialogs(page);

    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-cat-compute").click();
    await page.getByTestId("compute-colab-account").waitFor({ state: "visible", timeout: 30_000 });
    const spec = "VARIANT_GPU/T4/SHAPE_STANDARD";
    await page.getByTestId("compute-colab-spec").locator(`option[value="${spec}"]:not([disabled])`).waitFor({ state: "attached", timeout: 30_000 });
    await page.getByTestId("compute-colab-spec").selectOption(spec);
    await page.getByTestId("compute-colab-add").click();
    endpointId = "colab-t4";
    const make = page.getByTestId(`compute-make-default-${endpointId}`);
    await page.getByTestId(`compute-endpoint-${endpointId}`).waitFor({ state: "visible", timeout: 20_000 });
    if ((await make.count()) > 0) await make.click();
    await page.getByTestId(`compute-default-${endpointId}`).waitFor({ state: "visible", timeout: 20_000 });
    let got: { ok: boolean; error?: string } = { ok: false };
    for (let i = 1; i <= 5 && !got.ok; i++) {
      got = await page.evaluate((id) => (window as unknown as Gd).graphyDesktop.computeColabEnsure(id), endpointId);
      console.log(`  確保 ${i} 回目: ok=${got.ok} ${got.error ?? ""}`);
      if (!got.ok && got.error !== "operation-4" && got.error !== "create-timeout") break;
      if (!got.ok) await page.waitForTimeout(30_000);
    }
    check(got.ok, "ランタイムを確保できる", got);
    if (!got.ok) throw new Error("ランタイムを確保できないので止める");
    await page.getByTestId("dialog-close-button").click();

    const study = ((await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[])[0];
    const series = ((await (await fetch(`${base}/api/studies/${study.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[])[0];
    const dates = page.locator('input[type="date"]');
    await dates.nth(0).fill("");
    await dates.nth(1).fill("");
    await page.getByTestId("search-submit-button").click();
    await page.locator(`[data-testid="study-row-${study.studyInstanceUid}"]`).click();
    await page.locator(`[data-testid="series-row-${series.seriesInstanceUid}"]`).click();
    const viewer = await driver.waitForNewPage(() => page.getByTestId("viewer2d-toolbar-button").click(), (url) => url.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 120_000 });
    await viewer.waitForTimeout(4000);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    mcp = McpStdio.fromRepo(endpoint, "ich-check-client");
    await mcp.init();
    const names = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);
    const texts: string[] = [];
    const call = async (name: string) => {
      const r = await mcp!.call(name, {}, 20 * 60_000);
      texts.push(r.text);
      console.log(`  ${name} → isError=${r.isError} ${r.text.slice(0, 400)}`);
      return r;
    };
    const noConsentWindow = () => !driver.app.windows().some((w) => w.url().endsWith("computeConsent.html"));

    console.log("\n[1] 公開前");
    check(!(await names()).includes(RUN), "公開していないと一覧に出ない");
    check(/unknown-tool/.test((await call(RUN)).text), "名前を直接呼んでも unknown-tool");

    console.log("\n[2] 公開・ライセンスの確認前");
    writePrefs([PLUGIN_ID]);
    const listed = await names();
    check(listed.includes(RUN) && listed.includes(UNDO), "2 つのツールが出る", listed.filter((n) => n.startsWith("plugin__")));
    const noAck = await call(RUN);
    check(/license-not-acknowledged/.test(noAck.text) && noConsentWindow(), "ライセンスの確認前は断り、何も送らない", noAck.text);

    await openAnalysisPlugin(viewer, PLUGIN_ID);
    await viewer.getByTestId("ich-license-ack").check();

    console.log("\n[3] MCP の確認を断る");
    await setMode("decline");
    const declined = await call(RUN);
    check(declined.isError && /declined/.test(declined.text) && noConsentWindow(), "declined で、同意の画面も開かない", declined.text);
    await setMode("accept");

    console.log("\n[4] 同意の画面で取り消す");
    const cancelled = call(RUN);
    const win1 = await consentWindow(driver, 5 * 60_000);
    await win1.getByTestId("consent-cancel").click();
    const c = await cancelled;
    check(/"reason":\s*"declined"/.test(c.text), "取り消すと declined", c.text);

    console.log("\n[5] 承認する");
    const running = call(RUN);
    const win2 = await consentWindow(driver, 5 * 60_000);
    const url = ((await win2.getByTestId("consent-url").textContent()) ?? "").trim();
    const toColab = /^https:\/\/[a-z0-9.-]+\.colab\.dev\/?$/.test(url);
    check(toColab, "同意の画面の送り先が Colab");
    if (!toColab) throw new Error("送り先が Colab ではないので止める");
    await win2.getByTestId("consent-ack").check();
    await win2.getByTestId("consent-send").click();
    const ok = await running;
    const data = (ok.json as { data?: { ok?: boolean; volumeMl?: Record<string, number>; shown?: boolean } } | null)?.data;
    check(!ok.isError && data?.ok === true && data.shown === true && (data.volumeMl?.ICH ?? 0) > 0, "体積が返り、画面に出る", ok.text.slice(0, 600));
    fs.writeFileSync(path.join(OUT_DIR, "result.json"), JSON.stringify(data, null, 1));
    await viewer.locator('[title="Minimize"], [title="最小化"], [aria-label="Minimize"], [aria-label="最小化"]').first().click({ timeout: 5000 })
      .catch((e) => console.log("  窓を小さくできません:", String(e).slice(0, 200)));
    await viewer.waitForTimeout(2000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "after-run.png") });
    const z = ((await viewer.locator("text=/^Z \\d+\\/\\d+$/").first().textContent()) ?? "").trim();
    check(/^Z \d+\/\d+$/.test(z) && !z.startsWith("Z 1/"), "AI ツールから実行しても、病変のスライスへ移動する", z);

    console.log("\n[6] 取り消し（undo）と患者情報");
    const undo = await call(UNDO);
    check(!undo.isError && /"removed":\s*1/.test(undo.text), "出したラベルを消せる", undo.text);
    await viewer.waitForTimeout(2000);
    await viewer.screenshot({ path: path.join(OUT_DIR, "after-undo.png") });
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const truth = [study.studyInstanceUid, series.seriesInstanceUid];
    check(truth.every((v) => !audit.includes(v) && !mcp!.stderr.includes(v) && !texts.join("\n").includes(v)), "監査ログ・stderr・結果に UID が 0 件");
    check(audit.includes(RUN), "監査ログにツール名が残る");
  } finally {
    mcp?.close();
    if (endpointId) {
      const r = await driver.page.evaluate((id) => (window as unknown as Gd).graphyDesktop.computeColabRelease(id), endpointId)
        .catch((e) => ({ ok: false, error: String(e) }));
      check(r.ok === true, "ランタイムを解放する", r);
    }
    await driver.stop();
    if (endpointsFile) fs.rmSync(endpointsFile, { force: true });
  }
}

main()
  .then(() => process.exit(summary() > 0 ? 1 : 0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
