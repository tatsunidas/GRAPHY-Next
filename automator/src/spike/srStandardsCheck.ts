/*
 * 計測 SR の書き出し（画像参照・図形・概念コード・単位・追跡 UID・機器の名乗り・改訂版）の実アプリ（backend）検査。
 *
 * 実行:  cd automator && GRAPHY_AUTOMATOR_HTTP_PORT=18751 GRAPHY_AUTOMATOR_SCP_PORT=18752 GRAPHY_AUTOMATOR_VITE_PORT=18753 \
 *          timeout 600 npx tsx src/spike/srStandardsCheck.ts
 *
 * 合成 CT 8 枚を取り込み、REST で計測 SR・SEG・改訂版を作って、書き出したファイルを pydicom で読んで確かめる。
 * 途中で backend を止めて起動し直し（DB は消さない）、追跡 UID が同じ値で返ることも見る。
 * 画面（host API）を通す経路は含まない。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resetDb } from "../backend/dbReset.js";
import { DesktopDriver } from "../driver/desktopDriver.js";
import { importPaths } from "../fixtures/importFixtures.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT = path.join(AUTOMATOR_ROOT, ".results", "sr-standards-check");
const { check, summary } = createChecker();
type J = Record<string, any>;
const CT = "1.2.840.10008.5.1.4.1.1.2";
const SC = "1.2.840.10008.5.1.4.1.1.7";
// Windows は python3 が無く、pydicom は利用者領域にあるので -I を付けない（呼ぶのは自分の検査用スクリプトだけ）。
const PY = process.platform === "win32" ? { cmd: "python", pre: [] as string[] } : { cmd: "python3", pre: ["-I"] };

function py(script: string, args: string[]): string {
  const r = spawnSync(PY.cmd, [...PY.pre, path.join(import.meta.dirname, script), ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${script} が失敗: ${r.stderr}`);
  return r.stdout;
}

async function main(): Promise<void> {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const data = path.join(OUT, "data");
  const mf = path.join(OUT, "manifest.json");
  py("seriesRefsSynth.py", [data, mf]);
  const M = JSON.parse(fs.readFileSync(mf, "utf8")) as { patientId: string; studyUid: string; seriesUid: string; sops: string[] };
  const mk = () => new DesktopDriver({}, { extraElectronArgs: [`--user-data-dir=${path.join(OUT, "userdata")}`] });
  let driver = mk();
  let base = `http://127.0.0.1:${driver.ports.http}`;
  const raw = async (method: string, url: string, body?: unknown): Promise<Response> =>
    fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const call = async (method: string, url: string, body?: unknown): Promise<J> => {
    const r = await raw(method, url, body);
    if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${await r.text()}`);
    const t = await r.text();
    return t ? JSON.parse(t) : {};
  };
  /** 保管庫のファイルをそのまま取り、sha256 と pydicom の読みを返す。 */
  const fetchDump = async (sop: string, tag: string): Promise<{ sha: string; d: J }> => {
    const r = await raw("GET", `/api/instances/${sop}/file`);
    if (!r.ok) throw new Error(`GET /api/instances/${sop}/file → ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const f = path.join(OUT, `${tag}.dcm`);
    fs.writeFileSync(f, buf);
    return { sha: crypto.createHash("sha256").update(buf).digest("hex"), d: JSON.parse(py("srStandardsDump.py", [f])) };
  };
  const seriesOf = (d: J): string => d.seriesUid as string;

  const group = (value: number, uid?: string): J => ({
    trackingId: "L1", trackingUid: uid ?? null, findingText: "target", seriesInstanceUid: M.seriesUid, sopInstanceUid: M.sops[3],
    measurements: [{ type: "meanValue", value, unit: "HU" }, { type: "minValue", value: -10, unit: "HU" }, { type: "area", value: 2.25, unit: null }],
    shape: { graphicType: "POLYGON", points: [2, 2, 10, 2, 10, 8, 2, 8] },
  });
  const srReq = (g: J): J => ({ studyInstanceUid: M.studyUid, seriesDescription: "sr-standards", documentTitle: "t", groups: [g] });
  const segReq = (): J => ({
    studyInstanceUid: M.studyUid, seriesInstanceUid: M.seriesUid, rows: 16, columns: 16,
    imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacing: [1, 1], sliceThickness: 1, seriesDescription: "seg-standards",
    segments: [{ number: 1, label: "L1", frames: [{ sopInstanceUid: M.sops[3], imagePositionPatient: [0, 0, 3], mask: Buffer.alloc(256, 1).toString("base64") }], trackingId: "L1" }],
  });
  const findSop = async (series: string, sop: string): Promise<string> => {
    // 作った SR/SEG の SOP が属するシリーズを、シリーズ一覧から引く（応答の値は使わない）。
    const list = (await call("GET", `/api/studies/${M.studyUid}/series`)) as unknown as J[];
    for (const s of list) {
      const uid = s.seriesInstanceUid ?? s.seriesUid;
      const ins = (await call("GET", `/api/studies/${M.studyUid}/series/${uid}/instances`)) as unknown as J[];
      if (ins.some((i) => (i.sopInstanceUid ?? i.sopUid) === sop)) return uid;
    }
    return series;
  };

  try {
    await driver.start();
    await resetDb(driver.ports.http);
    const imp = await importPaths(driver.ports.http, [data]);
    check(imp.imported === 8 && imp.failed === 0, "合成 CT 8 枚を取り込めた", imp);

    // [1] 計測 SR
    const sr1 = await call("POST", "/api/sr/measurement-report", srReq(group(40.5)));
    const a = await fetchDump(sr1.sopInstanceUid, "sr1");
    check(a.d.imageRefs.length >= 1 && a.d.imageRefs.every((r: J) => r.cls === CT), "画像参照の SOP クラスが実クラス（CT Image Storage）", a.d.imageRefs);
    check(!a.d.imageRefs.some((r: J) => r.cls === SC), "Secondary Capture を書いていない");
    const poly = a.d.scoords.find((s: J) => s.type === "POLYLINE");
    check(!!poly && JSON.stringify(poly.data) === JSON.stringify([2.5, 2.5, 10.5, 2.5, 10.5, 8.5, 2.5, 8.5, 2.5, 2.5]), "多角形を閉じた POLYLINE で、座標は +0.5", poly);
    const code = (c: string) => a.d.nums.find((n: J) => n.code[0] === c && n.code[1] === "SCT");
    check(!!code("373098007") && code("373098007").value === "40.50", "平均が SCT 373098007・値 40.50", code("373098007"));
    check(!!code("255605001") && code("255605001").value === "-10.00", "最小が SCT 255605001・負の値", code("255605001"));
    check(!!code("42798000") && code("42798000").unit === "cm2", "面積が SCT 42798000・既定の単位 cm2", code("42798000"));
    check(code("373098007")?.unit === "[hnsf'U]" && code("373098007")?.unitMeaning === "Hounsfield unit", "単位が UCUM [hnsf'U]・名前は Hounsfield unit", code("373098007"));
    check(a.d.manufacturer === "Visionary Imaging Services, Inc." && a.d.model === "GRAPHY-Next" && a.d.software.length > 0 && a.d.serial === "",
      "名乗りが共通（製造番号なし）", { m: a.d.manufacturer, model: a.d.model, sw: a.d.software, sn: a.d.serial });
    check(a.d.verification === "UNVERIFIED", "検証フラグが UNVERIFIED");
    const uid1 = a.d.trackingUids[0] as string | undefined;
    check(!!uid1, "追跡 UID が書かれている", a.d.trackingUids);

    // 読み取り API でも新旧どちらの量として返る
    const srSeries = await findSop(sr1.seriesInstanceUid, sr1.sopInstanceUid);
    const doc = await call("GET", `/api/studies/${M.studyUid}/series/${srSeries}/instances/${sr1.sopInstanceUid}/sr`);
    check(doc.header.predecessors.length === 0, "通常の SR は前版の参照が空", doc.header.predecessors);

    // 負例: 保管庫に無い画像は断る
    const bad = group(1);
    bad.sopInstanceUid = "1.2.3.99.404";
    const rb = await raw("POST", "/api/sr/measurement-report", srReq(bad));
    check(rb.status === 400, "保管庫に無い画像の参照は 400", rb.status);
    const bu = group(1);
    bu.measurements = [{ type: "meanValue", value: 1, unit: "a b" }];
    const ru = await raw("POST", "/api/sr/measurement-report", srReq(bu));
    check(ru.status === 400, "UCUM にも注釈にもできない単位は 400", ru.status);

    // [2] SEG: 同じ追跡 ID → SR と同じ追跡 UID
    const seg = await call("POST", "/api/dicom/seg", segReq());
    const s1 = await fetchDump(seg.sopInstanceUid, "seg1");
    check(s1.d.segTracking.length === 1 && s1.d.segTracking[0].id === "L1" && s1.d.segTracking[0].uid === uid1, "SEG の TrackingUID が SR と同じ", { seg: s1.d.segTracking, sr: uid1 });
    check(s1.d.manufacturer === "Visionary Imaging Services, Inc." && s1.d.model === "GRAPHY-Next", "SEG の名乗りが共通", s1.d);

    // [3] 改訂版
    const rev = await call("POST", `/api/sr/measurement-report/${sr1.sopInstanceUid}/revision`, srReq(group(55.5)));
    check(rev.sopInstanceUid !== sr1.sopInstanceUid, "改訂版は新しい SOP インスタンス");
    const r2 = await fetchDump(rev.sopInstanceUid, "sr2");
    check(r2.d.predecessors.includes(sr1.sopInstanceUid), "Predecessor が前版を指す", r2.d.predecessors);
    check(r2.d.verification === "UNVERIFIED", "改訂版も UNVERIFIED");
    check(r2.d.trackingUids[0] === uid1, "改訂版の追跡 UID が前版と同じ", r2.d.trackingUids);
    check(r2.d.nums.some((n: J) => n.value === "55.50"), "改訂版は値が差し替わっている");
    const a2 = await fetchDump(sr1.sopInstanceUid, "sr1-again");
    check(a2.sha === a.sha, "前版のファイルのバイトが変わらない（sha256 一致）", { before: a.sha, after: a2.sha });
    const revSeries = await findSop(rev.seriesInstanceUid, rev.sopInstanceUid);
    const rdoc = await call("GET", `/api/studies/${M.studyUid}/series/${revSeries}/instances/${rev.sopInstanceUid}/sr`);
    check(rdoc.header.predecessors.length === 1 && rdoc.header.predecessors[0].sopInstanceUid === sr1.sopInstanceUid, "読み取り API が前版の参照を返す", rdoc.header.predecessors);
    const rn = await raw("POST", `/api/sr/measurement-report/${M.sops[0]}/revision`, srReq(group(1)));
    check(rn.status === 400, "SR でない画像は前版にできない（400）", rn.status);

    // [4] backend を止めて起動し直し（DB は消さない）→ 同じ追跡 ID は同じ追跡 UID
    await driver.stop();
    driver = mk();
    base = `http://127.0.0.1:${driver.ports.http}`;
    await driver.start();
    const seg2 = await call("POST", "/api/dicom/seg", segReq());
    const s2 = await fetchDump(seg2.sopInstanceUid, "seg2");
    check(s2.d.segTracking[0]?.uid === uid1, "再起動後も SEG の追跡 UID が同じ", { after: s2.d.segTracking, before: uid1 });
    const sr3 = await call("POST", "/api/sr/measurement-report", srReq(group(41)));
    const c = await fetchDump(sr3.sopInstanceUid, "sr3");
    check(c.d.trackingUids[0] === uid1, "再起動後も SR の追跡 UID が同じ", { after: c.d.trackingUids, before: uid1 });
    void seriesOf;
  } finally {
    await driver.stop().catch(() => {});
  }
  process.exitCode = summary();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
