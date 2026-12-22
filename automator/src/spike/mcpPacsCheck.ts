/*
 * MCP の PACS の照会と取り寄せを、実アプリ（Electron）と実際の中継（desktop/mcpCli.js・stdio）で通す。
 * 相手役は 2 つ（どちらも手元だけ）。
 *   - dcm4chee-arc（docker。使い捨ての compose）: 絞り込み・枚数・取り寄せ
 *   - dcm4che の dcmqrscp: 枚数を返さない相手・止まった相手
 *
 *   A 許可の前: 5 ツールが一覧に無く、呼ぶと pacs-disabled
 *   B 設定画面のチェックでオン
 *   C 照会（件数・並び・被験者の符号・拒否）
 *   D 取り寄せ: 断る → 何も届かない／許可 → SOP UID の集合が一致／部分的な失敗／中止
 *   E 受信時の匿名化（UID が変わる／保つ）
 *   F 枚数を返さない相手・止まった相手
 *   G 患者情報オン
 *   H 漏れの照合
 *   N 受信が動いていないとき not-receiving
 *
 * 実行（専用ポート・前景。frontend で `npm run build:mcp` を済ませておく）:
 *   cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19590 GRAPHY_AUTOMATOR_SCP_PORT=19591 GRAPHY_AUTOMATOR_VITE_PORT=19593 \
 *     SHOT_DIR=<撮影先> REAL_DIALOG_SHOT=1 timeout 1200 xvfb-run -a -s "-screen 0 1600x1000x24" npx tsx src/spike/mcpPacsCheck.ts
 * 前提: docker、dcm4che（~/dcm4che-*）、python3（numpy・pydicom）。相手の port は 19594（dcm4chee）と 19592（dcmqrscp）。
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { dismissStartupDialogs } from "../common/dismissDialogs.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-pacs");
const SHOT_DIR = process.env.SHOT_DIR ?? OUT_DIR;
const BIG = Number(process.env.PACS_BIG ?? 3000);
// 出力に混ざっていないかを文字列で調べるので、ほかに現れないアドレス（loopback の中）にする
const ARC = { aeTitle: "DCM4CHEE", host: "127.0.0.77", port: Number(process.env.PACS_ARC_PORT ?? 19594) };
const QRSCP = { aeTitle: "DCMQRSCP", host: "127.0.0.78", port: Number(process.env.PACS_QRSCP_PORT ?? 19592) };
const TOOLS = ["pacs_find_studies", "pacs_find_series", "pacs_retrieve_submit", "pacs_retrieve_status", "pacs_retrieve_cancel"];
const PROJECT = "mcppacs-check";

let passed = 0;
const failures: string[] = [];
const unmet: string[] = [];
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(label);
  console.log(`  [${cond ? "ok  " : "FAIL"}] ${label}${cond || detail === undefined ? "" : " " + JSON.stringify(detail).slice(0, 700)}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Syn { key: string; patientId: string; patientName: string; birthDate: string; studyDate: string; modality: string; studyUid: string; description: string; accession: string; series: { seriesUid: string; number: number; sops: string[] }[]; instances: number }
interface Found { pacsStudy: string; subject: string | null; modality: string | null; numberOfSeries: number | null; numberOfInstances: number | null }
interface Item { item: string; state: string; reason?: string; instancesBefore: number | null; instancesNow: number | null; remoteInstances: number | null; study?: string }
interface Job { jobId: string; state: string; error?: string; items: Item[] }

function dcm4cheTool(name: string): string {
  const dir = fs.readdirSync(os.homedir()).find((d) => /^dcm4che-\d/.test(d));
  if (!dir) throw new Error("~/dcm4che-* が見つかりません");
  return path.join(os.homedir(), dir, "bin", name);
}
const listening = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect(port, host);
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});

const composeFile = path.join(OUT_DIR, "dcm4chee.yml");
const compose = (...args: string[]) => spawnSync("docker", ["compose", "-p", PROJECT, "-f", composeFile, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const inArc = (script: string) => compose("exec", "-T", "arc", "sh", "-c", script);

function startArc(): void {
  fs.writeFileSync(composeFile, `services:
  ldap:
    image: dcm4che/slapd-dcm4chee:2.6.7-33.1
    environment: { STORAGE_DIR: /storage/fs1 }
  db:
    image: dcm4che/postgres-dcm4chee:17.1-33
    environment: { POSTGRES_DB: pacsdb, POSTGRES_USER: pacs, POSTGRES_PASSWORD: pacs }
  arc:
    image: dcm4che/dcm4chee-arc-psql:5.33.1
    ports: ["${ARC.host}:${ARC.port}:11112"]
    extra_hosts: ["host.docker.internal:host-gateway"]
    environment:
      WILDFLY_CHOWN: /opt/wildfly/standalone /storage
      WILDFLY_WAIT_FOR: ldap:389 db:5432
      JAVA_OPTS: -Xms256m -Xmx1024m -XX:MetaspaceSize=96M -XX:MaxMetaspaceSize=384m -Djava.net.preferIPv4Stack=true
    depends_on: [ldap, db]
    volumes: ["/storage", "/opt/wildfly/standalone"]
`);
  const up = compose("up", "-d");
  if (up.status !== 0) throw new Error(`dcm4chee を起動できません: ${up.stderr}`);
}

async function prepareArc(scpPort: number, dir: string): Promise<void> {
  const rest = "http://localhost:8080/dcm4chee-arc/aes";
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) {
    await sleep(3000);
    ready = inArc(`curl -s -o /dev/null -w '%{http_code}' ${rest}`).stdout?.trim() === "200";
  }
  if (!ready) throw new Error("dcm4chee が準備できません");
  const device = JSON.stringify({
    dicomDeviceName: "graphynext-check", dicomInstalled: true,
    dicomNetworkConnection: [{ cn: "dicom", dicomHostname: "host.docker.internal", dicomPort: scpPort }],
    dicomNetworkAE: [{ dicomAETitle: "GRAPHYNEXT", dicomNetworkConnectionReference: ["/dicomNetworkConnection/0"], dicomAssociationAcceptor: true, dicomAssociationInitiator: false }],
  });
  const dev = "http://localhost:8080/dcm4chee-arc/devices/graphynext-check";
  const add = inArc(`curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' ${dev} -d '${device}' && curl -s -o /dev/null -X POST http://localhost:8080/dcm4chee-arc/ctrl/reload`);
  if (!/^2/.test(add.stdout.trim()) || !inArc(`curl -s '${rest}?dicomAETitle=GRAPHYNEXT'`).stdout.includes("GRAPHYNEXT")) throw new Error(`取り寄せ先の AE を登録できません: ${add.stdout} ${add.stderr}`);
  const st = spawnSync(dcm4cheTool("storescu"), ["-c", `${ARC.aeTitle}@${ARC.host}:${ARC.port}`, dir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (st.status !== 0) throw new Error(`dcm4chee に入れられません: ${st.stderr?.slice(-400)}`);
}

let qrscp: ChildProcess | null = null;
async function startQrscp(scpPort: number): Promise<void> {
  if (await listening(QRSCP.host, QRSCP.port)) throw new Error(`${QRSCP.host}:${QRSCP.port} は使用中です`);
  const aeCfg = path.join(OUT_DIR, "ae.properties");
  fs.writeFileSync(aeCfg, `GRAPHYNEXT=127.0.0.1:${scpPort}\n`);
  // bin はシェルスクリプトで java を exec する。止めるのは起動した PID だけ
  qrscp = spawn(dcm4cheTool("dcmqrscp"), ["-b", `${QRSCP.aeTitle}@${QRSCP.host}:${QRSCP.port}`, "--dicomdir", path.join(OUT_DIR, "qrscp", "DICOMDIR"),
    "--filepath", "{00100020}/{0020000D}/{0020000E}/{00080018}", "--ae-config", aeCfg], { stdio: "ignore" });
  for (let i = 0; i < 100 && !(await listening(QRSCP.host, QRSCP.port)); i++) await sleep(300);
}
async function stopQrscp(): Promise<void> {
  const p = qrscp;
  if (!p) return;
  qrscp = null;
  p.kill();
  await new Promise((r) => { p.once("exit", r); setTimeout(r, 5000); });
}

/** 起動したアプリの窓を日本語にし、確認ダイアログを差し替え、MCP の中継をつなぐ。 */
async function attach(d: DesktopDriver, userData: string, replies: string[]) {
  const page = d.page;
  const base = `http://127.0.0.1:${d.ports.http}`;
  const api = async <T>(p: string, init?: RequestInit): Promise<T> => {
    const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json" } });
    if (!r.ok) throw new Error(`${p} → ${r.status}`);
    return (await r.json()) as T;
  };
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await page.evaluate(() => localStorage.setItem("graphy.locale", "ja"));
  await page.reload();
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForTimeout(2000);
  await dismissStartupDialogs(page);
  // 確認の差し替え。__answers の先頭から答える（尽きたら取り消し。-1 は 5 秒待ってから取り消し）。本物は __real に残す
  await d.app.evaluate(({ dialog, BrowserWindow }) => {
    const g = globalThis as unknown as { __shown: string[]; __answers: number[]; __real: unknown };
    g.__shown = []; g.__answers = [];
    const dd = dialog as unknown as { showMessageBox: unknown };
    g.__real = dd.showMessageBox;
    dd.showMessageBox = async (...args: unknown[]) => {
      const o = args[args.length - 1] as { title?: string; message?: string; detail?: string; cancelId?: number };
      g.__shown.push(`〔${o.title}〕\n${o.message}\n${o.detail}`);
      const answer = g.__answers.length ? g.__answers.shift() : (o.cancelId ?? 1);
      if (answer === -1) await new Promise((r) => setTimeout(r, 5000));
      return { response: answer === -1 ? (o.cancelId ?? 1) : answer };
    };
    const w = BrowserWindow.getAllWindows()[0];
    w.unmaximize();
    w.setSize(1280, 900);
  });
  const script = (answers: number[]) => d.app.evaluate((_e, v) => {
    const g = globalThis as unknown as { __answers: number[]; __shown: string[] };
    g.__answers = [...v]; g.__shown = [];
  }, answers);
  const shown = () => d.app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown);

  await page.getByTestId("mainscreen-menu-system").click();
  await page.getByTestId("menu-item-settings").click();
  await page.getByTestId("settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.getByTestId("settings-cat-mcp").click();
  const enable = page.getByTestId("mcp-enabled");
  await enable.waitFor({ state: "visible", timeout: 10_000 });
  const endpoint = path.join(userData, "mcp-endpoint.json");
  if (!(await enable.isChecked())) {
    await script([0]);
    await enable.click();
  }
  for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await sleep(200);
  check(fs.existsSync(endpoint), "受け口が待ち受ける");
  const mcp = McpStdio.fromRepo(endpoint, "pacs-check");
  await script([0]);
  await mcp.init();
  const names = async () => ((await mcp.request("tools/list")).result as { tools: { name: string }[] }).tools.map((t) => t.name);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    let r = await mcp.call(name, args, 150_000);
    if (r.isError && /rate-limited/.test(r.text)) {
      await sleep(10_500);
      r = await mcp.call(name, args, 150_000);
    }
    if (name.startsWith("pacs_")) replies.push(r.text);
    return r;
  };
  return { page, base, api, script, shown, mcp, names, call };
}

function shootRoot(out: string): void {
  const xwd = path.join(OUT_DIR, "root.xwd");
  execFileSync("xwd", ["-root", "-silent", "-out", xwd]);
  execFileSync("python3", ["-I", "-c", `
import sys, struct
from PIL import Image
b = open(sys.argv[1], 'rb').read()
h = struct.unpack('>25I', b[:100])
size, w, hh, bpl, ncolors = h[0], h[4], h[5], h[12], h[19]
Image.frombuffer('RGB', (w, hh), b[size + ncolors * 12:], 'raw', 'BGRX', bpl, 1).save(sys.argv[2])
`, xwd, out]);
}

async function main(): Promise<void> {
  if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) throw new Error("docker が使えません（相手役の dcm4chee が要ります）");
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const synth = path.join(OUT_DIR, "synth");
  execFileSync("python3", ["-I", path.join(import.meta.dirname, "mcpPacsSynth.py"), synth, String(BIG)]);
  const truth = JSON.parse(fs.readFileSync(path.join(synth, "truth.json"), "utf8")) as { pacs: Syn[]; local: Syn[] };
  const pacs = (key: string) => truth.pacs.find((s) => s.key === key)!;
  const local = (key: string) => truth.local.find((s) => s.key === key)!;
  const [a1, a2, a3, b1, c1, d1, big] = ["a1", "a2", "a3", "b1", "c1", "d1", "big"].map(pacs);

  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
  let off: DesktopDriver | null = null;
  let mcp: McpStdio | null = null;
  const replies: string[] = [];
  const phiStatus: string[] = [];
  try {
    await d.start();
    startArc();
    await prepareArc(d.ports.scp, path.join(synth, "pacs"));
    // 部分的な失敗: 相手の側の 1 枚の実体を消す
    const rm = inArc(`f=$(grep -rl '${d1.series[0].sops[0]}' /storage/fs1 | head -1); test -n "$f" && rm "$f" && echo removed`);
    check(rm.stdout.trim() === "removed", "準備: 相手の側の 1 枚を失わせた", rm.stdout + rm.stderr);
    await startQrscp(d.ports.scp);
    for (const s of [a1, a2, a3, c1]) {
      const r = spawnSync(dcm4cheTool("storescu"), ["-c", `${QRSCP.aeTitle}@${QRSCP.host}:${QRSCP.port}`, path.join(synth, "pacs", s.key)], { encoding: "utf8" });
      check(r.status === 0, `準備: dcmqrscp に ${s.key}`, r.stderr?.slice(-200));
    }

    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [path.join(synth, "local")]);
    check(imp.imported === truth.local.reduce((n, s) => n + s.instances, 0), "準備: 手元の検査を取り込んだ", imp);
    const base = `http://127.0.0.1:${d.ports.http}`;
    const put = (p: string, body: unknown) => fetch(`${base}${p}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await put("/api/settings", { "dicom.remoteAes": JSON.stringify([ARC, QRSCP].map((a) => ({ ...a, tls: false }))) });
    const receiveAnonymize = (enabled: boolean, options: string[] = []) =>
      put("/api/dicom/receive-anonymize", { enabled, profile: { options, patientIdPrefix: "ANON-", patientName: null, manualRetainTags: [], customReplacements: {} } });
    check((await receiveAnonymize(false)).ok, "準備: 受信時の匿名化はオフ");

    const app = await attach(d, userData, replies);
    mcp = app.mcp;
    const { page, api, script, shown, names, call } = app;

    interface St { studyInstanceUid: string; patientId: string; numberOfInstances: number }
    const studies = () => api<St[]>("/api/studies");
    const sopsInDb = async (studyUid: string) => {
      const series = await api<{ seriesInstanceUid: string }[]>(`/api/studies/${studyUid}/series`);
      const all: string[] = [];
      for (const s of series) all.push(...(await api<{ sopInstanceUid: string }[]>(`/api/studies/${studyUid}/series/${s.seriesInstanceUid}/instances`)).map((i) => i.sopInstanceUid));
      return all.sort();
    };
    const have = async (uid: string) => (await studies()).find((s) => s.studyInstanceUid === uid)?.numberOfInstances ?? 0;

    console.log("[A] 許可の前");
    const before = await names();
    check(before.includes("search_studies") && TOOLS.every((n) => !before.includes(n)), "5 ツールが一覧に無い", before);
    for (const n of TOOLS) {
      const r = await call(n, {});
      check(r.isError && /pacs-disabled/.test(r.text), `${n} は pacs-disabled`, r.text);
    }

    console.log("[B] 設定画面で許可");
    const box = page.getByTestId("mcp-allowPacsQuery");
    await script([0]);
    await box.click();
    await page.waitForFunction(() => (document.querySelector('[data-testid="mcp-allowPacsQuery"]') as HTMLInputElement | null)?.checked === true, undefined, { timeout: 10_000 });
    const enableText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-enable.txt"), enableText);
    check(/照会/.test(enableText) && /取り寄せ/.test(enableText), "許可の確認の文面に照会と取り寄せがある", enableText);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOT_DIR, "settings-mcp.png") });
    check((await names()).filter((n) => TOOLS.includes(n)).length === 5, "5 ツールが一覧に出る");

    console.log("[C] 照会");
    const dests = ((await mcp.call("list_dicom_destinations")).json as { destinations: { destination: string; aeTitle: string }[] }).destinations;
    const arc = dests.find((x) => x.aeTitle === ARC.aeTitle)!.destination;
    const qr = dests.find((x) => x.aeTitle === QRSCP.aeTitle)!.destination;
    const mine = (await mcp.call("search_studies", { limit: 50 })).json as { study: string; subject: string; numberOfInstances: number; modalities?: string }[];
    // 手元の札は、la だけが 2 枚なので枚数で引ける
    const la = mine.find((s) => s.numberOfInstances === local("la").instances)!;
    const find = async (args: Record<string, unknown>) => {
      const r = await call("pacs_find_studies", args);
      return { ...r, studies: ((r.json as { studies?: Found[] } | null)?.studies ?? []), truncated: (r.json as { truncated?: boolean } | null)?.truncated };
    };
    const noFilter = await call("pacs_find_studies", { destination: arc });
    const modalityOnly = await call("pacs_find_studies", { destination: arc, modality: "CT" });
    check([noFilter, modalityOnly].every((r) => r.isError && /filter-required/.test(r.text)), "絞り込みなし・モダリティだけは filter-required", [noFilter.text, modalityOnly.text]);
    const patientArg = await call("pacs_find_studies", { destination: arc, patientId: a1.patientId });
    check(patientArg.isError && /phi-disabled/.test(patientArg.text), "患者情報オフでは patientId の指定は通らない", patientArg.text);

    const prior = await find({ destination: arc, study: la.study });
    check(!prior.isError && prior.studies.length === 3, "手元の検査の患者を探す: 3 件（ID を含む別の患者は混ざらない）", prior.text);
    check(prior.studies.map((s) => `${s.modality}:${s.numberOfSeries}:${s.numberOfInstances}`).join() === [a3, a2, a1].map((s) => `${s.modality}:${s.series.length}:${s.instances}`).join(), "新しい順で、モダリティ・シリーズ数・枚数が相手の中身と一致", prior.studies);
    check(prior.studies.every((s) => s.subject === la.subject), "手元の検査と同じ被験者の符号", { local: la.subject, remote: prior.studies.map((s) => s.subject) });
    const [h3, h2, h1] = prior.studies.map((s) => s.pacsStudy);
    const mr = await find({ destination: arc, study: la.study, modality: "MR" });
    check(mr.studies.length === 1 && mr.studies[0].pacsStudy === h3, "モダリティで絞れる", mr.text);
    const range = await find({ destination: arc, study: la.study, studyDateFrom: "20240101", studyDateTo: "20241231" });
    check(range.studies.length === 1 && range.studies[0].pacsStudy === h2, "日付の範囲で絞れる", range.text);
    const dated = await find({ destination: arc, studyDateFrom: "20240101" });
    const others = dated.studies.filter((s) => s.subject !== la.subject);
    check(dated.studies.length === 3 && others.length === 1, "開始日だけの照会: 3 件、うち別の患者 1 件は別の符号", dated.studies);
    const manyRes = await find({ destination: arc, studyDateFrom: "20180101", studyDateTo: "20181231" });
    check(manyRes.studies.length === 50 && manyRes.truncated === true, "55 件は 50 件と truncated", { n: manyRes.studies.length, t: manyRes.truncated });
    const series = (await call("pacs_find_series", { pacsStudy: h2 })).json as { series: { pacsSeries: string; seriesNumber: number; numberOfInstances: number }[] };
    check(series.series.map((s) => `${s.seriesNumber}:${s.numberOfInstances}`).sort().join() === "1:3,2:2", "シリーズの番号と枚数が一致", series);
    const noId = mine.filter((s) => s.study !== la.study);
    const refusals: string[] = [];
    for (const s of noId) {
      const r = await call("pacs_find_studies", { destination: arc, study: s.study });
      refusals.push(r.isError ? r.text : `ok:${(r.json as { studies: unknown[] }).studies.length}`);
    }
    check(refusals.filter((t) => /no-patient-id/.test(t)).length === 1 && refusals.filter((t) => /patient-id-not-searchable/.test(t)).length === 1 && refusals.filter((t) => t === "ok:50").length === 1,
      "患者 ID が空は no-patient-id、* を含む ID は patient-id-not-searchable（普通の ID は通る）", refusals);
    const unknown = await call("pacs_retrieve_submit", { items: [`qs_${"0".repeat(16)}`] });
    const rawUid = await call("pacs_retrieve_submit", { items: [a1.studyUid] });
    const destArg = await call("pacs_retrieve_submit", { items: [h1], destination: arc });
    check(/unknown-handle/.test(unknown.text) && /unknown-handle|bad-arg:items/.test(rawUid.text) && /unknown-arg:destination/.test(destArg.text), "知らない札・生の UID・行き先の引数は拒否", [unknown.text, rawUid.text.replaceAll(a1.studyUid, "<uid>"), destArg.text]);

    console.log("[D] 取り寄せ");
    // 同時に 1 件の関係も見るので、DICOM の書き出し・取り込みも許可しておく
    await script([0]);
    await page.evaluate(() => (window as unknown as { graphyDesktop: { setMcp(x: unknown): Promise<unknown> } }).graphyDesktop.setMcp({ allowDbTransfer: true }));
    const status = async (jobId: string) => (await call("pacs_retrieve_status", { jobId })).json as Job;
    const wait = async (jobId: string) => {
      for (const end = Date.now() + 5 * 60_000; Date.now() < end;) {
        const j = await status(jobId);
        if (!j || !["awaiting-user", "running"].includes(j.state)) return j;
        await sleep(700);
      }
      throw new Error("ジョブが終わりません");
    };
    const submit = async (items: string[]) => {
      const r = await call("pacs_retrieve_submit", { items });
      if (r.isError) throw new Error(`pacs_retrieve_submit: ${r.text}`);
      return r.json as Job;
    };
    await script([-1]);
    const exporting = (await mcp.call("export_dicom_studies", { studies: [la.study] })).json as { jobId: string };
    for (let i = 0; i < 50 && (await shown()).length === 0; i++) await sleep(100);
    const whileExport = await call("pacs_retrieve_submit", { items: [h1] });
    check(whileExport.isError && /busy/.test(whileExport.text) && (await shown()).length === 1, "DICOM の書き出しの確認中は、取り寄せは busy（確認は重ならない）", whileExport.text);
    for (let i = 0; i < 40 && ((await mcp.call("dicom_io_status", { jobId: exporting.jobId })).json as Job).state === "awaiting-user"; i++) await sleep(500);
    const studiesBefore = (await studies()).length;
    await script([1]);
    const declined = await wait((await submit([h1, h2])).jobId);
    await sleep(3000);
    check(declined.state === "declined" && (await studies()).length === studiesBefore && (await have(a1.studyUid)) === 0 && (await have(a2.studyUid)) === 0, "確認で断ると 1 枚も届かない", declined);

    const s1 = series.series.find((s) => s.seriesNumber === 1)!.pacsSeries;
    await script([0]);
    const first = await submit([h1, s1]);
    check(first.state === "awaiting-user" && /^prj_/.test(first.jobId), "すぐ jobId が返る", first);
    const done = await wait(first.jobId);
    check(done.state === "done" && done.items.map((i) => `${i.state}:${i.instancesBefore}:${i.instancesNow}:${i.remoteInstances}`).join() === `complete:0:${a1.instances}:${a1.instances},complete:0:3:3`, "done。前・今・相手の枚数", done);
    const confirmText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-retrieve.txt"), confirmText);
    check(confirmText.includes(a1.patientId) && confirmText.includes(a1.patientName) && confirmText.includes(a1.studyDate) && confirmText.includes(ARC.aeTitle) && /合計: 7 枚/.test(confirmText) && /上書き/.test(confirmText) && /中止できません/.test(confirmText) && !/匿名化/.test(confirmText), "確認の本文に宛先・患者・日付・枚数・注意", confirmText);
    check(JSON.stringify(await sopsInDb(a1.studyUid)) === JSON.stringify([...a1.series[0].sops].sort()), "取り寄せた検査の SOP UID の集合が一致");
    const se1 = a2.series.find((s) => s.number === 1)!;
    check(JSON.stringify(await sopsInDb(a2.studyUid)) === JSON.stringify([...se1.sops].sort()), "取り寄せたシリーズだけが届く（SOP UID の集合が一致）");
    const nowMine = (await mcp.call("search_studies", { limit: 50 })).json as { study: string; subject: string }[];
    check(done.items.every((i) => nowMine.some((s) => s.study === i.study && s.subject === la.subject)), "状況の札は手元の検査の札で、同じ被験者の符号", { done: done.items.map((i) => i.study) });
    const opened = await mcp.call("list_series", { study: done.items[0].study });
    check(!opened.isError, "その札で手元のシリーズを引ける", opened.text);

    console.log("  部分的な失敗");
    const partialH = (await find({ destination: arc, studyDateFrom: "20210606", studyDateTo: "20210606" })).studies[0];
    await script([0]);
    const partial = await wait((await submit([partialH.pacsStudy])).jobId);
    check(partial.state === "incomplete" && partial.items[0].instancesNow === d1.instances - 1 && partial.items[0].remoteInstances === d1.instances && (await have(d1.studyUid)) === d1.instances - 1, "1 枚足りなければ incomplete（成功にしない）", partial);

    console.log("  中止");
    const bigH = (await find({ destination: arc, studyDateFrom: "20190909", studyDateTo: "20190909" })).studies[0];
    const cH = (await find({ destination: arc, studyDateFrom: "20220505", studyDateTo: "20220505" })).studies[0];
    await script([0]);
    const cj = await submit([bigH.pacsStudy, cH.pacsStudy]);
    let got = 0;
    for (const end = Date.now() + 90_000; got < 1 && Date.now() < end; await sleep(100)) got = await have(big.studyUid);
    const busyIo = await mcp.call("import_dicom_folder");
    const second = await call("pacs_retrieve_submit", { items: [cH.pacsStudy] });
    const cancelled = await call("pacs_retrieve_cancel", { jobId: cj.jobId });
    check(got >= 1 && got < big.instances, "中止の時点で、1 件目は取り寄せ中", { got });
    check(second.isError && /busy/.test(second.text), "実行中の 2 件目は busy", second.text);
    check(busyIo.isError && /busy/.test(busyIo.text), "取り寄せの実行中は、DICOM の取り込みも busy", busyIo.text);
    check(!cancelled.isError, "中止を受け付ける", cancelled.text);
    const cdone = await wait(cj.jobId);
    await sleep(3000);
    check(cdone.state === "cancelled" && cdone.items[1].state === "not-started" && (await have(c1.studyUid)) === 0, "残りの件は始まらない", cdone);
    check(cdone.items[0].state === "complete" && (await have(big.studyUid)) === big.instances, "取り寄せ中の 1 件は最後まで進む", cdone.items[0]);

    console.log("[E] 受信時の匿名化");
    check((await receiveAnonymize(true)).ok, "匿名化を有効にした（UID は保たない）");
    const uidsBefore = new Set((await studies()).map((s) => s.studyInstanceUid));
    await script([0]);
    const anon = await wait((await submit([cH.pacsStudy])).jobId);
    const anonText = (await shown()).join("\n");
    fs.writeFileSync(path.join(SHOT_DIR, "confirm-retrieve-anonymize.txt"), anonText);
    const added = (await studies()).filter((s) => !uidsBefore.has(s.studyInstanceUid));
    console.log(`  実際: 増えた検査 ${added.length} 件・枚数 ${added.map((s) => s.numberOfInstances)}・患者 ID の先頭 ${added.map((s) => s.patientId.slice(0, 5))}・元の UID の枚数 ${await have(c1.studyUid)}`);
    check(added.length === 1 && added[0].numberOfInstances === c1.instances && added[0].studyInstanceUid !== c1.studyUid && added[0].patientId.startsWith("ANON-") && (await have(c1.studyUid)) === 0, "匿名化して別の UID で届く（元の UID では数えられない）", added);
    check(anon.state === "unverified" && anon.items[0].reason === "receive-anonymize" && anon.items[0].study === undefined, "状況は unverified（receive-anonymize）で、失敗にも成功にもしない", anon);
    check(/受信時の匿名化が有効です/.test(anonText), "確認の本文に匿名化の注意", anonText);

    check((await receiveAnonymize(true, ["RetainUIDs"])).ok, "匿名化（UID を保つ）");
    const bH = others[0].pacsStudy;
    await script([0]);
    const retain = await wait((await submit([bH])).jobId);
    const bLocal = (await studies()).find((s) => s.studyInstanceUid === b1.studyUid);
    check(retain.state === "done" && retain.items[0].instancesNow === b1.instances && !!bLocal && bLocal.patientId.startsWith("ANON-"), "UID を保つプロファイルでは枚数で complete", { retain, bLocal });
    check((await receiveAnonymize(false)).ok, "匿名化をオフに戻した");

    console.log("[F] 枚数を返さない相手・止まった相手");
    const q = await find({ destination: qr, study: la.study });
    check(q.studies.length === 3 && q.studies.every((s) => s.numberOfInstances === null && s.numberOfSeries === null && s.modality === null), "dcmqrscp: 枚数・モダリティは null（0 にしない）", q.studies);
    console.log(`  参考: dcmqrscp はモダリティの絞り込みを無視する → ${(await find({ destination: qr, study: la.study, modality: "MR" })).studies.length} 件`);
    const mixed = await call("pacs_retrieve_submit", { items: [h3, q.studies[0].pacsStudy] });
    check(mixed.isError && /mixed-destinations/.test(mixed.text), "宛先の混ざった items は拒否", mixed.text);
    await script([0]);
    const uq = await wait((await submit([q.studies[0].pacsStudy])).jobId);
    check(uq.state === "unverified" && uq.items[0].reason === "count-unknown" && uq.items[0].remoteInstances === null && uq.items[0].instancesNow === a3.instances && (await have(a3.studyUid)) === a3.instances, "枚数の分からない取り寄せは unverified", uq);
    check(/枚数不明/.test((await shown()).join("\n")), "確認の本文は「枚数不明」");
    await stopQrscp();
    const dead = await call("pacs_find_studies", { destination: qr, study: la.study });
    check(dead.isError && /query-failed/.test(dead.text), "相手を止めると query-failed", dead.text);
    await script([0]);
    const deadJob = await wait((await submit([q.studies[1].pacsStudy])).jobId);
    check(deadJob.state === "failed" && deadJob.error === "retrieve-failed", "止まった相手の取り寄せは failed", deadJob);

    console.log("[G] 患者情報オン");
    await script([0]);
    const on = await page.evaluate(() => (window as unknown as { graphyDesktop: { setMcp(x: unknown): Promise<{ ok: boolean }> } }).graphyDesktop.setMcp({ includePhi: true }));
    check(on.ok, "患者情報を返す設定にできる");
    const echoedLocal = await mcp.call("search_studies", { limit: 5 });
    check(echoedLocal.text.includes(a1.patientId), "対照: 手元の一覧には患者 ID が出る");
    const star = [await call("pacs_find_studies", { destination: arc, patientId: "*" }), await call("pacs_find_studies", { destination: arc, patientName: "**" })];
    check(star.every((r) => r.isError && /bad-arg/.test(r.text)), "* だけの指定は拒否", star.map((r) => r.text));
    const byId = await find({ destination: arc, patientId: c1.patientId });
    const byName = await find({ destination: arc, patientName: "CHARLIE" });
    check(byId.studies.length === 1 && byName.studies.length === 1 && byId.studies[0].pacsStudy === byName.studies[0].pacsStudy, "患者 ID・氏名で照会できる", [byId.text, byName.text]);
    check(/^qs_[0-9a-f]{16}$/.test(byId.studies[0].pacsStudy) && Object.keys(byId.studies[0]).join() === "pacsStudy,subject,modality,numberOfSeries,numberOfInstances", "患者情報オンでも、項目は同じで札は生の UID でない", byId.studies[0]);
    await call("pacs_find_series", { pacsStudy: byId.studies[0].pacsStudy });
    const queryReplies = replies.length;
    await script([0]);
    const phiJob = await wait((await submit([byId.studies[0].pacsStudy])).jobId);
    phiStatus.push(...replies.splice(queryReplies));
    check(phiJob.state === "done" && phiJob.items[0].study === c1.studyUid, "患者情報オンの状況の手元の札は、ほかの手元のツールと同じ生の UID", phiJob);

    console.log("[H] 漏れの照合");
    await sleep(1000);
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const remote = await api<Record<string, unknown>[]>("/api/dicom/qr/find-studies", { method: "POST", body: JSON.stringify({ host: ARC.host, port: ARC.port, calledAet: ARC.aeTitle, tls: false, matchKeys: { PatientID: a1.patientId } }) });
    const rest = JSON.stringify(remote);
    check([a1.patientId, a1.patientName, a1.studyDate, a1.description, a1.accession, a1.studyUid, a1.birthDate].every((v) => rest.includes(v)), "対照: 照合する値が相手の照会の応答に実在する");
    const values = [...new Set(truth.pacs.flatMap((s) => [s.patientId, s.patientName, s.studyDate, s.description, s.accession]))];
    const uids = truth.pacs.flatMap((s) => [s.studyUid, ...s.series.flatMap((x) => [x.seriesUid, ...x.sops])]);
    const forbidden = [...values, a1.birthDate, "QRPID", "QRTEST", "QRDESC", "QRSERIES", "QRACC", ARC.host, QRSCP.host, String(ARC.port), String(QRSCP.port), ...uids];
    const hits = (hay: string) => forbidden.filter((v) => hay.includes(v)).slice(0, 5);
    const all = replies.join("\n");
    check(replies.length > 30 && all.includes("pacsStudy") && hits(all).length === 0, `PACS のツールの応答 ${replies.length} 件（患者情報オン・オフ）に、相手の値・UID・host・port が 0 件`, hits(all));
    const st = phiStatus.join("\n");
    const phiForbidden = forbidden.filter((v) => v !== c1.studyUid && st.includes(v));
    check(st.includes(c1.studyUid) && phiForbidden.length === 0, "患者情報オンの取り寄せの応答に出るのは、手元の検査の UID だけ", phiForbidden.slice(0, 5));
    const pacsAudit = audit.split("\n").filter((l) => /"tool":"pacs_|"event":"pacs-retrieve"/.test(l));
    check(pacsAudit.length > 20 && hits(pacsAudit.join("\n").replace(/"(ts|time|at)":"[^"]*"/g, "")).length === 0, "監査の PACS の行に、相手の値・UID・host・port が 0 件", hits(pacsAudit.join("\n")));
    check(hits(mcp.stderr).length === 0, "中継の stderr に 0 件", hits(mcp.stderr));
    const rows = pacsAudit.map((l) => JSON.parse(l) as { event: string; tool?: string; outcome: string; destination?: string; count?: number });
    const sig = rows.filter((r) => r.event === "pacs-retrieve").map((r) => `${r.destination}:${r.outcome}:${r.count}`);
    check(sig.includes(`${ARC.aeTitle}:declined:0`) && sig.includes(`${ARC.aeTitle}:done:7`) && sig.includes(`${ARC.aeTitle}:incomplete:${d1.instances - 1}`) && sig.includes(`${ARC.aeTitle}:cancelled:${big.instances}`), "監査に宛先・結果・増えた枚数", sig);
    check(rows.some((r) => r.tool === "pacs_find_studies" && r.outcome === "ok" && r.destination === ARC.aeTitle) && rows.some((r) => r.tool === "pacs_find_studies" && r.destination === QRSCP.aeTitle && r.outcome !== "ok"), "監査の照会（成功・失敗）に宛先の AE 名", rows.filter((r) => r.tool === "pacs_find_studies").slice(-4));

    if (process.env.REAL_DIALOG_SHOT === "1") {
      console.log("[I] 本物の確認ダイアログ");
      await d.app.evaluate(({ dialog }) => {
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = (globalThis as unknown as { __real: unknown }).__real;
      });
      await page.keyboard.press("Escape");
      for (const [anonymize, shot] of [[false, "dialog-retrieve"], [true, "dialog-retrieve-anonymize"]] as const) {
        await receiveAnonymize(anonymize);
        const items = (await find({ destination: arc, study: await call("search_studies", { limit: 1, patientId: a1.patientId }).then((r) => (r.json as { study: string }[])[0].study) })).studies.map((s) => s.pacsStudy);
        const job = await submit(items);
        await sleep(2500);
        shootRoot(path.join(SHOT_DIR, `${shot}.png`));
        const ids = execFileSync("xdotool", ["search", "--onlyvisible", "--name", "外部 AI クライアントの操作の確認"], { encoding: "utf8" }).trim().split("\n");
        execFileSync("xdotool", ["windowfocus", "--sync", ids[0]]);
        execFileSync("xdotool", ["key", "Escape"]);
        const end = await wait(job.jobId);
        check(end.state === "declined", `${shot}: 本物のダイアログを Esc で閉じると declined`, end);
      }
      await receiveAnonymize(false);
    } else {
      unmet.push("本物の確認ダイアログの撮影（REAL_DIALOG_SHOT=1 のときだけ）");
    }

    console.log("[N] 受信が動いていないとき");
    mcp.close();
    mcp = null;
    await d.stop();
    process.env.GRAPHY_DICOM_SCP_ENABLED = "false";
    off = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`, "--force-device-scale-factor=1"] });
    await off.start();
    // 前の起動で患者情報オンにしたままなので、そのまま使う
    const app2 = await attach(off, userData, []);
    mcp = app2.mcp;
    check((await app2.api<{ running: boolean }>("/api/dicom/scp")).running === false, "対照: 受信は動いていない");
    const dests2 = ((await mcp.call("list_dicom_destinations")).json as { destinations: { destination: string; aeTitle: string }[] }).destinations;
    const found2 = (await app2.call("pacs_find_studies", { destination: dests2[0].destination, patientId: c1.patientId })).json as { studies: Found[] };
    await app2.script([0]);
    const nr = await app2.call("pacs_retrieve_submit", { items: [found2.studies[0].pacsStudy] });
    check(nr.isError && /not-receiving/.test(nr.text) && (await app2.shown()).length === 0, "確認を出さずに not-receiving", nr.text);
  } catch (e) {
    failures.push(`例外: ${String(e)}`);
    console.error(e);
  } finally {
    mcp?.close();
    await off?.stop();
    await d.stop().catch(() => undefined);
    await stopQrscp();
    compose("down", "-v");
  }
  console.log(`\n=== ${passed} 件合格 / ${failures.length} 件失敗 / 未達 ${unmet.length} 件 ===`);
  for (const f of failures) console.log(`  - ${f}`);
  for (const u of unmet) console.log(`  (未達) ${u}`);
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
