/*
 * MR 再構成プラグイン（id `vis-mr-recon`）の AI ツールを、MCP 経由で実アプリ（Electron＋実 backend）から呼んで確かめる。
 * 実際の中継（desktop/mcpCli.js、stdio）から呼び、2D 窓でプラグインのコードが動く。確認ダイアログは dialog.showMessageBox のスタブ。
 *
 * 実行:  cd automator && MR_RECON_PLUGIN_DIR=<プラグインの作業コピー（ビルド済み）> MR_RECON_BART=<bart の実行ファイル> MR_RECON_PY=<pydicom の入った python> \
 *          GRAPHY_AUTOMATOR_HTTP_PORT=18830 GRAPHY_AUTOMATOR_SCP_PORT=18831 GRAPHY_AUTOMATOR_VITE_PORT=18833 timeout 1500 npx tsx src/spike/mrReconMcpCheck.ts
 *
 *   1. 既定（公開していない）: ツールが一覧に出ない。公開しても、編集の許可が無ければ出ない（7 つとも JAR のジョブを呼ぶ＝データを変更するツール）。
 *   2. 事前チェック: 実行の確認で［取り消す］→ declined。承認 → BART の版が返り、場所は返らない。
 *   3. 撮像シミュレーション: 返った NRMSE が、同じ手順を BART で直接実行した値と一致する。保管庫は変わらない。
 *   4. 再構成: 入力の誤り（無いファイル）は何も取り込まない。本体の取り込みの確認で「やめる」→ 増えない。「取り込む」→ 1 シリーズ増え、返った UID が保管庫にある。
 *   5. 監査ログ・stderr に患者 ID が 0 件。
 * 前提: backend jar（今のビルド）・frontend の依存・desktop/mcp/run.cjs（frontend で npm run build:mcp）。入力は合成データ（患者情報なし）。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resetDb } from "../backend/dbReset.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";
import { dismissUpdateNoticeWhenShown, runBart, wslTarget } from "./mrReconBart.js";
import { McpStdio } from "./mcpStdioClient.js";

const PLUGIN_ID = "vis-mr-recon";
const T = `plugin__${PLUGIN_ID}__`;
const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mr-recon-mcp");
const SRC_DIR = process.env.MR_RECON_PLUGIN_DIR ?? "";
const BART = process.env.MR_RECON_BART ?? "";
const PY = process.env.MR_RECON_PY ?? (process.platform === "win32" ? "python" : "python3");
const PATIENT_ID = "MRRECON-MCP-7731";
const { check, summary } = createChecker();
const TOOL_NAMES = ["mr_recon_preflight", "mr_recon_image", "mr_recon_t1", "mr_recon_t1_cardiac", "mr_recon_r2s_b0", "mr_recon_simulate", "mr_recon_read_sequence_file"];

function bart(cwd: string, ...args: string[]): string {
  return runBart(BART, cwd, args);
}

function installPlugin(): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(SRC_DIR, name), path.join(dst, name));
  fs.copyFileSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"), path.join(dst, "mr-recon.jar"));
}

/** 同じ設定を BART で直接実行したときの NRMSE（プラグインと同じ手順。89 本が基準、34 本を比べる）。 */
function directNrmse(dir: string): number {
  for (const sp of ["89", "34"]) {
    bart(dir, "traj", "-r", "-G", "-x", "128", "-y", sp, `tf${sp}`);
    bart(dir, "scale", "0.5", `tf${sp}`, `t${sp}`);
    bart(dir, "phantom", "-k", "-s", "4", "-t", `t${sp}`, `k${sp}`);
    bart(dir, "nlinv", "-x", "64:64:1", "-t", `t${sp}`, `k${sp}`, `x${sp}`, `s${sp}`);
    bart(dir, "fmac", `x${sp}`, `s${sp}`, `c${sp}`);
    bart(dir, "rss", "8", `c${sp}`, `r${sp}`);
  }
  const out = bart(dir, "nrmse", "-s", "r89", "r34").trim().split("\n").pop() ?? "";
  return Number(out);
}

async function main(): Promise<number> {
  if (!SRC_DIR || !fs.existsSync(path.join(SRC_DIR, "ui.js")) || !fs.existsSync(path.join(SRC_DIR, "backend", "target", "mr-recon.jar"))) {
    console.log("【未達】MR_RECON_PLUGIN_DIR に、ビルド済みのプラグイン（ui.js と backend/target/mr-recon.jar）がありません。");
    return 2;
  }
  if (!BART || !fs.existsSync(BART)) {
    console.log("【未達】MR_RECON_BART に bart の実行ファイルがありません。");
    return 2;
  }
  if (!fs.existsSync(path.join(AUTOMATOR_ROOT, "..", "desktop", "mcp", "run.cjs"))) {
    console.log("【未達】desktop/mcp/run.cjs がありません（frontend で npm run build:mcp）。");
    return 2;
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "mr-recon-mcp-"));
  // 2D 窓を開くための合成の DICOM（プラグインのツールは 2D 窓で動く）
  const made = spawnSync(PY, ["-I", path.join(AUTOMATOR_ROOT, "scripts", "make-dwi-phantom.py"), path.join(work, "dwi"), "--patient-id", "PH-VIEWER"], { encoding: "utf8" });
  if (made.status !== 0) {
    console.log(`【未達】合成の DICOM を作れません（MR_RECON_PY=${PY}）: ${made.stderr}`);
    return 2;
  }
  bart(work, "traj", "-r", "-x", "128", "-y", "65", "trj");
  bart(work, "phantom", "-k", "-s", "4", "-t", "trj", "ksp");
  const expected = directNrmse(work);
  installPlugin();

  const userData = path.join(OUT_DIR, "userdata");
  fs.mkdirSync(userData, { recursive: true });
  const prefsFile = path.join(userData, "mcp.json");
  const writePrefs = (p: { edit: boolean; plugins: string[] }) =>
    fs.writeFileSync(prefsFile, JSON.stringify({ enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: true, allowViewerEdit: p.edit, pluginTools: p.plugins }));
  writePrefs({ edit: false, plugins: [] });

  // BART は PATH から見つけさせる（設定のファイルは使わない。前回の設定が残っていても影響しないよう消す）。
  // Windows の BART は WSL の中にある。WSLENV で BART_TOOLBOX_PATH を WSL の中へ渡して見つけさせる。
  const wsl = wslTarget(BART);
  if (wsl) {
    process.env.BART_TOOLBOX_PATH = path.posix.dirname(wsl.path);
    process.env.WSLENV = [process.env.WSLENV, "BART_TOOLBOX_PATH"].filter(Boolean).join(":");
  } else {
    process.env.PATH = `${path.dirname(BART)}${path.delimiter}${process.env.PATH ?? ""}`;
  }
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  let mcp: McpStdio | null = null;
  try {
    await d.start();
    const base = `http://127.0.0.1:${d.ports.http}`;
    await resetDb(d.ports.http);
    await importPaths(d.ports.http, [path.join(work, "dwi")]);
    const seriesUids = async (): Promise<string[]> => {
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[];
      const out: string[] = [];
      for (const s of studies) {
        const series = (await (await fetch(`${base}/api/studies/${s.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string }[];
        out.push(...series.map((x) => x.seriesInstanceUid));
      }
      return out;
    };
    const plugins = (await (await fetch(`${base}/api/plugins`)).json()) as { id: string }[];
    check(plugins.some((p) => p.id === PLUGIN_ID), "backend がプラグインを読み込んでいる", plugins.map((p) => p.id));

    const mainPage = d.page;
    await dismissUpdateNoticeWhenShown(mainPage);
    await mainPage.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await mainPage.waitForTimeout(2000);
    await mainPage.evaluate("localStorage.setItem('graphy.locale', 'ja')");
    await openFirstSeriesInViewer(mainPage, createStepRecorder());
    const viewer = await d.waitForNewPage(
      () => mainPage.getByTestId("viewer2d-toolbar-button").click(),
      (url) => url.includes("2dviewer"),
    );
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(2500);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "受け口が待ち受けている");

    await d.app.evaluate(({ dialog }) => {
      const st = { log: [] as { title: string; message: string; detail: string }[], mode: "accept" };
      (globalThis as unknown as { __dlg: unknown }).__dlg = st;
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
        const o = (a.length > 1 ? a[1] : a[0]) as { title: string; message: string; detail: string; buttons: string[]; cancelId?: number };
        st.log.push({ title: o.title, message: o.message, detail: o.detail });
        return { response: st.mode === "accept" ? 0 : (o.cancelId ?? o.buttons.length - 1), checkboxChecked: false };
      };
    });
    type Dlg = { log: { title: string; message: string; detail: string }[]; mode: string };
    const dlg = (): Promise<Dlg> => d.app.evaluate(() => (globalThis as unknown as { __dlg: Dlg }).__dlg);
    const setMode = (mode: string) => d.app.evaluate((_a, m) => { (globalThis as unknown as { __dlg: Dlg }).__dlg.mode = m; }, mode);
    const asks = async () => (await dlg()).log.filter((x) => /データを変更します/.test(x.message));
    const setMcp = (patch: Record<string, unknown>) =>
      mainPage.evaluate((p) => (window as unknown as { graphyDesktop: { setMcp: (x: unknown) => Promise<{ ok: boolean; error?: string }> } }).graphyDesktop.setMcp(p), patch);

    mcp = McpStdio.fromRepo(endpoint, "mr-recon-check-client");
    await mcp.init();
    const names = async () => (((await mcp!.request("tools/list")).result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name).filter((n) => n.startsWith("plugin__"));

    console.log("\n[1] 公開と編集の許可");
    check((await names()).length === 0, "既定ではプラグインのツールが一覧に出ない");
    const direct = await mcp.call(`${T}mr_recon_preflight`, {});
    check(direct.isError && /unknown-tool/.test(direct.text), "公開していなければ、名前を直接呼んでも unknown-tool", direct.text);
    const exposed = await setMcp({ pluginTools: [PLUGIN_ID] });
    check(exposed.ok, "環境設定（IPC）で公開できる", exposed);
    const expose = (await dlg()).log.filter((x) => /ツールを公開します/.test(x.message)).at(-1);
    check(TOOL_NAMES.every((n) => (expose?.detail ?? "").includes(`${n}（データを変更。実行のたびに確認）`)), "公開の確認に、7 つのツールが「データを変更。実行のたびに確認」と出る", expose?.detail);
    check((await names()).length === 0, "編集の許可が無ければ、公開してもツールは出ない", await names());
    const noEdit = await mcp.call(`${T}mr_recon_preflight`, {});
    check(noEdit.isError && /edit-disabled/.test(noEdit.text), "編集の許可が無ければ edit-disabled", noEdit.text);
    writePrefs({ edit: true, plugins: [PLUGIN_ID] });
    const listed = await names();
    check(TOOL_NAMES.every((n) => listed.includes(`${T}${n}`)) && listed.length === TOOL_NAMES.length, "編集の許可をオンにすると 7 つのツールが出る（本体の宣言の検査で 1 つも外されていない）", listed);

    console.log("\n[2] 事前チェック");
    await setMode("decline");
    const a0 = (await asks()).length;
    const preNo = await mcp.call(`${T}mr_recon_preflight`, {});
    check(preNo.isError && /declined/.test(preNo.text), "実行の確認で［取り消す］→ declined", preNo.text);
    await setMode("accept");
    const pre = await mcp.call(`${T}mr_recon_preflight`, {});
    check(!pre.isError, "承認で事前チェックが通る", pre.text);
    const preData = (pre.json as { untrusted?: boolean; source?: string; data?: { ok?: boolean; version?: string } } | null) ?? null;
    check(preData?.untrusted === true && preData?.source === `plugin:${PLUGIN_ID}`, "結果に untrusted と source が付く", preData);
    check(preData?.data?.ok === true && /^v1\./.test(preData?.data?.version ?? ""), `BART の版が返る（${preData?.data?.version}）`, preData?.data);
    const where = [path.dirname(BART), ...(wsl ? [path.posix.dirname(wsl.path), "wsl.localhost"] : [])];
    check(!where.some((w) => pre.text.includes(w) || pre.text.includes(JSON.stringify(w).slice(1, -1))), "BART の場所（フォルダ）は返らない");
    const a1 = (await asks()).slice(a0);
    check(a1.length === 2 && /mr-recon-check-client/.test(a1[1].message) && /mr_recon_preflight/.test(a1[1].message), "実行のたびに確認が出る（クライアント名・ツール名）", a1.map((x) => x.message));

    console.log("\n[3] 撮像シミュレーション（BART を直接実行した値と突き合わせ）");
    const before = await seriesUids();
    const sim = await mcp.call(`${T}mr_recon_simulate`, { phantom: "shepp-logan", coils: 4, size: 64, trajectory: "radial-golden", referenceSpokes: 89, spokes: 34 });
    check(!sim.isError, "シミュレーションが通る", sim.text.slice(0, 400));
    const simData = (sim.json as { data?: { ok?: boolean; nrmse?: number; width?: number } } | null)?.data;
    check(simData?.ok === true && simData.width === 64, "ok と画像の大きさ（64）が返る", simData);
    check(Number.isFinite(expected) && expected > 0 && Math.abs((simData?.nrmse ?? NaN) - expected) < 1e-5, `NRMSE が、同じ手順を BART で直接実行した値と一致する（ツール ${simData?.nrmse}、直接 ${expected}）`);
    check((await seriesUids()).length === before.length, "シミュレーションは保管庫を変えない");
    const badSim = await mcp.call(`${T}mr_recon_simulate`, { phantom: "shepp-logan", coils: 4, size: 64, trajectory: "spiral", referenceSpokes: 89, spokes: 34 });
    const badSimOk = (badSim.json as { data?: { ok?: boolean } } | null)?.data?.ok;
    check(badSim.isError || badSimOk === false, "正しくない軌跡の種類は失敗を返す", badSim.text.slice(0, 200));

    console.log("\n[3b] シーケンスファイルを読む（画面に出る値・別のツールの値と突き合わせ）");
    const seqDir = path.join(SRC_DIR, "backend", "src", "test", "resources", "seqref");
    const seqFile = path.join(work, "名前に 空白.seq");
    fs.copyFileSync(path.join(seqDir, "v15_gre.seq"), seqFile);
    const seqRef: Record<string, number[]> = {};
    for (const line of fs.readFileSync(path.join(seqDir, "v15_gre.ref.txt"), "utf8").split("\n")) {
      const tok = line.trim().split(/\s+/);
      if (tok.length > 1 && tok[0] !== "tool") seqRef[tok[0]] = tok.slice(1).map(Number);
    }
    const seq = await mcp.call(`${T}mr_recon_read_sequence_file`, { path: seqFile });
    check(!seq.isError, "シーケンスファイルの要約が返る", seq.text.slice(0, 300));
    type SeqData = { ok?: boolean; version?: string; signature?: string; totalBlocks?: number; code?: string; line?: number; summary?: { durationS: number; excitations: number; readouts: number; samples: number; trMinMs: number; trMaxMs: number; kMaxPerM: number; firstFlipDeg: number } };
    const seqData = (seq.json as { data?: SeqData } | null)?.data;
    const exc = seqRef.tExcitation;
    let kmaxRef = 0;
    for (let i = 0; i < seqRef.kx.length; i++) kmaxRef = Math.max(kmaxRef, Math.hypot(seqRef.kx[i], seqRef.ky[i], seqRef.kz[i]));
    check(seqData?.ok === true && seqData.version === "1.5.0" && seqData.signature === "match" && seqData.totalBlocks === 30, "版 1.5.0・署名の一致・ブロック数 30 が返る", seqData);
    const sm = seqData?.summary;
    check(!!sm && sm.excitations === exc.length && sm.readouts === exc.length && sm.samples === seqRef.kx.length, `励起 ${exc.length}・データ収集 ${exc.length}・標本点 ${seqRef.kx.length} が、別のツールの値と同じ`, sm);
    const trRef = ((exc[exc.length - 1] - exc[0]) / (exc.length - 1)) * 1000;
    check(!!sm && Math.abs(sm.durationS - seqRef.durationS[0]) < 1e-9 && Math.abs(sm.trMinMs - trRef) < 1e-6 && Math.abs(sm.trMaxMs - trRef) < 1e-6, `全体の長さ（${sm?.durationS} s）と励起の間隔（${sm?.trMinMs} ms）が、別のツールの値と同じ`);
    check(!!sm && Math.abs(sm.kMaxPerM - kmaxRef) < 1e-3 * kmaxRef && Math.abs(sm.firstFlipDeg - 15) < 0.01, `k 空間の広がり（${sm?.kMaxPerM} 1/m、別のツール ${kmaxRef}）とフリップ角（${sm?.firstFlipDeg}°）`);
    check(!seq.text.includes(work) && !seq.text.includes("空白") && !/"timeline"|"kx"|"gx"/.test(seq.text), "ファイルの場所・名前・波形は返らない");
    check((await seriesUids()).length === before.length, "シーケンスファイルを読んでも保管庫は変わらない");
    const brokenSeq = path.join(work, "broken.seq");
    fs.writeFileSync(brokenSeq, fs.readFileSync(seqFile, "utf8").replace("minor 5", "minor 3"));
    const bad1 = (await mcp.call(`${T}mr_recon_read_sequence_file`, { path: brokenSeq })).json as { data?: SeqData } | null;
    check(bad1?.data?.ok === false && bad1.data.code === "seqErrVersion" && (bad1.data.line ?? 0) > 0, "対応していない版（1.3）は、決まった理由（seqErrVersion）と行の番号で失敗を返す", bad1?.data);
    const bad2 = await mcp.call(`${T}mr_recon_read_sequence_file`, { path: path.join(work, "no-such.seq") });
    const bad2Data = (bad2.json as { data?: SeqData } | null)?.data;
    check(bad2Data?.ok === false && bad2Data.code === "seqErrNotFound" && !bad2.text.includes(work), "無いファイルは seqErrNotFound を返し、場所を返さない", bad2.text.slice(0, 200));
    const bad3 = await mcp.call(`${T}mr_recon_read_sequence_file`, {});
    check(bad3.isError || (bad3.json as { data?: SeqData } | null)?.data?.ok === false, "場所を渡さなければ失敗を返す", bad3.text.slice(0, 200));
    await setMode("decline");
    const seqNo = await mcp.call(`${T}mr_recon_read_sequence_file`, { path: seqFile });
    check(seqNo.isError && /declined/.test(seqNo.text), "実行の確認で［取り消す］→ declined", seqNo.text);
    await setMode("accept");

    console.log("\n[4] 再構成と取り込み");
    const reconArgs = { kspPath: path.join(work, "ksp.hdr"), trajectory: "file", trajectoryPath: path.join(work, "trj.hdr"), fovMm: 220, sliceMm: 5, patientId: PATIENT_ID };
    const missing = await mcp.call(`${T}mr_recon_image`, { ...reconArgs, kspPath: path.join(work, "no-such.hdr") });
    const missingOk = (missing.json as { data?: { ok?: boolean } } | null)?.data?.ok;
    check((missing.isError || missingOk === false) && (await seriesUids()).length === before.length, "無いファイルを指すと失敗を返し、何も取り込まない", missing.text.slice(0, 200));

    const consent = viewer.getByTestId("plugin-nifti-consent");
    const callNo = mcp.call(`${T}mr_recon_image`, reconArgs);
    await consent.waitFor({ state: "visible", timeout: 120_000 });
    await viewer.screenshot({ path: path.join(OUT_DIR, "01-consent.png") });
    await viewer.getByTestId("plugin-nifti-consent-cancel").click();
    const no = await callNo;
    const noOk = (no.json as { data?: { ok?: boolean; stage?: string } } | null)?.data;
    check(noOk?.ok === false && (await seriesUids()).length === before.length, "本体の取り込みの確認で「やめる」→ ok:false で、シリーズは増えない", no.text.slice(0, 300));

    const callYes = mcp.call(`${T}mr_recon_image`, reconArgs);
    await consent.waitFor({ state: "visible", timeout: 120_000 });
    await viewer.getByTestId("plugin-nifti-consent-ok").click();
    const yes = await callYes;
    check(!yes.isError, "「取り込む」で再構成のツールが成功する", yes.text.slice(0, 600));
    const yesData = (yes.json as { data?: { ok?: boolean; maps?: { key: string; seriesInstanceUid?: string; width?: number; height?: number }[] } } | null)?.data;
    const after = await seriesUids();
    const added = after.filter((u) => !before.includes(u));
    check(added.length === 1, `保管庫のシリーズが 1 つ増える（${before.length} → ${after.length}）`);
    const map = yesData?.maps?.[0];
    // 本体は、外部 AI クライアントへ返す UID を伏せ字（ui_…）に置き換える（患者情報を含めない設定）。
    check(yesData?.ok === true && map?.key === "magnitude" && /^ui_[0-9a-f]+$/.test(map.seriesInstanceUid ?? ""), "結果のシリーズ UID は伏せ字で返る", yesData);
    check(added.length === 1 && !yes.text.includes(added[0]), "保管庫に増えたシリーズの実際の UID は、結果に含まれない");
    const addedDesc = await (async () => {
      const studies = (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string; patientId?: string }[];
      for (const st of studies) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        const hit = series.find((x) => x.seriesInstanceUid === added[0]);
        if (hit) return { desc: hit.seriesDescription ?? "", patientId: st.patientId ?? "" };
      }
      return { desc: "", patientId: "" };
    })();
    check(/MR recon \(BART NLINV\)/.test(addedDesc.desc) && addedDesc.patientId === PATIENT_ID, `増えたシリーズは、このツールが入れたもの（説明「${addedDesc.desc}」、患者 ID が引数と一致）`, addedDesc);
    check(map?.width === 128 && map?.height === 128, "画像の大きさ 128×128 が返る", map);
    check(yes.text.length < 4096 && !/dataB64/.test(yes.text), `結果は数値だけ（${yes.text.length} 文字。画素は返さない）`);
    await viewer.screenshot({ path: path.join(OUT_DIR, "02-after-import.png") });

    console.log("\n[4b] 心臓の T1（心電の記録と窓で励起を選ぶ）");
    const maker = path.join(SRC_DIR, "tools", "make_cardiac_phantom.py");
    const cardiac = path.join(work, "cardiac");
    const madeCardiac = fs.existsSync(maker) ? spawnSync(PY, ["-I", maker, BART, cardiac], { encoding: "utf8" }) : null;
    if (!madeCardiac || madeCardiac.status !== 0) {
      check(false, `【未達】拍動する合成データを作れないので、心臓の T1 のツールを通していません: ${madeCardiac?.stderr ?? "スクリプトなし"}`);
    } else {
      const truth = JSON.parse(fs.readFileSync(path.join(cardiac, "truth.json"), "utf8")) as { spokes: number; reps: number; trMs: number; flipDeg: number; tdMs: number };
      // 窓に入る励起の数は、記録の値を別に数える。
      const raw = fs.readFileSync(path.join(cardiac, "pmu.cfl"));
      const pmu = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
      let expectedSelected = 0;
      for (let i = 0; i < pmu.length; i += 2) if (pmu[i] >= 350 && pmu[i] <= 790) expectedSelected++;
      const cardiacArgs = { kspPath: path.join(cardiac, "ksp.hdr"), ecgPath: path.join(cardiac, "pmu.hdr"), windowMs: "350-790", fovSliceMm: "256x6", patientId: PATIENT_ID, trMs: truth.trMs, flipDeg: truth.flipDeg, tdMs: truth.tdMs };
      const beforeCardiac = await seriesUids();
      for (const [label, bad] of [["窓の書式が違う（350）", { ...cardiacArgs, windowMs: "350" }], ["開始 ≥ 終了（790-350）", { ...cardiacArgs, windowMs: "790-350" }]] as [string, Record<string, unknown>][]) {
        const r = await mcp.call(`${T}mr_recon_t1_cardiac`, bad);
        const data = (r.json as { data?: { ok?: boolean; code?: string } } | null)?.data;
        check(data?.ok === false && data?.code === "invalidInput" && (await seriesUids()).length === beforeCardiac.length, `${label} → invalidInput で、何も取り込まない`, r.text.slice(0, 300));
      }
      // 心電の記録でないファイル（k 空間）を渡すと、再構成の入力の段で断られる。
      const wrong = await mcp.call(`${T}mr_recon_t1_cardiac`, { ...cardiacArgs, ecgPath: path.join(cardiac, "ksp.hdr") }, 900_000);
      const wrongData = (wrong.json as { data?: { ok?: boolean; code?: string; stage?: string } } | null)?.data;
      check(wrongData?.ok === false && wrongData?.code === "failed" && wrongData?.stage === "input" && (await seriesUids()).length === beforeCardiac.length, "心電の記録でないファイル → failed（input の段）で、何も取り込まない", wrong.text.slice(0, 300));
      const callCardiac = mcp.call(`${T}mr_recon_t1_cardiac`, cardiacArgs, 900_000);
      await consent.waitFor({ state: "visible", timeout: 900_000 });
      await viewer.screenshot({ path: path.join(OUT_DIR, "03-cardiac-consent.png") });
      await viewer.getByTestId("plugin-nifti-consent-ok").click();
      const done = await callCardiac;
      check(!done.isError, "心臓の T1 のツールが成功する", done.text.slice(0, 800));
      type Ecg = { startMs?: number; endMs?: number; excitations?: number; selected?: number; missedBeats?: number; rWaves?: number; medianRrMs?: number; firstSelectedMs?: number };
      const doneData = (done.json as { data?: { ok?: boolean; method?: string; maps?: { key: string; unit?: string; width?: number; nanFraction?: number }[]; ecg?: Ecg } } | null)?.data;
      const addedCardiac = (await seriesUids()).filter((u) => !beforeCardiac.includes(u));
      check(addedCardiac.length === 1, `保管庫のシリーズが 1 つ増える（${beforeCardiac.length} → ${beforeCardiac.length + addedCardiac.length}）`);
      let cardiacDesc = "";
      for (const st of (await (await fetch(`${base}/api/studies`)).json()) as { studyInstanceUid: string }[]) {
        const series = (await (await fetch(`${base}/api/studies/${st.studyInstanceUid}/series`)).json()) as { seriesInstanceUid: string; seriesDescription: string | null }[];
        cardiacDesc = series.find((x) => x.seriesInstanceUid === addedCardiac[0])?.seriesDescription ?? cardiacDesc;
      }
      check(/^T1 ECG 350-790 ms, first \+\d+ ms, reference/.test(cardiacDesc), `増えたシリーズの説明に、窓と参考値（reference）が入る（「${cardiacDesc}」）`);
      check(doneData?.ok === true && doneData?.method === "t1" && doneData?.maps?.[0]?.key === "t1" && doneData?.maps?.[0]?.unit === "ms", "T1 マップ（ms）が 1 枚返る", doneData?.maps);
      const e = doneData?.ecg;
      check(e?.startMs === 350 && e?.endMs === 790 && e?.excitations === truth.spokes * truth.reps && e?.selected === expectedSelected, `選んだ励起の数が、記録を別に数えた ${expectedSelected} / ${truth.spokes * truth.reps} と合う`, e);
      check(e?.missedBeats === 1 && (e?.rWaves ?? 0) >= 3 && (e?.medianRrMs ?? 0) > 700 && (e?.medianRrMs ?? 0) < 1000, "心拍の要約（R 波の数・間隔の中央値・取りこぼし 1 回）が返る", e);
      check(!done.text.includes("pmu") && !done.text.includes(cardiac) && !/sha|dataB64/i.test(done.text) && done.text.length < 4096, `結果は数値だけ（${done.text.length} 文字。ファイルの名前・場所・ハッシュ・画素は返さない）`);
      check(addedCardiac.length === 1 && !done.text.includes(addedCardiac[0]), "保管庫に増えたシリーズの実際の UID は、結果に含まれない");
    }

    console.log("\n[5] 患者情報");
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    check(new RegExp(`${T}mr_recon_image`).test(audit), "監査ログにツール名が残る");
    check(!audit.includes(PATIENT_ID) && !mcp.stderr.includes(PATIENT_ID), "監査ログ・stderr に患者 ID が 0 件");
    const stray = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("mr-recon-work")).length;
    check(stray === 0, `作業用の一時フォルダが残っていない（${stray}）`);
    console.log(`\n出力: ${OUT_DIR}`);
    return summary();
  } finally {
    mcp?.close();
    await d.stop().catch(() => undefined);
    fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", PLUGIN_ID), { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), "graphy-plugin-nifti", PLUGIN_ID), { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
