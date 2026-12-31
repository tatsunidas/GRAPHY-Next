/*
 * MCP の患者情報の扱いを、実データ（実名入りの検査）で全ツールについて確かめる実機検証（roadmap fw/mcp-server-design.md §9 の合格条件）。
 *
 * UID が `2.25.<数>` の場合は `python3 -I src/spike/uid225.py <検査のフォルダ> <出力先>` の出力を引数にする。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=19540 GRAPHY_AUTOMATOR_SCP_PORT=19541 GRAPHY_AUTOMATOR_VITE_PORT=19543 \
 *          npx tsx src/spike/mcpPhiSweep.ts [検査のフォルダ（既定 ~/graphy-demo-samples/HCC_001。CT と SEG を含むこと）]
 *
 *   1. 検査を取り込み、アルバムを作る。**患者の値の一覧（真値）は MCP を通さず、backend の応答から作る**
 *      （患者名・ID・生年月日・受付番号・各種の説明・Study/Series/SOP/FrameOfReference の UID・アルバム名）。
 *   2. includePhi=true で全ツールを呼び、真値が**出る**ことを確かめる（検査が空振りでない証拠）。
 *   3. includePhi=false で全ツールを呼び、出力・監査ログ・中継の stderr に真値が 0 件。数値・状態は残る。
 *   4. 実 Electron に対し、不正なトークン・Origin 付き・Host 違い・無効時が 404、未知のツール・生の UID・拒否リストの経路が通らない。
 *
 * 🔴 患者の値はログに出さない（種類の名前と、出た／出ないだけを報告する）。
 * 前提: backend jar（今のビルド）・frontend の依存・desktop の electron・dcm4che（~/dcm4che-*）。一時の userData（--user-data-dir）で起動する。
 * PACS の照会と取り寄せの相手は、手元の dcmqrscp（127.0.0.1:19592。環境変数 PHI_SWEEP_QR_PORT）に同じ検査を入れて立てる。
 * 宛先への送信（C-STORE）の相手は、手元の storescp（127.0.0.1:19628。環境変数 PHI_SWEEP_STORE_PORT。受け取った画像は終了時に消す）。
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { McpStdio } from "./mcpStdioClient.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "mcp-phi-sweep");
const IO_DIR = path.join(OUT_DIR, "io-dest");
const SAMPLE = process.argv[2] ?? path.join(os.homedir(), "graphy-demo-samples", "HCC_001");
const QR_DIR = path.join(OUT_DIR, "qrscp");
const QR_PORT = Number(process.env.PHI_SWEEP_QR_PORT ?? 19592);
const STORE_DIR = path.join(OUT_DIR, "store-recv");
const STORE_PORT = Number(process.env.PHI_SWEEP_STORE_PORT ?? 19628);

function dcm4cheTool(name: string): string {
  const dir = fs.readdirSync(os.homedir()).find((d) => /^dcm4che-\d/.test(d));
  if (!dir) throw new Error("~/dcm4che-* が見つかりません");
  return path.join(os.homedir(), dir, "bin", name);
}
const listening = (port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect(port, "127.0.0.1");
  s.once("connect", () => { s.destroy(); resolve(true); });
  s.once("error", () => resolve(false));
});
async function startQrscp(scpPort: number): Promise<ChildProcess> {
  if (await listening(QR_PORT)) throw new Error(`port ${QR_PORT} は使用中です`);
  fs.rmSync(QR_DIR, { recursive: true, force: true });
  fs.mkdirSync(QR_DIR, { recursive: true });
  fs.writeFileSync(path.join(QR_DIR, "ae.properties"), `GRAPHYNEXT=127.0.0.1:${scpPort}\n`);
  const p = spawn(dcm4cheTool("dcmqrscp"), ["-b", `SWEEPQR@127.0.0.1:${QR_PORT}`, "--dicomdir", path.join(QR_DIR, "DICOMDIR"),
    "--filepath", "{0020000D}/{0020000E}/{00080018}", "--ae-config", path.join(QR_DIR, "ae.properties")], { stdio: "ignore" });
  for (let i = 0; i < 100 && !(await listening(QR_PORT)); i++) await new Promise((r) => setTimeout(r, 300));
  const st = spawnSync(dcm4cheTool("storescu"), ["-c", `SWEEPQR@127.0.0.1:${QR_PORT}`, SAMPLE], { stdio: "ignore" });
  if (st.status !== 0) throw new Error("dcmqrscp に検査を入れられません");
  return p;
}

async function startStorescp(): Promise<ChildProcess> {
  if (await listening(STORE_PORT)) throw new Error(`port ${STORE_PORT} は使用中です`);
  fs.rmSync(STORE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STORE_DIR, { recursive: true });
  const p = spawn(dcm4cheTool("storescp"), ["-b", `SWEEPSTORE@127.0.0.1:${STORE_PORT}`, "--directory", STORE_DIR], { stdio: "ignore" });
  for (let i = 0; i < 100 && !(await listening(STORE_PORT)); i++) await new Promise((r) => setTimeout(r, 300));
  if (!(await listening(STORE_PORT))) throw new Error("storescp が起動しません");
  return p;
}

const failures: string[] = [];
let passed = 0;
function check(cond: boolean, label: string, detail?: unknown): void {
  if (cond) {
    passed++;
    console.log(`  [ok  ] ${label}`);
  } else {
    console.log(`  [FAIL] ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
    failures.push(label);
  }
}

async function api<T>(base: string, p: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${p}`, init);
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${p} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** 患者の値（種類 → 値）。値はログに出さない。3 文字未満は、数値などと偶然一致するので真値に入れない。 */
type Truth = Map<string, string>;
function addTruth(t: Truth, kind: string, v: unknown): void {
  if (typeof v === "string" && v.trim().length >= 3) t.set(kind, v.trim());
}

interface Study { studyInstanceUid: string; patientId?: string; patientName?: string; studyDate?: string; studyDescription?: string; accessionNumber?: string }
interface Series { seriesInstanceUid: string; modality: string; seriesDescription?: string }

async function buildTruth(base: string, albumName: string): Promise<{ truth: Truth; study: Study; ct: Series; seg: Series }> {
  const studies = await api<Study[]>(base, "/api/studies");
  if (studies.length !== 1) throw new Error(`検査が 1 件でない: ${studies.length}`);
  const st = studies[0];
  const truth: Truth = new Map();
  addTruth(truth, "patientName", st.patientName);
  addTruth(truth, "patientId", st.patientId);
  addTruth(truth, "studyDate", st.studyDate);
  addTruth(truth, "studyDescription", st.studyDescription);
  addTruth(truth, "accessionNumber", st.accessionNumber);
  addTruth(truth, "studyUid", st.studyInstanceUid);
  addTruth(truth, "albumName", albumName);
  const series = await api<Series[]>(base, `/api/studies/${st.studyInstanceUid}/series`);
  series.forEach((s, i) => {
    addTruth(truth, `seriesUid#${i}`, s.seriesInstanceUid);
    addTruth(truth, `seriesDescription#${i}`, s.seriesDescription);
  });
  const ct = series.find((s) => s.modality === "CT");
  const seg = series.find((s) => s.modality === "SEG");
  if (!ct || !seg) throw new Error("CT と SEG のシリーズが要ります");
  const inst = await api<{ sopInstanceUid: string }[]>(base, `/api/studies/${st.studyInstanceUid}/series/${ct.seriesInstanceUid}/instances`);
  addTruth(truth, "sopUid", inst[0]?.sopInstanceUid);
  const layout = await api<{ frameOfReferenceUID?: string }>(base, `/api/studies/${st.studyInstanceUid}/series/${ct.seriesInstanceUid}/layout`);
  addTruth(truth, "frameOfReferenceUid", layout.frameOfReferenceUID);
  // タグの実値（患者情報のタグ。値だけ真値にする）
  const tags = await api<{ tag: string; name: string; value: string }[]>(base, `/api/instances/${inst[0].sopInstanceUid}/tags`);
  for (const r of tags) {
    if (/^\(0010,00(10|20|30|32|40)\)$|^\(0008,00(50|80|90)\)$|^\(0020,0010\)$/.test(r.tag)) addTruth(truth, `tag${r.tag}`, r.value);
  }
  return { truth, study: st, ct, seg };
}

interface Call { tool: string; text: string; isError: boolean }

/** 全ツールを、その設定で見える札・UID を使って呼ぶ。radiomics は完了まで待つ。 */
async function sweep(mcp: McpStdio, albumId: number, includePhi: boolean): Promise<Call[]> {
  const out: Call[] = [];
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await mcp.call(tool, args);
    out.push({ tool, text: r.text, isError: r.isError });
    return r;
  };
  await call("get_status");
  await call("list_albums");
  await call("list_album_studies", { albumId });
  const studies = (await call("search_studies", { limit: 5 })).json as { study: string }[];
  const study = studies[0].study;
  const series = (await call("list_series", { study })).json as { series: string; modality: string }[];
  const cts = series.filter((s) => s.modality === "CT");
  const ct = cts[0];
  const seg = series.find((s) => s.modality === "SEG")!;
  await call("get_series_layout", { study, series: ct.series });
  const inst = (await call("list_instances", { study, series: ct.series })).json as { instance: string }[];
  await call("get_tags", { instance: inst[0].instance });
  await call("list_compute_jobs");
  // 放射線治療のツール。この検査の合成データに RT は無いので、失敗の文面に患者の値が混じらないことを見る（値の出る側は mcpRtCheck.ts）。
  await call("get_rt_dose_summary", { study, series: ct.series });
  await call("get_rt_plan_summary", { study, series: ct.series });
  await call("compute_rt_dvh", { doseSeries: ct.series });
  await call("compute_rt_gamma", { study, referenceSeries: ct.series, evaluatedSeries: ct.series, doseDifferencePercent: 3, distanceToAgreementMm: 3, normalization: "global" });
  // ROI のシリーズ表。この検査の 2D ビューアは開いていないので、失敗の文面に患者の値が混じらないことを見る（値の出る側は roiSeriesTableCheck.ts）。
  await call("compute_roi_series_table", { study, series: cts.map((c) => c.series) });
  await call("get_facility_resources");
  await call("list_ai_results");
  await call("list_ai_models");
  await call("list_ai_findings");
  await call("list_ai_finding_counts");
  // DICOM の書き出し（確認とフォルダ選択は main の差し替えが答える）→ その出力を取り込む（同じ UID の上書き）
  const finishIo = async (tool: string, args: Record<string, unknown>) => {
    const r = await call(tool, args);
    const jobId = (r.json as { jobId?: string } | null)?.jobId;
    if (!jobId) return;
    for (let i = 0; i < 600; i++) {
      const st = await mcp.call("dicom_io_status", { jobId });
      const j = st.json as { state?: string } | null;
      if (st.isError || (j?.state !== "awaiting-user" && j?.state !== "running")) {
        out.push({ tool: "dicom_io_status", text: st.text, isError: st.isError || j?.state !== "done" });
        break;
      }
      await new Promise((s) => setTimeout(s, 500));
    }
    await call("dicom_io_cancel", { jobId });
  };
  await finishIo("export_dicom_studies", { studies: [study] });
  await finishIo("export_anonymized_dicom", { studies: [study], profile: "basic" });
  await finishIo("import_dicom_folder", {});
  const dests = (await call("list_dicom_destinations")).json as { destinations: { destination: string }[] };
  await call("get_dicom_node_status");
  await call("echo_dicom_destination", { destination: dests.destinations[0].destination });
  // PACS の照会 → シリーズ → 取り寄せ（相手は同じ検査を持つ dcmqrscp。確認は main の差し替えが答える）
  const qr = dests.destinations[1].destination;
  const remote = (await call("pacs_find_studies", { destination: qr, study })).json as { studies?: { pacsStudy: string }[] } | null;
  const pacsStudy = remote?.studies?.[0]?.pacsStudy;
  if (pacsStudy) {
    await call("pacs_find_series", { pacsStudy });
    const sub = await call("pacs_retrieve_submit", { items: [pacsStudy] });
    const retrieveId = (sub.json as { jobId?: string } | null)?.jobId;
    if (retrieveId) {
      for (let i = 0; i < 600; i++) {
        const st = await mcp.call("pacs_retrieve_status", { jobId: retrieveId });
        const j = st.json as { state?: string } | null;
        if (st.isError || (j?.state !== "awaiting-user" && j?.state !== "running")) {
          out.push({ tool: "pacs_retrieve_status", text: st.text, isError: st.isError || (j?.state !== "done" && j?.state !== "unverified") });
          break;
        }
        await new Promise((s) => setTimeout(s, 500));
      }
      await call("pacs_retrieve_cancel", { jobId: retrieveId });
    }
  }
  // 宛先への送信（相手は手元の storescp。確認は main の差し替えが答える）。結果に患者の値・接続先が無いことは、下の照合が見る
  const store = dests.destinations[2].destination;
  const sent = await call("send_dicom_studies", { destination: store, studies: [study] });
  const sendId = (sent.json as { jobId?: string } | null)?.jobId;
  if (sendId) {
    for (let i = 0; i < 600; i++) {
      const st = await mcp.call("dicom_send_status", { jobId: sendId });
      const j = st.json as { state?: string } | null;
      if (st.isError || (j?.state !== "awaiting-user" && j?.state !== "running")) {
        out.push({ tool: "dicom_send_status", text: st.text, isError: st.isError || j?.state !== "done" });
        break;
      }
      await new Promise((s) => setTimeout(s, 500));
    }
    await call("dicom_send_cancel", { jobId: sendId });
  }
  // レシピ（PACS から取り寄せ → 宛先へ送信）。確認は main の差し替えが答える。結果に患者の値・接続先・レシピ id が無いことは、下の照合が見る
  const recipes = (await call("list_recipes")).json as { recipes?: { recipe: string }[] } | null;
  const recipeHandle = recipes?.recipes?.[0]?.recipe;
  if (recipeHandle) {
    const ran = await call("run_recipe", { recipe: recipeHandle });
    const runId = (ran.json as { runId?: string } | null)?.runId;
    if (runId) {
      for (let i = 0; i < 600; i++) {
        const st = await mcp.call("recipe_run_status", { runId });
        const j = st.json as { state?: string } | null;
        if (st.isError || (j?.state !== "awaiting-user" && j?.state !== "running")) {
          out.push({ tool: "recipe_run_status", text: st.text, isError: st.isError || j?.state !== "done" });
          break;
        }
        await new Promise((s) => setTimeout(s, 500));
      }
      await call("recipe_run_cancel", { runId });
    }
  }
  await call("get_viewer_state");
  await call("get_measurements");
  await call("list_painted_rois");
  await call("list_reference_points");
  await call("get_phase_matrix");
  await call("get_3d_state");
  await call("get_endoscopy_state");
  await call("set_endoscopy_view", { arcMm: 0 });
  await call("list_3d_shading_presets");
  await call("apply_3d_shading_preset", { id: "aaaa1111" });
  await call("list_3d_presets");
  await call("apply_3d_preset", { id: "none" });
  await call("set_3d_smoothing", { sigmaMm: 0 });
  await call("set_3d_clip_box", { sizeMm: [10, 10, 10] });
  await call("set_3d_render_mode", { mode: "vr" });
  await call("set_3d_label_coloring", { enabled: false });
  await call("set_3d_phase", { index: 0 });
  await call("create_3d_threshold_surface", { threshold: 0 });
  await call("simplify_3d_surface", { objectId: "mesh-1" });
  await call("remove_3d_threshold_surface", { objectId: "mesh-1" });
  await call("cut_3d_volume", { axis: "SI", polygon: [[0, 0], [10, 0], [10, 10]], mode: "inside" });
  await call("undo_3d_cut");
  await call("reset_3d_cuts");
  await call("create_masked_series", { side: "outside", value: 0 });
  await call("save_view_as_sc", { description: "sweep" });
  await call("export_view_image", { content: "screen" });
  await call("save_3d_cut_as_seg");
  // SEG が参照する元シリーズが分からない（オフでは説明が見えない）ので、通るまで CT を順に試す
  let jobId: string | undefined;
  for (const c of cts) {
    const sub = await call("radiomics_submit", { study, sourceSeries: c.series, maskSeries: seg.series, recompute: false });
    jobId = (sub.json as { jobId?: string } | null)?.jobId;
    if (jobId) break;
  }
  if (jobId) {
    for (let i = 0; i < 1200; i++) {
      const st = await mcp.call("radiomics_status", { jobId });
      const j = st.json as { state?: string } | null;
      if (j?.state === "DONE" || j?.state === "FAILED" || st.isError) {
        out.push({ tool: "radiomics_status", text: st.text, isError: st.isError });
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  console.log(`  (${includePhi ? "オン" : "オフ"}) 呼んだツール: ${[...new Set(out.map((c) => c.tool))].join(", ")}`);
  return out;
}

function rawRequest(port: number, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<number> {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path ?? "/v1/tools", headers: opts.headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", () => resolve(0));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const userData = path.join(OUT_DIR, "userdata");
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  const prefs = (includePhi: boolean, enabled = true, allowDicomSend = true, allowRecipeRun = allowDicomSend) => fs.writeFileSync(path.join(userData, "mcp.json"), JSON.stringify({ enabled, includePhi, allowAnalysis: true, allowViewerControl: true, allowDbTransfer: true, allowPacsQuery: true, allowDicomSend, allowRecipeRun }));
  prefs(true);

  // 所見を 1 件入れるための、申告だけのプラグイン
  const pluginDir = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "ai-findings-check");
  fs.mkdirSync(pluginDir, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", "ai-findings-check", n), path.join(pluginDir, n));
  const d = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${userData}`] });
  await d.start();
  const base = `http://127.0.0.1:${d.ports.http}`;
  let mcp: McpStdio | null = null;
  let albumId: number | null = null;
  let qrscp: ChildProcess | null = null;
  let storescp: ChildProcess | null = null;
  try {
    qrscp = await startQrscp(d.ports.scp);
    storescp = await startStorescp();
    await resetDb(d.ports.http);
    const imp = await importPaths(d.ports.http, [SAMPLE]);
    console.log(`  import: imported=${(imp as { imported?: number }).imported}`);
    const albumName = `SweepAlbum${Date.now() % 1_000_000}`; // 前回の実行のアルバムが残っていても 409 にならない
    const album = await api<{ id: number }>(base, "/api/albums", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: albumName }) });
    albumId = album.id;
    const { truth, study, ct } = await buildTruth(base, albumName);
    // 所見の自由記述に患者名を入れる（患者情報オフで落ちることを見る）
    await api(base, "/api/plugins/ai-findings-check/findings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyUid: study.studyInstanceUid, seriesUid: ct.seriesInstanceUid, model: { name: "sweep-model", version: "1" }, allowedClasses: ["sweep-class"], findings: [{ className: "sweep-class", note: `note ${truth.get("patientName")}` }] }) });
    await api(base, `/api/albums/${album.id}/studies`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyUids: [study.studyInstanceUid] }) });
    // 疎通確認の宛先（待ち受けは無いので結果は failed。呼び出し自体は成功する）
    await api(base, "/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "dicom.remoteAes": JSON.stringify([{ aeTitle: "SWEEPAE", host: "127.0.0.1", port: 19559, tls: false }, { aeTitle: "SWEEPQR", host: "127.0.0.1", port: QR_PORT, tls: false }, { aeTitle: "SWEEPSTORE", host: "127.0.0.1", port: STORE_PORT, tls: false }]) }) });
    // レシピ 1 件（SWEEPQR から取り寄せて SWEEPSTORE へ送る。検査日は絞らない。確認は省かない）
    const savedRecipes = await api<{ id: string }[]>(base, "/api/recipes", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify([{ id: "", name: "SWEEPRECIPE", sourceAet: "SWEEPQR", destAet: "SWEEPSTORE", modality: null, dateRange: { kind: "any" }, skipMcpConfirm: false }]) });
    const recipeId = savedRecipes[0]?.id ?? "";
    console.log(`  真値の種類: ${[...truth.keys()].join(", ")}（${truth.size} 件。値は表示しない）`);

    const endpoint = path.join(userData, "mcp-endpoint.json");
    for (let i = 0; i < 50 && !fs.existsSync(endpoint); i++) await new Promise((r) => setTimeout(r, 200));
    check(fs.existsSync(endpoint), "受け口が待ち受けている");
    fs.mkdirSync(IO_DIR, { recursive: true });
    await d.app.evaluate(({ dialog }, dir) => {
      const dd = dialog as unknown as { showMessageBox: unknown; showOpenDialog: unknown };
      dd.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
      dd.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, IO_DIR);
    mcp = McpStdio.fromRepo(endpoint, "claude-phi-sweep");
    await mcp.init();

    console.log("\n[2] 患者情報オン: 真値が出る（検査が空振りでないことの確認）");
    const on = await sweep(mcp, album.id, true);
    const onText = on.map((c) => c.text).join("\n");
    const shownOn = [...truth.entries()].filter(([, v]) => onText.includes(v)).map(([k]) => k);
    console.log(`  オンで出た真値: ${shownOn.join(", ")}`);
    for (const k of ["patientName", "patientId", "studyUid", "albumName"]) check(truth.has(k) ? shownOn.includes(k) : true, `オンで ${k} が出る`);
    check(shownOn.some((k) => k.startsWith("seriesUid")) && shownOn.includes("sopUid"), "オンで Series・SOP の UID が出る");
    check(on.filter((c) => c.isError && c.tool !== "radiomics_submit").every((c) => c.tool === "get_viewer_state" || c.tool === "get_measurements" || c.tool === "list_painted_rois" || c.tool === "list_reference_points" || c.tool === "get_phase_matrix" || c.tool === "show_phase_matrix" || c.tool === "create_masked_series" || c.tool === "save_view_as_sc" || c.tool === "export_view_image" || c.tool === "get_endoscopy_state" || c.tool === "set_endoscopy_view" || /3d/.test(c.tool) || c.tool === "get_rt_dose_summary" || c.tool.startsWith("compute_rt_") || c.tool === "compute_roi_series_table"), "オンで（2D 窓の無いビューア系と、元シリーズの試行を除き）全ツールが成功する", on.filter((c) => c.isError).map((c) => `${c.tool}:${c.text.slice(0, 60)}`));

    const findingsOn = on.find((c) => c.tool === "list_ai_findings")?.text ?? "";
    check(findingsOn.includes("sweep-class") && findingsOn.includes(truth.get("patientName") ?? "\u0000"), "オンで所見の自由記述が出る");

    console.log("\n[3] 患者情報オフ: 全ツールの出力・監査ログ・stderr に真値が 0 件");
    prefs(false);
    const off = await sweep(mcp, album.id, false);
    const findingsOff = off.find((c) => c.tool === "list_ai_findings")?.text ?? "";
    check(findingsOff.includes('"status"') && !findingsOff.includes("sweep-class") && !findingsOff.includes("note"), "オフでは採否は出て、分類名と自由記述の欄は無い");
    const leaks: string[] = [];
    for (const c of off) for (const [k, v] of truth) if (c.text.includes(v)) leaks.push(`${c.tool}: ${k}`);
    check(leaks.length === 0, "オフで全ツールの出力に真値が 0 件", leaks);
    // 本体が作る UID の形（区切りが 2 つ）は、判定から漏れやすい。真値に無いもの（FrameOfReference など）も含めて見る
    const raw225 = off.filter((c) => /2\.25\.\d{10,}/.test(c.text)).map((c) => c.tool);
    check(raw225.length === 0, "オフで全ツールの出力に 2.25 形式の生の UID が 0 件", [...new Set(raw225)]);
    check(off.filter((c) => c.isError && c.tool !== "radiomics_submit").every((c) => c.tool === "get_viewer_state" || c.tool === "get_measurements" || c.tool === "list_painted_rois" || c.tool === "list_reference_points" || c.tool === "get_phase_matrix" || c.tool === "show_phase_matrix" || c.tool === "create_masked_series" || c.tool === "save_view_as_sc" || c.tool === "export_view_image" || c.tool === "get_endoscopy_state" || c.tool === "set_endoscopy_view" || /3d/.test(c.tool) || c.tool === "get_rt_dose_summary" || c.tool.startsWith("compute_rt_") || c.tool === "compute_roi_series_table"), "オフで（2D 窓の無いビューア系と、元シリーズの試行を除き）全ツールが成功する", off.filter((c) => c.isError).map((c) => `${c.tool}:${c.text.slice(0, 80)}`));
    const audit = fs.readFileSync(path.join(userData, "mcp-audit.jsonl"), "utf8");
    const auditLeaks = [...truth.entries()].filter(([, v]) => audit.includes(v)).map(([k]) => k);
    check(auditLeaks.length === 0, "監査ログに真値が 0 件", auditLeaks);
    check(![...truth.values()].some((v) => mcp!.stderr.includes(v)), "中継の stderr に真値が 0 件");
    // 書き出し先・取り込み元の場所（出力の名前は患者 ID で、上の真値の照合に含まれる）
    check(fs.readdirSync(IO_DIR).some((n) => [...truth.values()].some((v) => n.startsWith(v))), "出力の名前に患者の値がある（照合の対象が実在）");
    check([...on, ...off].every((c) => !c.text.includes(IO_DIR)) && !audit.includes(IO_DIR) && !mcp.stderr.includes(IO_DIR), "オン・オフとも、出力・監査・stderr に書き出し先の場所が 0 件");
    // PACS の照会の結果は、患者情報オンでも患者の値を返さない（相手は同じ検査を持つので、値は実在する）
    const pacsCalls = [...on, ...off].filter((c) => c.tool === "pacs_find_studies" || c.tool === "pacs_find_series");
    check(pacsCalls.length === 4 && pacsCalls.every((c) => !c.isError) && pacsCalls.filter((c) => c.tool === "pacs_find_studies").every((c) => /"pacsStudy":"qs_/.test(c.text)), "PACS の照会がオン・オフとも結果を返した（照合が空振りでない）");
    const pacsLeaks = [...new Set(pacsCalls.flatMap((c) => [...truth].filter(([k, v]) => k !== "albumName" && c.text.includes(v)).map(([k]) => `${c.tool}: ${k}`)))];
    check(pacsLeaks.length === 0, "患者情報オンでも、PACS の照会の結果に真値が 0 件", pacsLeaks);
    // 宛先への送信の結果は、患者情報オンでも患者の値・UID・接続先を返さない（相手は実際に受け取っているので、値は実在する）
    const sendCalls = [...on, ...off].filter((c) => c.tool === "send_dicom_studies" || c.tool === "dicom_send_status" || c.tool === "dicom_send_cancel");
    const received = fs.readdirSync(STORE_DIR).filter((n) => /^[0-9.]+$/.test(n)).length;
    const instances = (await api<{ studyInstanceUid: string; numberOfInstances: number }[]>(base, "/api/studies")).find((x) => x.studyInstanceUid === study.studyInstanceUid)?.numberOfInstances ?? -1;
    check(sendCalls.filter((c) => c.tool === "dicom_send_status").length === 2 && sendCalls.filter((c) => c.tool === "dicom_send_status").every((c) => !c.isError && /"state":"done"/.test(c.text)), "宛先への送信がオン・オフとも done（照合が空振りでない）", sendCalls.map((c) => `${c.tool}:${c.text.slice(0, 80)}`));
    check(received === instances && instances > 0, "相手が受け取った画像の数が、検査の枚数と一致（送信が実在した）", { received, instances });
    const sendLeaks = [...new Set(sendCalls.flatMap((c) => [...truth].filter(([k, v]) => k !== "albumName" && c.text.includes(v)).map(([k]) => `${c.tool}: ${k}`)))];
    check(sendLeaks.length === 0 && sendCalls.every((c) => !c.text.includes(String(STORE_PORT)) && !c.text.includes("SWEEPSTORE")), "患者情報オンでも、送信の結果に真値・接続先・AE 名が 0 件", sendLeaks);
    // レシピの結果は、患者情報オンでも患者の値・UID・接続先・AE 名・レシピ id を返さない（実際に取り寄せて送っているので、値は実在する）
    const recipeCalls = [...on, ...off].filter((c) => c.tool === "list_recipes" || c.tool === "run_recipe" || c.tool === "recipe_run_status" || c.tool === "recipe_run_cancel");
    const recipeStatuses = recipeCalls.filter((c) => c.tool === "recipe_run_status");
    check(/^rcp_[0-9a-f]{16}$/.test(recipeId) && recipeStatuses.length === 2 && recipeStatuses.every((c) => !c.isError && /"state":"done"/.test(c.text)), "レシピの実行がオン・オフとも done（照合が空振りでない）", recipeStatuses.map((c) => c.text.slice(0, 160)));
    const recipeLeaks = [...new Set(recipeCalls.flatMap((c) => [...truth].filter(([k, v]) => k !== "albumName" && c.text.includes(v)).map(([k]) => `${c.tool}: ${k}`)))];
    check(recipeLeaks.length === 0 && recipeCalls.every((c) => !c.text.includes(String(STORE_PORT)) && !c.text.includes(String(QR_PORT)) && !c.text.includes(recipeId) && !c.text.includes("127.0.0.1")), "患者情報オンでも、レシピの結果に真値・接続先・レシピ id が 0 件", recipeLeaks);
    check(recipeCalls.filter((c) => c.tool === "list_recipes").every((c) => /"recipe":"rc_[0-9a-f]{16}"/.test(c.text) && /"name":"SWEEPRECIPE"/.test(c.text)), "対照: 一覧には札と名前が出る（全部落として 0 件にしただけではない）");
    const offText = off.map((c) => c.text).join("\n");
    fs.writeFileSync(path.join(OUT_DIR, "off-output.json"), JSON.stringify(off, null, 1)); // 真値が 0 件と確かめた後の出力（患者情報なし）
    const kept = { modality: /"modality":"CT"/.test(offText), numberOfInstances: /"numberOfInstances"/.test(offText), layoutCells: /"cells"/.test(offText), version: /"version"/.test(offText) };
    check(Object.values(kept).every(Boolean), "数値・状態は残る（全部落として 0 件にしただけではない）", kept);
    const resultOff = off.find((c) => c.tool === "radiomics_status");
    check(!!resultOff && /"feature":"/.test(resultOff.text) && /"value":/.test(resultOff.text), "Radiomics の特徴量名と値が残る");
    const tagsOff = off.find((c) => c.tool === "get_tags");
    check(!!tagsOff && !/\\"?(0010|00100010)/.test(tagsOff.text) && !/PatientName/i.test(tagsOff.text), "オフのタグに患者情報のタグが無い");

    console.log("\n[4] 受け口と中継の拒否（実 Electron）");
    const tok = (JSON.parse(fs.readFileSync(endpoint, "utf8")) as { port: number; token: string });
    const H = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${tok.token}`, "x-graphy-mcp-client": "claude-phi-sweep", ...extra });
    check((await rawRequest(tok.port, { headers: H() })) === 200, "正例: 正しいトークンは 200");
    check((await rawRequest(tok.port, { headers: {} })) === 404, "トークン無しは 404");
    check((await rawRequest(tok.port, { headers: H({ authorization: `Bearer ${tok.token.slice(0, -1)}${tok.token.endsWith("0") ? "1" : "0"}` }) })) === 404, "トークン 1 字違いは 404");
    check((await rawRequest(tok.port, { headers: H({ origin: "http://evil.example" }) })) === 404, "Origin 付きは 404");
    check((await rawRequest(tok.port, { headers: H({ host: "evil.example" }) })) === 404, "Host 違いは 404");
    for (const tool of ["delete_study", "send_to_pacs", "export_study", "get_settings"]) {
      const r = await mcp.call(tool, {});
      check(r.isError && /unknown-tool/.test(r.text), `拒否リスト: ${tool} は unknown-tool`, r.text);
    }
    const raw = await mcp.call("list_series", { study: study.studyInstanceUid });
    check(raw.isError && /unknown-handle/.test(raw.text), "生の UID を渡しても通らない（札だけ）", raw.text);
    const phiArg = await mcp.call("search_studies", { patientName: "x" });
    check(phiArg.isError && /phi-disabled/.test(phiArg.text), "オフで患者名の絞り込みは通らない", phiArg.text);
    // 負例: 許可がオフなら、送信の 3 ツールは拒否される（相手には何も届かない）
    prefs(false, true, false);
    const receivedBefore = fs.readdirSync(STORE_DIR).length;
    const off3 = [await mcp.call("send_dicom_studies", { destination: `ae_${"0".repeat(16)}`, studies: ["st_0000000000000000"] }), await mcp.call("dicom_send_status", { jobId: `dsj_${"0".repeat(32)}` }), await mcp.call("dicom_send_cancel", { jobId: `dsj_${"0".repeat(32)}` })];
    check(off3.every((r) => r.isError && /dicom-send-disabled/.test(r.text)) && fs.readdirSync(STORE_DIR).length === receivedBefore, "送信の許可がオフなら 3 ツールとも dicom-send-disabled", off3.map((r) => r.text));
    // 負例: 許可がオフなら、レシピの 4 ツールは拒否される
    const off4 = [await mcp.call("list_recipes"), await mcp.call("run_recipe", { recipe: `rc_${"0".repeat(16)}` }), await mcp.call("recipe_run_status", { runId: `rr_${"0".repeat(32)}` }), await mcp.call("recipe_run_cancel", { runId: `rr_${"0".repeat(32)}` })];
    check(off4.every((r) => r.isError && /recipe-disabled/.test(r.text)), "レシピの許可がオフなら 4 ツールとも recipe-disabled", off4.map((r) => r.text));
    prefs(false, false);
    const disabled = await rawRequest(tok.port, { headers: H() });
    check(disabled === 404, "無効にすると 404", disabled);
    const afterOff = await mcp.call("get_status");
    check(afterOff.isError && /起動していない/.test(afterOff.text), "無効のとき中継は「起動していないか MCP がオフ」と返す", afterOff.text);
  } finally {
    fs.rmSync(IO_DIR, { recursive: true, force: true }); // 実データの複製を残さない
    qrscp?.kill();
    storescp?.kill();
    fs.rmSync(STORE_DIR, { recursive: true, force: true }); // 実データの複製を残さない
    fs.rmSync(QR_DIR, { recursive: true, force: true });
    mcp?.close();
    if (albumId !== null) await fetch(`${base}/api/albums/${albumId}`, { method: "DELETE" }).catch(() => {});
    await d.stop();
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
