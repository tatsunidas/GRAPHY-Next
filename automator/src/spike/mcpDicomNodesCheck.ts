/*
 * MCP の DICOM の宛先の一覧・自局の状態・C-ECHO を、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * 相手役は手元の dcm4che `storescp`（ローカルのみ）。受けたことは相手のログの C-ECHO-RQ の数で数える。
 *
 *   A 許可の前: 3 ツールが一覧に無く、呼ぶと pacs-disabled
 *   B 設定画面のチェックを押す（確認で「やめる」ならオンにならない／「オンにする」ならオン）
 *   C 一覧・状態（backend の値と一致）・C-ECHO 成功 → 相手を止めると failed → 起こすと success
 *   D 未知の札・AE 名・host/port の引数は拒否（相手は受けない）。回数の上限
 *   E 応答・監査ログ・中継の stderr に host・port が 0 件（先に backend の REST には出ることを確かめる）
 *
 * 実行（専用ポート・前景）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19550 GRAPHY_AUTOMATOR_SCP_PORT=19551 GRAPHY_AUTOMATOR_VITE_PORT=19553 \
 *     SHOT_DIR=<撮影先> timeout 600 npx tsx src/spike/mcpDicomNodesCheck.ts
 * 前提: dcm4che（~/dcm4che-*）。相手役の port は 19556（環境変数 DICOMNODES_RECV_PORT）。
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

import { DesktopDriver } from "../driver/desktopDriver.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-dicom-nodes");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const RECV_PORT = Number(process.env.DICOMNODES_RECV_PORT ?? 19556);
// 出力に混ざっていないかを文字列で調べるので、ほかに現れないアドレス（loopback の中）にする
const RECV_HOST = "127.0.0.77";
const OTHER_HOST = "127.0.0.78";
const OTHER_PORT = RECV_PORT + 1;
const TOOLS = ["list_dicom_destinations", "get_dicom_node_status", "echo_dicom_destination"];

let passed = 0;
const failures: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 600)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function findStorescp(): string | null {
  const home = os.homedir();
  for (const d of fs.readdirSync(home)) {
    const p = path.join(home, d, "bin", "storescp");
    if (d.startsWith("dcm4che-") && fs.existsSync(p)) return p;
  }
  return null;
}

const listening = () => new Promise<boolean>((resolve) => {
  const s = net.connect(RECV_PORT, RECV_HOST);
  s.on("connect", () => { s.destroy(); resolve(true); });
  s.on("error", () => resolve(false));
});

class Receiver {
  private p: ChildProcess | null = null;
  log = "";
  constructor(private bin: string, private dir: string) { fs.mkdirSync(dir, { recursive: true }); }
  // 受けた要求 1 つにつき INFO の行が 1 つ（DEBUG にも同じ内容が出るので、INFO だけ数える）
  get echoes(): number { return (this.log.match(/INFO\s+- .*>> \d+:C-ECHO-RQ/g) ?? []).length; }
  async start(): Promise<void> {
    if (await listening()) throw new Error(`${RECV_HOST}:${RECV_PORT} は使用中です`);
    // bin はシェルスクリプトで java を exec する。止めるのは起動した PID だけ
    this.p = spawn(this.bin, ["-b", `RECV@${RECV_HOST}:${RECV_PORT}`, "--directory", this.dir], { stdio: ["ignore", "pipe", "pipe"] });
    this.p.stdout?.on("data", (c: Buffer) => (this.log += c.toString("utf8")));
    this.p.stderr?.on("data", (c: Buffer) => (this.log += c.toString("utf8")));
    for (let i = 0; i < 100 && !(await listening()); i++) await sleep(200);
  }
  async stop(): Promise<void> {
    const p = this.p;
    if (!p) return;
    this.p = null;
    p.kill();
    await new Promise((r) => { p.once("exit", r); setTimeout(r, 5000); });
    for (let i = 0; i < 50 && (await listening()); i++) await sleep(200);
  }
}

async function main(): Promise<void> {
  const storescp = findStorescp();
  if (!storescp) { console.log("未達  dcm4che の storescp が無い"); process.exit(1); }
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const rx = new Receiver(storescp, path.join(OUT_DIR, "recv"));
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  try {
    await rx.start();
    await d.start();
    const page = d.page;
    const base = `http://127.0.0.1:${d.ports.http}`;
    const api = async (p: string, init?: RequestInit) => {
      const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json" } });
      if (!r.ok) throw new Error(`${p} → ${r.status}`);
      return r.json();
    };
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ "dicom.remoteAes": JSON.stringify([{ aeTitle: "RECV", host: RECV_HOST, port: RECV_PORT, tls: false }, { aeTitle: "DEADEND", host: OTHER_HOST, port: OTHER_PORT, tls: false }]) }) });

    // 前の実行の設定が残っていると「オンにすると true」が空振りするので、最初にオフにする
    const receiveAnonymize = (enabled: boolean) => api("/api/dicom/receive-anonymize", { method: "PUT", body: JSON.stringify({ enabled, profile: { options: [], patientIdPrefix: "ANON-", patientName: null, manualRetainTags: [], customReplacements: {} } }) });
    await receiveAnonymize(false);

    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    // 画面の撮影は日本語で（UI_LANG=en で英語）
    await page.evaluate((l) => localStorage.setItem("graphy.locale", l), process.env.UI_LANG ?? "ja");
    await page.reload();
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(2000);
    await dismissStartupDialogs(page);
    await d.app.evaluate(({ dialog, BrowserWindow }) => {
      const g = globalThis as unknown as { __shown: string[]; __answers: number[] };
      g.__shown = []; g.__answers = [];
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...args: unknown[]) => {
        const o = args[args.length - 1] as { message?: string; detail?: string; cancelId?: number };
        g.__shown.push(`${o.message}\n${o.detail}`);
        return { response: g.__answers.length ? g.__answers.shift() : (o.cancelId ?? 1) };
      };
      const w = BrowserWindow.getAllWindows()[0];
      w.unmaximize();
      w.setSize(1280, 900);
    });
    const answers = (a: number[]) => d.app.evaluate((_e, v) => { const g = globalThis as unknown as { __answers: number[]; __shown: string[] }; g.__answers = [...v]; g.__shown = []; }, a);
    const shown = () => d.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown);

    // 設定画面を開いて、画面の操作でオンにする
    await page.getByTestId("mainscreen-menu-system").click();
    await page.getByTestId("menu-item-settings").click();
    await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
    await page.getByTestId("settings-cat-mcp").click();
    const box = page.getByTestId("mcp-allowPacsQuery");
    const enable = page.getByTestId("mcp-enabled");
    await enable.waitFor({ state: "visible", timeout: 10_000 });
    check(!(await box.isChecked()), "既定はオフ");
    await answers([0]);
    await enable.click();
    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
    check(fs.existsSync(endpoint), "受け口が待ち受ける");

    mcp = McpStdio.fromRepo(endpoint, "dicom-nodes-check");
    await answers([0]);
    await mcp.init();
    const names = async () => ((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await mcp!.call(name, args);
      replies.push(r.text);
      return r;
    };

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "3 ツールが一覧に無い", before);
    for (const n of TOOLS) {
      const r = await call(n, n === "echo_dicom_destination" ? { destination: `ae_${"0".repeat(16)}` } : {});
      check(r.isError && /pacs-disabled/.test(r.text), `${n} は pacs-disabled`, r.text);
    }
    check(rx.echoes === 0, "許可の前は、相手は何も受けていない");

    console.log("[B] 設定画面で許可");
    await answers([1]);
    await box.click();
    await sleep(800);
    check(!(await box.isChecked()), "確認で「やめる」ならオンにならない");
    await answers([0]);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowPacsQuery"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    check(true, "確認で「オンにする」ならオン");
    console.log("確認の文面:\n" + (await shown()).join("\n"));
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    await page.locator('[data-testid="mcp-privacy-notice"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp-privacy.png") });
    check((await names()).filter((n) => TOOLS.includes(n)).length === 3, "3 ツールが一覧に出る");

    console.log("[C] 一覧・状態・C-ECHO");
    const listed = (await call("list_dicom_destinations")).json as { destinations: { destination: string; aeTitle: string }[] };
    check(listed?.destinations?.map((x) => x.aeTitle).join() === "RECV,DEADEND" && listed.destinations.every((x) => /^ae_[0-9a-f]{16}$/.test(x.destination) && Object.keys(x).join() === "destination,aeTitle"), "宛先は札と AE 名だけ", listed);
    const [recv, dead] = listed.destinations.map((x) => x.destination);

    const st1 = (await call("get_dicom_node_status")).json as Record<string, unknown>;
    const scp = (await api("/api/dicom/scp")) as { running: boolean };
    const auto = (await api("/api/dicom/auto-send/status")) as { pending: number };
    check(st1?.receiving === scp.running && scp.running === true && st1.receiveAnonymize === false && st1.autoSendPending === auto.pending, "状態が backend の値と一致（受信中・匿名化オフ）", { st1, scp, auto });
    await receiveAnonymize(true);
    const st2 = (await call("get_dicom_node_status")).json as Record<string, unknown>;
    check(st2?.receiveAnonymize === true, "受信時の匿名化をオンにすると true になる", st2);
    await receiveAnonymize(false);

    const e1 = await call("echo_dicom_destination", { destination: recv });
    await sleep(800);
    check((e1.json as { result?: string })?.result === "success", "C-ECHO 成功", e1.text);
    check(rx.echoes === 1, "相手も C-ECHO を 1 回受けた", { echoes: rx.echoes, log: rx.log.slice(-600) });
    const eDead = await call("echo_dicom_destination", { destination: dead });
    check((eDead.json as { result?: string })?.result === "failed", "待ち受けの無い宛先は failed", eDead.text);
    await rx.stop();
    const e2 = await call("echo_dicom_destination", { destination: recv });
    check((e2.json as { result?: string })?.result === "failed" && Object.keys(e2.json as object).join() === "destination,result", "相手を止めると failed（符号だけ）", e2.text);
    await rx.start();
    const e3 = await call("echo_dicom_destination", { destination: recv });
    await sleep(800);
    check((e3.json as { result?: string })?.result === "success" && rx.echoes === 2, "起こすと success（受信 2 回目）", { text: e3.text, echoes: rx.echoes });

    console.log("[D] 拒否と回数の上限");
    for (const [label, args, expect] of [
      ["未知の札", { destination: `ae_${"0".repeat(16)}` }, /unknown-destination/],
      ["生の AE 名", { destination: "RECV" }, /unknown-destination/],
      ["host の引数", { destination: recv, host: RECV_HOST }, /unknown-arg:host/],
      ["port の引数", { destination: recv, port: RECV_PORT }, /unknown-arg:port/],
    ] as const) {
      const r = await mcp.call("echo_dicom_destination", args);
      check(r.isError && expect.test(r.text), `${label}は拒否`, r.text);
    }
    check(rx.echoes === 2, "拒否した呼び出しは相手に届かない", rx.echoes);
    await sleep(10_500);
    const burst: string[] = [];
    for (let i = 0; i < 21; i++) {
      const r = await call("echo_dicom_destination", { destination: recv });
      burst.push(r.isError ? r.text : (r.json as { result: string }).result);
    }
    await sleep(1000);
    check(burst.slice(0, 20).every((x) => x === "success") && /rate-limited/.test(burst[20]) && rx.echoes === 22, "10 秒に 20 回まで。21 回目は rate-limited で相手に届かない", { last: burst[20], echoes: rx.echoes });

    console.log("[E] host・port が出ないこと");
    const secrets = [RECV_HOST, OTHER_HOST, String(RECV_PORT), String(OTHER_PORT)];
    const rest = JSON.stringify(await api("/api/dicom/remote-aes"));
    check(secrets.every((s) => rest.includes(s)), "対照: backend の REST には host・port が出る");
    const restEcho = JSON.stringify(await api("/api/dicom/echo", { method: "POST", body: JSON.stringify({ host: OTHER_HOST, port: OTHER_PORT, calledAet: "DEADEND", tls: false }) }));
    console.log(`  対照: backend の C-ECHO 失敗の本文 = ${restEcho}`);
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const out = replies.join("\n");
    check(replies.length > 25 && out.includes("RECV"), "対照: 応答が取れている", replies.length);
    check(secrets.every((s) => !out.includes(s)) && !/Exception|refused/i.test(out), "応答に host・port・例外の文面が 0 件");
    check(secrets.every((s) => !audit.includes(s)), "監査ログに host・port が 0 件");
    check(secrets.every((s) => !mcp!.stderr.includes(s)), "中継の stderr に host・port が 0 件");
    const echoAudit = audit.trim().split("\n").map((l) => JSON.parse(l) as { tool?: string; outcome: string; destination?: string }).filter((r) => r.tool === "echo_dicom_destination" && r.outcome === "ok");
    check(echoAudit.length > 0 && echoAudit.every((r) => r.destination === "RECV" || r.destination === "DEADEND"), "監査の C-ECHO に宛先の AE 名が残る", echoAudit.slice(0, 2));
  } finally {
    mcp?.close();
    await d.stop();
    await rx.stop();
  }
  console.log(`\n=== ${passed} 件合格 / ${failures.length} 件失敗 ===`);
  if (failures.length) {
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
