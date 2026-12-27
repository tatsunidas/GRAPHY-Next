/*
 * スタディ検索の規則（モダリティの複数選択・患者名の部分一致・性別・生年月日・シリーズの並び）と、
 * 取り込みの並列度・保管の確認（Storage Commitment）の実アプリ（backend）検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *          timeout 600 npx tsx src/spike/searchRulesCheck.ts
 *
 * 合成データ（4 患者・4 検査）を取り込み、REST で検索して件数と並びを確かめる。取り込みの並列度は 1 と 6 で同じ結果になること、
 * 保管の確認は自局 SCP（Storage Commitment に対応しない相手）へ送って「要求できず」になることを見る。
 * 相手が対応して結果を返す経路は backend の単体試験（dcm4che の相手役）で確かめている。画面は含まない。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "search-rules-check");
const { check, summary } = createChecker();
type J = Record<string, any>;
const PY = process.platform === "win32" ? { cmd: "python", pre: [] as string[] } : { cmd: "python3", pre: ["-I"] };

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const mf = path.join(OUT, "manifest.json");
  const r = spawnSync(PY.cmd, [...PY.pre, path.join(import.meta.dirname, "searchRulesSynth.py"), path.join(OUT, "data"), mf], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`合成データの作成に失敗: ${r.stderr}`);
  const M = JSON.parse(fs.readFileSync(mf, "utf8")) as {
    studies: { patientId: string; sex: string; birth: string; modality: string; studyUid: string }[];
    searchDir: string; s1ExpectedSeriesOrder: string[]; par: { parA: string; parB: string };
  };
  const driver = new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  const base = `http://127.0.0.1:${driver.ports.http}`;
  const call = async (method: string, url: string, body?: unknown): Promise<any> => {
    const res = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
    const t = await res.text();
    return t ? JSON.parse(t) : {};
  };
  const q = async (qs: string): Promise<string[]> => ((await call("GET", `/api/studies?${qs}`)) as J[]).map((s) => s.patientId).sort();
  const ids = (...sel: number[]): string[] => sel.map((i) => M.studies[i].patientId).sort();

  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [M.searchDir]);
    check(imp.imported === 7 && imp.failed === 0, "検索用の合成データ 7 枚を取り込めた", imp);

    // [1] モダリティの複数選択は「どれかを含む」（OR）。AND なら 0 件
    check(JSON.stringify(await q("modality=CT,MR")) === JSON.stringify(ids(0, 1, 3)), "CT,MR を選ぶと CT か MR の検査（OR）", await q("modality=CT,MR"));
    check(JSON.stringify(await q("modality=CT")) === JSON.stringify(ids(0, 3)), "CT だけなら CT の検査");
    check(JSON.stringify(await q("modality=PT,MR")) === JSON.stringify(ids(1, 2)), "PT,MR を選ぶと PT か MR の検査");

    // [2] 患者名は大文字小文字を無視した部分一致
    check(JSON.stringify(await q("patientName=yama")) === JSON.stringify(ids(0, 1)), "yama で YAMADA^TARO と yamada^hanako の 2 件（大文字小文字無視の部分一致）", await q("patientName=yama"));
    check((await q("patientName=ZZZ")).length === 0, "一致しない文字は 0 件（負例）");

    // [3] 性別・生年月日
    check(JSON.stringify(await q("patientSex=F")) === JSON.stringify(ids(1, 2)), "性別 F は 2 件", await q("patientSex=F"));
    check(JSON.stringify(await q("patientBirthDate=19900101-")) === JSON.stringify(ids(2, 3)), "生年月日 19900101- は 1990 年以降の 2 件");
    check(JSON.stringify(await q("patientBirthDate=19800615")) === JSON.stringify(ids(1)), "生年月日の 1 日指定は 1 件");
    check(JSON.stringify(await q("patientSex=F&patientBirthDate=19900101-")) === JSON.stringify(ids(2)), "性別 F かつ 1990 年以降は 1 件");
    check((await q("patientSex=M&patientBirthDate=19900101-&modality=PT")).length === 0, "合わない組み合わせは 0 件（負例）");
    const bad = await fetch(`${base}/api/studies?patientSex=X`);
    check(bad.status >= 400, "不正な性別は拒否される", bad.status);

    // [4] シリーズの並び: 番号の昇順・番号なしは 0 扱い（取り込みが 0 で保存）・同値は UID。繰り返しても同じ
    const order = async (): Promise<string[]> => ((await call("GET", `/api/studies/${M.studies[0].studyUid}/series`)) as J[]).map((s) => s.seriesInstanceUid);
    const o1 = await order();
    const full = (await call("GET", `/api/studies/${M.studies[0].studyUid}/series`)) as J[];
    check(JSON.stringify(o1) === JSON.stringify(M.s1ExpectedSeriesOrder), "シリーズの並びが 番号昇順・番号なしは 0 扱い・同値は UID 順", { got: full.map((s) => [String(s.seriesInstanceUid).slice(-6), s.seriesNumber]), want: M.s1ExpectedSeriesOrder.map((u) => u.slice(-6)) });
    check(JSON.stringify(await order()) === JSON.stringify(o1), "再読み込みしても同じ順");

    // [5] 取り込みの並列度: 1 と 6 で結果が同じ。設定は再起動なしで次の取り込みから効く
    await call("PUT", "/api/settings", { "import.parallelism": "1" });
    const a = await importPaths(driver.ports.http, [M.par.parA]);
    await call("PUT", "/api/settings", { "import.parallelism": "6" });
    const b = await importPaths(driver.ports.http, [M.par.parB]);
    check(a.imported === 24 && a.skipped === 1 && a.failed === 0, "並列数 1: 24 件取り込み・DICOM でない 1 件はスキップ", a);
    check(b.imported === a.imported && b.skipped === a.skipped && b.failed === a.failed, "並列数 6 でも件数が同じ", { one: a, six: b });
    const all = (await call("GET", "/api/studies")) as J[];
    check(all.length === 4 + 4, "索引の検査数が合う（4 + 2 + 2）", all.length);
    check(all.filter((s) => String(s.patientId).startsWith("par")).every((s) => s.numberOfInstances === 12), "並列で取り込んだ各検査が 12 枚そろっている");

    // [6] 保管の確認: Storage Commitment に対応しない相手（自局 SCP）へ要求すると、送信は成功し、確認は「要求できず」
    const scp = await call("GET", "/api/dicom/scp");
    const ledgerBefore = ((await call("GET", "/api/dicom/storage-commitments")) as J[]).length;
    const sent = await call("POST", "/api/dicom/send", {
      selections: [{ studyUid: M.studies[3].studyUid, seriesUids: [] }], host: "127.0.0.1", port: scp.port, calledAet: scp.aeTitle,
      callingAet: "SPIKE", tls: false, requestCommitment: true,
    });
    check(sent.sent === 1 && sent.failed === 0, "対応しない相手でも、送信そのものは成功する", sent);
    check(typeof sent.commitmentTransactionUid === "string", "保管の確認を要求した（Transaction UID が返る）", sent);
    const led = await call("GET", `/api/dicom/storage-commitments/${sent.commitmentTransactionUid}`);
    check(led.status === "REQUEST_FAILED", "対応しない相手では「要求できず」になる（確約扱いにしない）", led);
    const none = await call("POST", "/api/dicom/send", {
      selections: [{ studyUid: M.studies[3].studyUid, seriesUids: [] }], host: "127.0.0.1", port: scp.port, calledAet: scp.aeTitle,
      callingAet: "SPIKE", tls: false,
    });
    check(none.commitmentTransactionUid == null, "既定（要求しない）では確認を要求しない", none);
    const list = (await call("GET", "/api/dicom/storage-commitments")) as J[];
    check(list.length === ledgerBefore + 1, "台帳は要求した 1 件だけ増える（要求しない送信では増えない）", { before: ledgerBefore, after: list.length });
  } finally {
    await driver.stop().catch(() => {});
  }
  process.exitCode = summary();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
