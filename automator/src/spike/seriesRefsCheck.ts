/*
 * シリーズの分割・統合に、レポートのキー画像と GLAM 解析の参照が追従することの実アプリ（backend）検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *          timeout 400 npx tsx src/spike/seriesRefsCheck.ts
 *
 * 合成 CT 8 枚（1 シリーズ）を取り込み、レポート（キー画像 2 枚）と GLAM 解析（元のシリーズを指す）を作ってから、
 *   [1] 分割（前半 4 枚・後半 4 枚）: キー画像は SOP が今いるシリーズへ付く。GLAM は分割先が 2 つで決まらないので動かさない（glamSkipped）
 *   [2] 統合（分割先 2 つ → 1 つ）: キー画像は統合先へ。GLAM（source＝前半・mask＝後半を指す文書）は統合先へ付く
 * 正解は「SOP が実際にいるシリーズ」（シリーズ別のインスタンス一覧 API）で、追従ツールの応答（refs）は使わない。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "series-refs-check");
const { check, summary } = createChecker();
type J = Record<string, any>;

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "data");
  const mf = path.join(OUT, "manifest.json");
  const g = spawnSync("python3", ["-I", path.join(import.meta.dirname, "seriesRefsSynth.py"), data, mf], { encoding: "utf8" });
  if (g.status !== 0) throw new Error(`合成データを作れません: ${g.stderr}`);
  const M = JSON.parse(fs.readFileSync(mf, "utf8")) as { patientId: string; studyUid: string; seriesUid: string; sops: string[] };
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const call = async (method: string, url: string, body?: unknown): Promise<J> => {
    const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${await r.text()}`);
    const t = await r.text();
    return t ? JSON.parse(t) : {};
  };
  /** SOP → 今いるシリーズ（シリーズ別のインスタンス一覧から引く。追従ツールの応答は使わない）。 */
  const seriesOfSops = async (): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    const list = (await call("GET", `/api/studies/${M.studyUid}/series`)) as unknown as J[];
    for (const s of list) {
      const uid = s.seriesInstanceUid ?? s.seriesUid;
      for (const i of (await call("GET", `/api/studies/${M.studyUid}/series/${uid}/instances`)) as unknown as J[]) out[i.sopInstanceUid ?? i.sopUid] = uid;
    }
    return out;
  };
  const keyImages = async (id: string): Promise<Record<string, string>> => {
    const r = await call("GET", `/api/reports/${id}`);
    return Object.fromEntries((r.keyImages as J[]).map((k) => [k.sopInstanceUid, k.seriesInstanceUid]));
  };
  const glamOf = async (id: string): Promise<{ source: string; mask: string }> => {
    const l = (await call("GET", `/api/radiomics/glam/saved?studyInstanceUid=${M.studyUid}`)) as unknown as J[];
    const d = l.find((x) => x.id === id)!;
    return { source: d.sourceSeriesUid, mask: d.maskSeriesUid };
  };

  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [data]);
    check(imp.imported === 8 && imp.failed === 0, "合成 CT 8 枚を取り込めた", imp);
    const first = M.sops[1], last = M.sops[6]; // 前半・後半に 1 枚ずつ

    const rep = await call("POST", "/api/reports", { patientId: M.patientId, studyInstanceUid: M.studyUid, title: "seriesRefs", reportType: "GENERAL", bodyMarkdown: "x" });
    await call("PUT", `/api/reports/${rep.id}`, {
      title: "seriesRefs", bodyMarkdown: "x", editedBy: "spike",
      keyImages: [first, last].map((s, i) => ({ sopInstanceUid: s, seriesInstanceUid: M.seriesUid, frameNumber: null, label: `K${i + 1}`, annotation: null, sortOrder: i })),
    });
    const analysis = { featureCount: 0, nBins: 8, maxRadius: 2, roiVoxelCount: 5 };
    const gl = await call("POST", "/api/radiomics/glam/saved", { studyInstanceUid: M.studyUid, sourceSeriesUid: M.seriesUid, maskSeriesUid: M.seriesUid, label: "g-orig", analysis });
    const k0 = await keyImages(rep.id);
    check(k0[first] === M.seriesUid && k0[last] === M.seriesUid, "前提: キー画像 2 枚は元のシリーズを指している");

    console.log("\n[1] 分割（前半 4 枚・後半 4 枚）");
    const sp = await call("POST", "/api/dbadmin/series/split", {
      studyUid: M.studyUid, seriesUid: M.seriesUid,
      groups: [{ sopInstanceUids: M.sops.slice(0, 4), seriesNumber: 11, seriesDescription: "前半" }, { sopInstanceUids: M.sops.slice(4), seriesNumber: 12, seriesDescription: "後半" }],
    });
    const [s1, s2] = sp.newSeriesUids as string[];
    check(sp.moved === 8 && sp.failed === 0 && !!s1 && !!s2 && s1 !== s2, "8 枚が 2 つの新しいシリーズへ移った", sp);
    const where1 = await seriesOfSops();
    check(where1[first] === s1 && where1[last] === s2, "前提: 実際の所属（一覧 API）は 前半→s1・後半→s2");
    const k1 = await keyImages(rep.id);
    check(k1[first] === where1[first], `キー画像 1 は今いるシリーズ（s1）を指す`, k1[first]);
    check(k1[last] === where1[last], `キー画像 2 は今いるシリーズ（s2）を指す`, k1[last]);
    check(k1[first] !== M.seriesUid && k1[last] !== M.seriesUid, "負例: 元のシリーズ（消えた UID）を指したままではない");
    const g1 = await glamOf(gl.id);
    check(g1.source === M.seriesUid && g1.mask === M.seriesUid, "GLAM は分割では動かさない（行き先が 2 つで決まらない）");
    check(sp.refs?.glamSkipped === 1, "分割で動かさなかった GLAM を 1 件と数える", sp.refs);

    console.log("\n[2] 統合（s1・s2 → 1 つ）");
    const gl2 = await call("POST", "/api/radiomics/glam/saved", { studyInstanceUid: M.studyUid, sourceSeriesUid: s1, maskSeriesUid: s2, label: "g-s1s2", analysis });
    const mg = await call("POST", "/api/dbadmin/series/merge", { studyUid: M.studyUid, sourceSeriesUids: [s1, s2], target: { seriesNumber: 20, seriesDescription: "統合" } });
    const T = mg.seriesInstanceUid as string;
    check(mg.moved === 8 && mg.failed === 0 && !!T && T !== s1 && T !== s2, "8 枚が統合先へ移った", mg);
    const where2 = await seriesOfSops();
    check(where2[first] === T && where2[last] === T, "前提: 実際の所属（一覧 API）は 2 枚とも統合先");
    const k2 = await keyImages(rep.id);
    check(k2[first] === T && k2[last] === T, "キー画像は 2 枚とも統合先を指す", k2);
    const g2 = await glamOf(gl2.id);
    check(g2.source === T && g2.mask === T, "GLAM（source＝s1・mask＝s2）は両方とも統合先へ付く", g2);
    const g0 = await glamOf(gl.id);
    check(g0.source === M.seriesUid && g0.mask === M.seriesUid, "最初の GLAM（元のシリーズを指す）は、もう存在しないシリーズのまま触らない");
  } finally {
    await driver.stop().catch(() => undefined);
  }
  if (summary() > 0) process.exitCode = 1;
}
await main();
