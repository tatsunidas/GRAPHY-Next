const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpDicomSend, sendConfirmText, SEND_JOB_ID_RE, POLL_FAILURES } = require("./mcpDicomSend");
const { LISTED_STUDIES } = require("./mcpDbTransfer");
const { createProjector } = require("./mcpProjection");
const { createMcpDicomOps } = require("./mcpDicomOps");
const { confirmationsFor, defaults } = require("./mcpPrefs");
const { buildRecord } = require("./mcpAudit");
const T = require("./mcpTools");

const UID = "1.2.840.99.1.1";
const UID2 = "1.2.840.99.1.2";
const BACKEND_JOB = "0b6f4a52-1111-4222-8333-944455556666";
const AE = { aeTitle: "PACS_MAIN", host: "10.20.30.40", port: 11112, tls: true };
const HANDLE = `ae_${"1".repeat(16)}`;
const STUDY = { studyInstanceUid: UID, patientId: "PID-7788", patientName: "YAMADA^TARO", studyDate: "20260101", modality: "MR", studyDescription: "HEAD", numberOfInstances: 10 };
// backend・相手が返し得る、患者・接続先の入った文面。どれも外へ出てはいけない
const DIRTY = { error: "connect-failed", messages: ["10.20.30.40:11112 PID-7788 YAMADA^TARO 拒否されました"] };
const SECRETS = /10\.20\.30\.40|11112|PACS_MAIN|PID-7788|YAMADA|0b6f4a52/;
const NAMES = ["send_dicom_studies", "dicom_send_status", "dicom_send_cancel"];

const st = (state, o = {}) => ({ jobId: BACKEND_JOB, state, total: 10, sent: 0, failed: 0, connectFailed: false, error: null, messages: [], ...o });

// 乱数の ID は、漏れの検査の番号（11112 など）を偶然含むことがあるので、固定の形にする。
let idSeq = 0;
const testId = () => `dsj_${String(++idSeq).padStart(32, "f")}`;

function setup(o = {}) {
  const log = { asked: [], calls: [], audit: [] };
  const answers = [...(o.answers ?? [0])];
  const polls = [...(o.polls ?? [])];
  const x = createMcpDicomSend({
    describeStudies: async () => (o.missing ? null : o.studies ?? [STUDY]),
    destination: async (h) => {
      if (o.destinationThrows) throw new Error("x");
      return o.noDestination || h !== HANDLE ? null : o.ae ?? AE;
    },
    ask: o.ask ?? (async (opt, t) => { log.asked.push({ opt, t }); return { response: answers.shift() ?? 1 }; }),
    backend: async (method, path, opt) => {
      log.calls.push({ method, path, body: opt?.body });
      if (method === "POST" && path === "/api/dicom/send/jobs") return o.submit ?? { status: 200, json: st("QUEUED", { total: -1 }) };
      if (path.endsWith("/cancel")) return o.cancelReply ?? { status: 200, json: st("RUNNING") };
      const next = polls.length > 1 ? polls.shift() : polls[0];
      if (next instanceof Error) throw next;
      return next ?? { status: 200, json: st("DONE", { sent: 10 }) };
    },
    newId: testId,
    otherBusy: o.otherBusy,
    audit: (r) => log.audit.push(r),
    sleep: o.sleep ?? (async () => undefined),
  });
  return { x, log };
}
const req = { destination: HANDLE, studyUids: [UID] };
const posts = (log) => log.calls.filter((c) => c.method === "POST");
async function done(x, r) {
  await x.whenFinished(r.data.jobId);
  return (await x.run("sendStatus", { client: "c" }, { jobId: r.data.jobId })).data;
}

test("正例: すぐ jobId。確認 → 登録済みの宛先へジョブを投入。全部受け付けられると done。監査は AE 名・件数・結果だけ", async () => {
  const { x, log } = setup({ polls: [{ status: 200, json: st("RUNNING", { sent: 4 }) }, { status: 200, json: st("DONE", { sent: 10 }) }] });
  const r = await x.run("sendStudies", { client: "test-client" }, req);
  assert.equal(r.data.state, "awaiting-user");
  assert.match(r.data.jobId, SEND_JOB_ID_RE);
  const job = await done(x, r);
  assert.deepEqual(job, { jobId: r.data.jobId, state: "done", total: 10, sent: 10, failed: 0 });
  assert.equal(log.asked.length, 1);
  assert.equal(log.asked[0].opt.defaultId, 1);
  assert.equal(log.asked[0].opt.cancelId, 1);
  assert.deepEqual(posts(log).map((c) => c.path), ["/api/dicom/send/jobs"]);
  assert.deepEqual(posts(log)[0].body, { selections: [{ studyUid: UID, seriesUids: [] }], host: AE.host, port: AE.port, calledAet: AE.aeTitle, tls: true });
  assert.equal(log.audit.length, 1);
  assert.deepEqual(log.audit[0], { event: "dicom-send", client: "test-client", outcome: "done", destination: "PACS_MAIN", count: 10, includePhi: false });
  const rec = JSON.stringify(buildRecord(log.audit[0]));
  assert.doesNotMatch(rec, /10\.20\.30\.40|11112|PID-7788|YAMADA|1\.2\.840/);
});

test("確認の文面: 接続先・患者・注意が出る。13 件目以降は件数。制御文字は 1 行にする", () => {
  const many = Array.from({ length: LISTED_STUDIES + 3 }, (_, i) => ({ ...STUDY, patientId: `P${i}`, studyDescription: "a\nb‮" }));
  const t = sendConfirmText("x\ny", "AE\n1", { host: "h\nost", port: 104, tls: false }, many);
  assert.match(t.detail, /ほか 3 件/);
  assert.match(t.detail, /接続先: h ost:104（TLS なし）/);
  assert.match(t.detail, /元のまま送ります（匿名化しません）/);
  assert.match(t.detail, /送った画像は取り戻せません/);
  assert.match(t.detail, /保存する・ほかへ転送するかは、このアプリでは分かりません/);
  assert.match(t.detail, /自己申告で、確認できません/);
  assert.doesNotMatch(t.message + t.detail, /‮|x\ny|a\nb/);
  assert.match(t.message, /「x y」/);
  assert.match(t.message, new RegExp(`${many.length} 件（患者 ${many.length} 人・${many.length * 10} 枚）`));
  const one = sendConfirmText("c", "PACS_MAIN", { host: AE.host, port: AE.port, tls: true }, [STUDY]);
  assert.match(one.detail, /PID-7788 YAMADA\^TARO ／ 20260101 MR/);
  assert.match(one.detail, /TLS あり/);
});

test("負例: 断る・答えない（既定の取り消し）と、backend に何も出ない。投入前に中止しても同じ", async () => {
  for (const answers of [[1], []]) {
    const { x, log } = setup({ answers });
    const r = await x.run("sendStudies", { client: "c" }, req);
    assert.equal((await done(x, r)).state, "declined");
    assert.equal(log.calls.length, 0, "backend に何も出ない");
    assert.equal(log.audit[0].outcome, "declined");
  }
  let release;
  const gate = new Promise((res) => { release = res; });
  const { x, log } = setup({ ask: async () => { await gate; return { response: 0 }; } });
  const r = await x.run("sendStudies", { client: "c" }, req);
  const c = await x.run("sendCancel", { client: "c" }, { jobId: r.data.jobId });
  assert.equal(c.ok, true);
  release();
  assert.equal((await done(x, r)).state, "cancelled");
  assert.equal(log.calls.length, 0, "確認の後に許可されても、中止済みなら送らない");
});

test("確認の前に、宛先と検査を手元で確かめる（偽の札・登録が無い・検査が無い）。確認は出さず、枠も残さない", async () => {
  for (const [o, d, err] of [
    [{}, { destination: `ae_${"2".repeat(16)}`, studyUids: [UID] }, "unknown-destination"],
    [{ noDestination: true }, req, "unknown-destination"],
    [{}, { destination: "PACS_MAIN", studyUids: [UID] }, "unknown-destination"],
    [{ missing: true }, req, "study-not-found"],
    [{ destinationThrows: true }, req, "backend-unreachable"],
    [{ ae: { ...AE, host: "" } }, req, "unknown-destination"],
    [{ ae: { ...AE, port: 70000 } }, req, "unknown-destination"],
    [{}, { destination: HANDLE, studyUids: [] }, "bad-arg:studies"],
    [{}, { destination: HANDLE, studyUids: Array.from({ length: 21 }, (_, i) => `1.2.${i}`) }, "bad-arg:studies"],
  ]) {
    const { x, log } = setup(o);
    const r = await x.run("sendStudies", { client: "c" }, d);
    assert.deepEqual([r.ok, r.error], [false, err]);
    assert.equal(log.asked.length, 0);
    assert.equal(log.calls.length, 0);
    assert.equal(x.busy(), false, "枠を残さない");
  }
});

test("同時の依頼は busy（自分の進行中・ほかの転送の進行中）。終わったら次を受ける", async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const { x } = setup({ ask: async () => { await gate; return { response: 1 }; } });
  const a = await x.run("sendStudies", { client: "c" }, req);
  assert.equal(a.ok, true);
  assert.deepEqual(await x.run("sendStudies", { client: "c" }, req), { ok: false, error: "busy" });
  release();
  await done(x, a);
  assert.equal((await x.run("sendStudies", { client: "c" }, req)).ok, true);
  const { x: y, log } = setup({ otherBusy: () => true });
  assert.deepEqual(await y.run("sendStudies", { client: "c" }, req), { ok: false, error: "busy" });
  assert.equal(log.asked.length, 0);
});

test("done は全件が受け付けられたときだけ。一部なら incomplete、1 枚も無ければ failed", async () => {
  const run = async (final, extra = {}) => {
    const { x } = setup({ polls: [{ status: 200, json: final }], ...extra });
    return done(x, await x.run("sendStudies", { client: "c" }, req));
  };
  assert.equal((await run(st("DONE", { sent: 10 }))).state, "done");
  const part = await run(st("DONE", { sent: 8, failed: 2 }));
  assert.deepEqual([part.state, part.sent, part.failed], ["incomplete", 8, 2]);
  assert.equal((await run(st("DONE", { sent: 9, failed: 0 }))).state, "incomplete", "数が合わないものは done にしない");
  const lost = await run(st("FAILED", { sent: 3, failed: 7, error: "connect-failed", connectFailed: true }));
  assert.deepEqual([lost.state, lost.error, lost.sent], ["incomplete", "connect-failed", 3]);
  const cf = await run(st("FAILED", { error: "connect-failed", connectFailed: true, messages: DIRTY.messages }));
  assert.deepEqual([cf.state, cf.error], ["failed", "connect-failed"]);
  assert.equal((await run(st("FAILED", { failed: 10, error: "nothing-sent" }))).error, "nothing-sent");
  assert.equal((await run(st("FAILED", { error: "接続できません 10.20.30.40:11112" }))).error, "internal", "知らない文字列は持ち出さない");
  assert.equal((await run(st("CANCELLED", { sent: 4 }))).state, "cancelled");
});

test("状況の追跡が途切れたとき: 404 は job-lost、続けて失敗すると backend-unreachable。監査に件数を書かない", async () => {
  const lost = setup({ polls: [{ status: 404, json: null }] });
  const a = await done(lost.x, await lost.x.run("sendStudies", { client: "c" }, req));
  assert.deepEqual([a.state, a.error], ["failed", "job-lost"]);
  assert.equal(lost.log.audit[0].count, undefined);
  const down = setup({ polls: [new Error("ECONNREFUSED")] });
  const b = await done(down.x, await down.x.run("sendStudies", { client: "c" }, req));
  assert.deepEqual([b.state, b.error], ["failed", "backend-unreachable"]);
  assert.equal(down.log.calls.filter((c) => c.method === "GET").length, POLL_FAILURES);
  // 1 回の失敗では諦めない
  const flaky = setup({ polls: [new Error("x"), { status: 200, json: st("DONE", { sent: 10 }) }] });
  assert.equal((await done(flaky.x, await flaky.x.run("sendStudies", { client: "c" }, req))).state, "done");
  const rejected = setup({ submit: { status: 400, json: { message: "宛先が不正です 10.20.30.40" } } });
  const rj = await done(rejected.x, await rejected.x.run("sendStudies", { client: "c" }, req));
  assert.deepEqual([rj.state, rj.error], ["failed", "backend-rejected"]);
  assert.doesNotMatch(JSON.stringify(rj), SECRETS);
});

test("中止（確定）: 中止の依頼が backend に届き、CANCELLED になる。以後 sent は増えない", async () => {
  const log = { calls: [], audit: [] };
  let cancelled = false;
  let jobId;
  const x = createMcpDicomSend({
    describeStudies: async () => [STUDY],
    destination: async () => AE,
    ask: async () => ({ response: 0 }),
    backend: async (method, path, opt) => {
      log.calls.push({ method, path, body: opt?.body });
      if (path.endsWith("/cancel")) { cancelled = true; return { status: 200, json: st("RUNNING", { sent: 3 }) }; }
      if (method === "POST") return { status: 200, json: st("QUEUED", { total: -1 }) };
      return { status: 200, json: cancelled ? st("CANCELLED", { sent: 3 }) : st("RUNNING", { sent: 3 }) };
    },
    audit: (r) => log.audit.push(r),
    sleep: async () => {
      if (!cancelled) {
        const c = await x.run("sendCancel", { client: "c" }, { jobId });
        assert.equal(c.ok, true);
      }
    },
  });
  const r = await x.run("sendStudies", { client: "c" }, req);
  jobId = r.data.jobId;
  const job = await done(x, r);
  assert.deepEqual(job, { jobId, state: "cancelled", total: 10, sent: 3, failed: 0 });
  assert.equal(log.calls.filter((c) => c.path.endsWith("/cancel")).length, 1);
  assert.equal(log.audit[0].count, 3);
  // 終わったジョブへの中止は何もしない
  const again = await x.run("sendCancel", { client: "c" }, { jobId });
  assert.equal(again.data.state, "cancelled");
  assert.equal(log.calls.filter((c) => c.path.endsWith("/cancel")).length, 1);
});

test("中止の依頼が backend に届かなかったら cancel-failed（止まったと言わない）。偽・形の違う jobId は job-not-found", async () => {
  let x;
  let jobId;
  let result;
  let stop = false;
  x = createMcpDicomSend({
    describeStudies: async () => [STUDY],
    destination: async () => AE,
    ask: async () => ({ response: 0 }),
    backend: async (method, path) => {
      if (path.endsWith("/cancel")) return { status: 500, json: null };
      if (method === "POST") return { status: 200, json: st("QUEUED", { total: -1 }) };
      return { status: 200, json: stop ? st("DONE", { sent: 10 }) : st("RUNNING", { sent: 1 }) };
    },
    audit: () => {},
    sleep: async () => {
      if (result === undefined) result = await x.run("sendCancel", { client: "c" }, { jobId });
      stop = true;
    },
  });
  const r = await x.run("sendStudies", { client: "c" }, req);
  jobId = r.data.jobId;
  await done(x, r);
  assert.deepEqual(result, { ok: false, error: "cancel-failed" });
  for (const id of ["dsj_" + "0".repeat(32), "../x", 5, undefined]) assert.deepEqual(await x.run("sendCancel", { client: "c" }, { jobId: id }), { ok: false, error: "job-not-found" });
  assert.deepEqual(await x.run("sendStatus", { client: "c" }, { jobId: "x" }), { ok: false, error: "job-not-found" });
});

test("エラー文・messages・接続先は、状況・射影・監査のどこにも出ない", async () => {
  const dirty = st("FAILED", { sent: 0, failed: 10, ...DIRTY, host: AE.host, port: AE.port, calledAet: AE.aeTitle });
  const { x, log } = setup({ polls: [{ status: 200, json: dirty }] });
  const r = await x.run("sendStudies", { client: "c" }, req);
  const job = await done(x, r);
  // auditDestination は main の中だけ（mcpBridge が外す）。AI に返すのは data だけ。監査には AE 名だけが残る
  assert.doesNotMatch(JSON.stringify(r.data) + JSON.stringify(job), SECRETS);
  assert.doesNotMatch(JSON.stringify(log.audit), /10\.20\.30\.40|11112|PID-7788|YAMADA|0b6f4a52/);
  const P = createProjector({ includePhi: true });
  for (const name of NAMES) {
    const out = T.projectResult(name, { ...job, ...DIRTY, host: AE.host, destination: AE.aeTitle, patientName: "YAMADA^TARO", total: 10, sent: 0, failed: 10 }, P);
    assert.deepEqual(Object.keys(out).sort(), ["error", "failed", "jobId", "sent", "state", "total"]);
    assert.doesNotMatch(JSON.stringify(out), SECRETS);
  }
  assert.deepEqual(T.projectResult("dicom_send_status", { jobId: "x", state: "running", error: "10.20.30.40:1", total: -1, sent: "9" }, P), { jobId: "x", state: "running" });
});

test("tools: 設定オフでは一覧に出ず、呼んでも拒否（ほかの許可では開かない）", () => {
  const others = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowDbTransfer: true, allowPacsQuery: true };
  const on = { ...defaults(), allowDicomSend: true };
  const P = createProjector({ includePhi: false });
  const handle = P.ref("study", UID);
  const jobId = `dsj_${"0".repeat(32)}`;
  const args = { send_dicom_studies: { destination: HANDLE, studies: [handle] }, dicom_send_status: { jobId }, dicom_send_cancel: { jobId } };
  for (const name of NAMES) {
    assert.ok(!T.listTools(others).some((t) => t.name === name), name);
    assert.ok(T.listTools(on).some((t) => t.name === name), name);
    assert.deepEqual(T.buildRequest(name, args[name], { projector: P, prefs: others }), { error: "dicom-send-disabled" });
  }
  assert.deepEqual(confirmationsFor(defaults(), { allowDicomSend: true }), ["allowDicomSend"]);
  assert.equal(defaults().allowDicomSend, false);
});

test("tools: 引数の検査 — 宛先は札だけ。host・port・AE 名・フォルダは受け付けない。偽の札・21 件・重複", () => {
  const on = { ...defaults(), allowDicomSend: true };
  const P = createProjector({ includePhi: false });
  const handle = P.ref("study", UID);
  const ctx = { projector: P, prefs: on };
  assert.deepEqual(T.buildRequest("send_dicom_studies", { destination: HANDLE, studies: [handle, handle] }, ctx), { main: { kind: "sendStudies", destination: HANDLE, studyUids: [UID] } });
  for (const k of ["host", "port", "aeTitle", "calledAet", "tls", "path", "transferSyntax", "keyImagesOnly", "anonymize"]) {
    assert.deepEqual(T.buildRequest("send_dicom_studies", { destination: HANDLE, studies: [handle], [k]: "x" }, ctx), { error: `unknown-arg:${k}` }, k);
  }
  for (const d of ["PACS_MAIN", "10.20.30.40", "ae_zz", "../x", `AE_${"1".repeat(16)}`]) {
    assert.deepEqual(T.buildRequest("send_dicom_studies", { destination: d, studies: [handle] }, ctx), { error: "unknown-destination" }, d);
  }
  for (const v of [UID, "st_0000000000000000", "../x"]) assert.deepEqual(T.buildRequest("send_dicom_studies", { destination: HANDLE, studies: [v] }, ctx), { error: "unknown-handle:studies" }, v);
  assert.equal(T.buildRequest("send_dicom_studies", { destination: HANDLE, studies: [] }, ctx).error, "bad-arg:studies");
  assert.equal(T.buildRequest("send_dicom_studies", { destination: HANDLE, studies: Array.from({ length: 21 }, () => handle) }, ctx).error, "bad-arg:studies");
  assert.equal(T.buildRequest("send_dicom_studies", { studies: [handle] }, ctx).error, "missing-arg:destination");
  assert.equal(T.buildRequest("dicom_send_status", { jobId: BACKEND_JOB }, ctx).error, "bad-arg:jobId");
  assert.equal(T.buildRequest("dicom_send_cancel", { jobId: `dio_${"0".repeat(32)}` }, ctx).error, "bad-arg:jobId");
  // 拒否リストは緩めていない（AI が組める backend の要求にならない）
  for (const [m, p] of [["POST", "/api/dicom/send/jobs"], ["GET", `/api/dicom/send/jobs/${BACKEND_JOB}`], ["POST", `/api/dicom/send/jobs/${BACKEND_JOB}/cancel`], ["POST", "/api/dicom/send"]]) {
    assert.equal(T.checkBackendCall(m, p).ok, false, p);
  }
  assert.ok(T.DENIED.some((re) => re.test("/api/dicom/send/jobs")));
});

test("宛先の札は mcpDicomOps の一覧と同じ（AE 名・接続先は一覧に出ない）", async () => {
  const ops = createMcpDicomOps({
    backend: async () => ({ status: 200, json: [{ aeTitle: "PACS_MAIN", host: "10.20.30.40", port: 11112, tls: true }] }),
  });
  const list = await ops.run("dicomDestinations", { client: "c" }, {});
  const h = list.data.destinations[0].destination;
  assert.doesNotMatch(JSON.stringify(list), /10\.20\.30\.40|11112/);
  const log = { calls: [], asked: [] };
  const x = createMcpDicomSend({
    describeStudies: async () => [STUDY],
    destination: ops.destination,
    ask: async (opt) => { log.asked.push(opt); return { response: 1 }; },
    backend: async (m, p, o) => { log.calls.push({ m, p, o }); return { status: 200, json: [] }; },
    audit: () => {},
  });
  const r = await x.run("sendStudies", { client: "c" }, { destination: h, studyUids: [UID] });
  assert.equal(r.ok, true);
  await x.whenFinished(r.data.jobId);
  assert.match(log.asked[0].detail, /10\.20\.30\.40:11112（TLS あり）/);
  assert.doesNotMatch(JSON.stringify(r.data), SECRETS);
});
