/*
 * テクスチャのマップの実行前見積もり（POST /api/series/texture/estimate）の実データ検査。
 *
 * HCC_001 の PRE LIVER と、C-A-P 基準の SEG（Liver・Mass）を取り込み、
 *   ・窓数が、SEG の画素から独立に数えた値（検査側が pydicom で数えた値を環境変数で渡す）と一致するか
 *   ・見積もりと、同じ条件で実際に走らせたジョブの所要時間（elapsedMs）の比
 * を測る。見積もりの精度は数値で記録し、合否の基準は後から決めない。
 *
 * 実行:  cd automator && JAR=<backend jar> LIVER_WINDOWS=481874 [RUN_LIVER_STRIDE=4] \
 *          GRAPHY_AUTOMATOR_HTTP_PORT=21090 GRAPHY_AUTOMATOR_SCP_PORT=21091 npx tsx src/spike/textureEstimateCheck.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { importPaths } from "../fixtures/importFixtures.js";
import { waitForBackendReady } from "../backend/healthcheck.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "texture-estimate");
const HCC = path.join(os.homedir(), "graphy-demo-samples", "HCC_001");
const HTTP = Number(process.env.GRAPHY_AUTOMATOR_HTTP_PORT ?? 21090);
const SCP = Number(process.env.GRAPHY_AUTOMATOR_SCP_PORT ?? 21091);
const JAR = process.env.JAR!;
const LIVER_WINDOWS = Number(process.env.LIVER_WINDOWS ?? 0);
const RUN_LIVER_STRIDE = Number(process.env.RUN_LIVER_STRIDE ?? 4);
const FEATURE = process.env.FEATURE ?? "GLCM_JointEntropy";
const ADD_OPENS = ["--add-opens", "java.base/java.io=ALL-UNNAMED", "--add-opens", "java.desktop/javax.imageio.stream=ALL-UNNAMED"];
const fails: string[] = [];
let passed = 0;
const check = (c: boolean, l: string, d?: unknown) => { if (c) { passed++; console.log(`  [ok  ] ${l}`); } else { fails.push(l); console.log(`  [FAIL] ${l}${d === undefined ? "" : " — " + JSON.stringify(d)}`); } };

async function call<T>(p: string, method: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`http://127.0.0.1:${HTTP}${p}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* 本文が JSON でない */ }
  return { status: res.status, body: parsed as T };
}
type Est = { windows: number; slices: number; sampleWindows: number; estimatedMs: number };

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dataDir = path.join(OUT_DIR, "data");
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const log = fs.openSync(path.join(OUT_DIR, "backend.log"), "w");
  const proc = spawn("java", [...ADD_OPENS, "-jar", JAR, "--spring.profiles.active=standalone", `--server.port=${HTTP}`, `--graphy.dicom.scp.port=${SCP}`],
    { cwd: dataDir, stdio: ["ignore", log, log], env: { ...process.env, GRAPHY_AUTOMATOR: "1" } });
  try {
    await waitForBackendReady(HTTP, 120_000);
    await importPaths(HTTP, [HCC]);
    const studies = (await call<{ studyInstanceUid: string }[]>("/api/studies", "GET")).body;
    const studyUid = studies[0].studyInstanceUid;
    const series = (await call<{ seriesInstanceUid: string; modality: string; seriesDescription?: string }[]>(`/api/studies/${studyUid}/series`, "GET")).body;
    const pre = series.find((s) => s.seriesDescription === "PRE LIVER")!;
    const seg = series.find((s) => s.modality === "SEG")!;
    check(!!pre && !!seg, "PRE LIVER と SEG が取り込まれている");
    const req = (channel: number, stride: number, extra: Record<string, unknown> = {}) => ({
      studyInstanceUid: studyUid, sourceSeriesUid: pre.seriesInstanceUid, maskSeriesUid: seg.seriesInstanceUid, maskChannel: channel,
      feature: FEATURE, filterSize: 7, stride, force2D: false, channel: 0, timePoint: 0, settings: { MASK_LABEL_INT: "1" },
      margin: null, seriesDescription: `estimate check c${channel} s${stride}`, seriesNumber: null, ...extra });

    const runJob = async (r: object) => {
      const t0 = Date.now();
      const job = (await call<{ jobId: string }>("/api/series/texture/jobs", "POST", r)).body;
      for (;;) {
        const st = (await call<{ state: string; elapsedMs: number; error?: string }>(`/api/series/texture/jobs/${job.jobId}`, "GET")).body;
        if (["DONE", "FAILED", "CANCELLED"].includes(st.state)) return { state: st.state, ms: Date.now() - t0, error: st.error };
        await new Promise((r2) => setTimeout(r2, 1000));
      }
    };

    // Mass（channel 1・約 1.2 万窓）: 見積もり → 実測
    const t0 = Date.now();
    const e = await call<Est>("/api/series/texture/estimate", "POST", req(1, 1));
    console.log(`Mass stride1 estimate HTTP ${e.status} (${Date.now() - t0} ms):`, JSON.stringify(e.body));
    check(e.status === 200, "見積もり API が 200（Mass）");
    const a = await runJob(req(1, 1));
    check(a.state === "DONE", "Mass のジョブが DONE", a);
    console.log(`  見積もり ${e.body.estimatedMs} ms / 実測 ${a.ms} ms = 比 ${(e.body.estimatedMs / a.ms).toFixed(2)}`);

    // Liver stride 1: 窓数の突き合わせ（走らせない）
    const el = await call<Est>("/api/series/texture/estimate", "POST", req(0, 1));
    console.log(`Liver stride1 estimate HTTP ${el.status}:`, JSON.stringify(el.body));
    check(el.status === 200, "見積もり API が 200（Liver）");
    if (LIVER_WINDOWS > 0) check(el.body.windows === LIVER_WINDOWS, `Liver の窓数が独立に数えた値（${LIVER_WINDOWS}）と一致`, el.body.windows);
    else console.log("  [未達] Liver の窓数の突き合わせ — LIVER_WINDOWS 未指定");
    console.log(`  Liver stride1 の見積もり: ${(el.body.estimatedMs / 60000).toFixed(1)} 分`);

    // Liver stride N: 見積もり → 実測
    const es = await call<Est>("/api/series/texture/estimate", "POST", req(0, RUN_LIVER_STRIDE));
    console.log(`Liver stride${RUN_LIVER_STRIDE} estimate:`, JSON.stringify(es.body));
    const b = await runJob(req(0, RUN_LIVER_STRIDE));
    check(b.state === "DONE", `Liver stride${RUN_LIVER_STRIDE} のジョブが DONE`, b);
    console.log(`  見積もり ${es.body.estimatedMs} ms / 実測 ${b.ms} ms = 比 ${(es.body.estimatedMs / b.ms).toFixed(2)}`);

    // 他の族: Liver stride 1 の見積もりだけを並べる（族ごとの 1 窓の重さの違いを見る。走らせない）
    for (const f of (process.env.EXTRA_FEATURES ?? "").split(",").filter(Boolean)) {
      const x = await call<Est>("/api/series/texture/estimate", "POST", req(0, 1, { feature: f }));
      console.log(`  Liver stride1 ${f}: HTTP ${x.status} ${x.status === 200 ? `${(x.body.estimatedMs / 1000).toFixed(1)} 秒` : JSON.stringify(x.body)}`);
    }

    // 負例: 存在しないシリーズ → 400（見積もりが黙って 0 を返さない）、マスク無しの GLAM → 400
    const bad = await call("/api/series/texture/estimate", "POST", { ...req(0, 1), sourceSeriesUid: "1.2.3.nope" });
    check(bad.status === 400, "存在しないシリーズは 400", bad.status);
    const glam = await call("/api/series/texture/estimate", "POST", { ...req(0, 1), maskSeriesUid: null, feature: "GLAM_Mean" });
    check(glam.status === 400, "マスク無しの GLAM は 400", glam.status);
  } finally {
    proc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 5000));
    if (proc.exitCode == null) proc.kill("SIGKILL");
  }
  console.log(`\n合格 ${passed} / 失敗 ${fails.length}`);
  if (fails.length) { console.log(fails.join("\n")); process.exitCode = 1; }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
