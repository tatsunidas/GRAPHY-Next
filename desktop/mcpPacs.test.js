// `node --test`。MCP の PACS の照会と取り寄せ。正例（通る）と負例（落ちる）の両方を持つ。
const test = require("node:test");
const assert = require("node:assert/strict");

const { createMcpPacs, verdict, matchKeysOf, retrieveConfirmText, PACS_STUDY_RE, PACS_SERIES_RE, PACS_JOB_ID_RE, QUERY_RATE, FIND_TIMEOUT_MS, MAX_STUDIES } = require("./mcpPacs");
const { createMcpDicomOps } = require("./mcpDicomOps");
const { createProjector } = require("./mcpProjection");
const { defaults } = require("./mcpPrefs");
const T = require("./mcpTools");

const AES = [
  { aeTitle: "PACS1", host: "pacs-host.example.test", port: 11112, tls: false, find: null },
  { aeTitle: "ARCHIVE", host: "10.20.30.40", port: 2762, tls: true },
];
const LOCAL_UID = "1.2.840.99.100.1";
const UID = (n) => `1.2.840.99.200.${n}`;
const SUID = (n) => `1.2.840.99.300.${n}`;
const row = (n, o = {}) => ({
  studyInstanceUid: UID(n),
  patientId: "PID-7788",
  patientName: "YAMADA^TARO",
  patientBirthDate: "19610417",
  patientSex: "M",
  studyDate: `2020010${n}`,
  studyDescription: "SECRET-HEAD",
  accessionNumber: "ACC-5566",
  modality: "CT",
  numberOfStudyRelatedSeries: 2,
  numberOfStudyRelatedInstances: 10,
  ...o,
});
// 相手・backend が返し得る、外へ出てはいけない値
const SECRETS = /PID-7788|YAMADA|19610417|SECRET-HEAD|ACC-5566|1\.2\.840|2020010|pacs-host|10\.20\.30\.40|Connection refused|SECRET-SERIES/;
const NAMES = ["pacs_find_studies", "pacs_find_series", "pacs_retrieve_submit", "pacs_retrieve_status", "pacs_retrieve_cancel"];
const ON = { ...defaults(), allowPacsQuery: true };

function setup(o = {}) {
  const log = { calls: [], asked: [], audit: [] };
  const local = new Map(Object.entries(o.local ?? {})); // "studyUid|seriesUid" → 枚数
  const jobs = [];
  const answers = [...(o.answers ?? [0])];
  const backend = async (method, path, opts) => {
    log.calls.push({ method, path, body: opts?.body, query: opts?.query, timeoutMs: opts?.timeoutMs });
    const ok = (json) => ({ status: 200, json });
    if (path === "/api/dicom/remote-aes") return ok(o.aes ?? AES);
    if (path === "/api/studies") return ok([{ studyInstanceUid: LOCAL_UID, patientId: o.localPatientId ?? "PID-7788", patientName: "YAMADA^TARO" }]);
    if (path === "/api/dicom/qr/find-studies") return o.findReply ?? ok(o.rows ?? [row(1), row(3), row(2)]);
    if (path === "/api/dicom/qr/find-series") {
      return ok(o.series ?? [{ seriesInstanceUid: SUID(1), modality: "CT", seriesNumber: 1, seriesDescription: "SECRET-SERIES", numberOfSeriesRelatedInstances: 4 }]);
    }
    if (path === "/api/dicom/scp") return ok({ running: typeof o.running === "function" ? o.running() : (o.running ?? true) });
    if (path === "/api/dicom/receive-anonymize") return ok({ enabled: o.anonymize ?? false });
    if (path === "/api/dicom/qr/stored") {
      if (o.storedFails) return { status: 500, json: null };
      const q = opts.body[0];
      return ok([{ ...q, storedCount: local.get(`${q.studyUid}|${q.seriesUid ?? ""}`) ?? 0 }]);
    }
    if (path === "/api/dicom/qr/retrieve") {
      if (o.retrieveReply) return o.retrieveReply;
      jobs.push(opts.body);
      return ok({ jobId: `qrjob-${jobs.length}` });
    }
    const m = /^\/api\/dicom\/qr\/retrieve\/qrjob-(\d+)$/.exec(path);
    if (m) {
      if (o.lost) return { status: 404, json: { message: "unknown jobId" } };
      const body = jobs[Number(m[1]) - 1];
      const result = (o.onRetrieve ?? (() => ({ arrive: body.expected })))(body, Number(m[1]));
      if (result.pending) return ok({ done: false, success: false });
      const key = `${body.studyUid}|${body.seriesUid ?? ""}`;
      local.set(key, Math.max(local.get(key) ?? 0, result.arrive));
      return ok({ done: true, success: result.success ?? true, phase: "done", message: "Connection refused 10.20.30.40" });
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  const dicom = createMcpDicomOps({ backend });
  const pacs = createMcpPacs({
    backend,
    destination: dicom.destination,
    destinationByTitle: dicom.destinationByTitle,
    ask: o.ask ?? (async (opt, t) => { log.asked.push({ opt, t }); return { response: answers.shift() ?? 1 }; }),
    otherBusy: o.otherBusy,
    audit: (r) => log.audit.push(r),
    sleep: o.sleep ?? (async () => undefined),
    now: o.now,
  });
  const run = (kind, desc) => pacs.run(kind, { client: "c1" }, desc);
  const destinations = async () => (await dicom.run("dicomDestinations", { client: "c1" }, {})).data.destinations.map((d) => d.destination);
  return { pacs, log, run, destinations, local };
}

const posts = (log, path) => log.calls.filter((c) => c.path === path);
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

/** ツールの引数 → buildRequest → mcpPacs → 射影（bridge と同じ流れ）。 */
async function tool(s, projector, name, args, prefs = ON) {
  const req = T.buildRequest(name, args, { projector, prefs });
  if (req.error) return { ok: false, error: req.error };
  const m = await s.run(req.main.kind, req.main);
  if (!m.ok) return m;
  return { ok: true, result: T.projectResult(name, m.data, projector), auditDestination: m.auditDestination };
}

async function found(s, projector = createProjector({ includePhi: false })) {
  const [destination] = await s.destinations();
  return { destination, projector, studies: (await tool(s, projector, "pacs_find_studies", { destination, studyDateFrom: "20200101" })).result.studies };
}
async function finished(s, r) {
  await s.pacs.whenFinished(r.data.jobId);
  return (await s.run("pacsStatus", { jobId: r.data.jobId })).data;
}
const items = (n, studies) => studies.slice(0, n).map((x) => x.pacsStudy);

test("tools: 設定オフでは一覧に出ず pacs-disabled。拒否リストは緩めていない", () => {
  const off = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowDbTransfer: true };
  const ctx = { projector: createProjector({ includePhi: false }), prefs: off };
  for (const name of NAMES) {
    assert.equal(T.listTools(off).some((t) => t.name === name), false, name);
    assert.equal(T.listTools(ON).some((t) => t.name === name), true, name);
    assert.deepEqual(T.buildRequest(name, {}, ctx), { error: "pacs-disabled" });
  }
  for (const p of ["/api/dicom/qr/find-studies", "/api/dicom/qr/retrieve", "/api/dicom/qr/stored", "/api/dicom/qr/move"]) assert.equal(T.checkBackendCall("POST", p).ok, false, p);
});

test("tools: 負例 — 行き先・host・UID の引数は受けない", () => {
  const ctx = { projector: createProjector({ includePhi: true }), prefs: { ...ON, includePhi: true } };
  for (const k of ["destAet", "destination", "host", "port", "calledAet", "moveDestination"]) {
    assert.deepEqual(T.buildRequest("pacs_retrieve_submit", { items: [`qs_${"0".repeat(16)}`], [k]: "OTHER" }, ctx), { error: `unknown-arg:${k}` });
  }
  const destination = `ae_${"0".repeat(16)}`;
  for (const k of ["host", "port", "matchKeys", "studyUid", "accessionNumber"]) {
    assert.deepEqual(T.buildRequest("pacs_find_studies", { destination, studyDateFrom: "20200101", [k]: "x" }, ctx), { error: `unknown-arg:${k}` });
  }
  for (const v of [LOCAL_UID, "st_0", `qs_${"Z".repeat(16)}`]) {
    assert.deepEqual(T.buildRequest("pacs_retrieve_submit", { items: [v] }, ctx), { error: "unknown-handle:items" });
    assert.deepEqual(T.buildRequest("pacs_find_series", { pacsStudy: v }, ctx), { error: "unknown-handle:pacsStudy" });
  }
  assert.deepEqual(T.buildRequest("pacs_retrieve_submit", { items: [] }, ctx), { error: "bad-arg:items" });
  assert.deepEqual(T.buildRequest("pacs_retrieve_submit", { items: Array(21).fill(`qs_${"0".repeat(16)}`) }, ctx), { error: "bad-arg:items" });
});

test("find: 負例 — 絞り込みの無い照会・全員に一致する指定・危ない文字は、通信せずに断る", async () => {
  const s = setup();
  const [destination] = await s.destinations();
  const P = createProjector({ includePhi: true });
  const prefs = { ...ON, includePhi: true };
  const cases = [
    [{}, "filter-required"],
    [{ modality: "CT" }, "filter-required"],
    [{ studyDateTo: "20200101" }, "filter-required"],
    [{ modality: "CT", studyDateTo: "20200101" }, "filter-required"],
    ...["*", "**", "?", "  ", "", "*^*", "a\\b", 'x" & calc & "', "%PATH%", "a|b"].flatMap((v) => [[{ patientId: v }, "bad-arg:patientId"], [{ patientName: v }, "bad-arg:patientName"]]),
    [{ studyDateFrom: "2020-01-01" }, "bad-arg:studyDateFrom"],
    [{ studyDateFrom: "*" }, "bad-arg:studyDateFrom"],
    [{ studyDateFrom: "20200101", modality: "C*" }, "bad-arg:modality"],
    [{ study: P.ref("study", LOCAL_UID), patientId: "x" }, "bad-arg:study"],
  ];
  for (const [args, error] of cases) assert.deepEqual(await tool(s, P, "pacs_find_studies", { destination, ...args }, prefs), { ok: false, error }, JSON.stringify(args));
  assert.equal(posts(s.log, "/api/dicom/qr/find-studies").length, 0);
  // 患者の指定は includePhi のときだけ
  assert.deepEqual(await tool(s, createProjector({ includePhi: false }), "pacs_find_studies", { destination, patientId: "PID-7788" }), { ok: false, error: "phi-disabled:patientId" });
  // 正例: 同じ口で、まともな指定は通る
  assert.equal((await tool(s, P, "pacs_find_studies", { destination, patientId: "PID-7788" }, prefs)).ok, true);
  assert.deepEqual(posts(s.log, "/api/dicom/qr/find-studies")[0].body, { host: "pacs-host.example.test", port: 11112, calledAet: "PACS1", tls: false, matchKeys: { PatientID: "*PID-7788*" } });
});

test("find: 条件の作り方は画面（filtersToMatchKeys）と同じ。宛先の一致方法に従う", () => {
  assert.deepEqual(matchKeysOf({ patientId: "a", patientName: "b", modality: "CT", studyDateFrom: "20200101" }), { PatientID: "*a*", PatientName: "*b*", ModalitiesInStudy: "CT", StudyDate: "20200101-" });
  assert.deepEqual(matchKeysOf({ patientId: "a", studyDateTo: "20200101" }, "prefix"), { PatientID: "a*", StudyDate: "-20200101" });
  assert.deepEqual(matchKeysOf({ patientId: "a", studyDateFrom: "20200101", studyDateTo: "20200101" }, "exact"), { PatientID: "a", StudyDate: "20200101" });
});

test("find: study の指定は患者 ID の完全一致。別の患者の行は落とす。照会は長く待つ", async () => {
  const s = setup({ rows: [row(1), row(2, { patientId: "PID-77880" }), row(3)] });
  const [destination] = await s.destinations();
  const P = createProjector({ includePhi: false });
  const local = P.study({ studyInstanceUid: LOCAL_UID, patientId: "PID-7788" });
  const r = await tool(s, P, "pacs_find_studies", { destination, study: local.study, modality: "CT" });
  const call = posts(s.log, "/api/dicom/qr/find-studies")[0];
  assert.deepEqual(call.body.matchKeys, { PatientID: "PID-7788", ModalitiesInStudy: "CT" });
  assert.equal(call.timeoutMs, FIND_TIMEOUT_MS);
  assert.equal(r.result.studies.length, 2);
  assert.deepEqual(r.result.studies.map((x) => x.subject), [local.subject, local.subject]);
});

test("find: 負例 — 患者 ID が空・ワイルドカードを含む検査では照会しない", async () => {
  for (const [localPatientId, error] of [["", "no-patient-id"], ["   ", "no-patient-id"], ["PID*", "patient-id-not-searchable"], ["PID?", "patient-id-not-searchable"], ['a"&calc', "patient-id-not-searchable"], ["a\\b", "patient-id-not-searchable"]]) {
    const s = setup({ localPatientId });
    const [destination] = await s.destinations();
    const P = createProjector({ includePhi: false });
    const r = await tool(s, P, "pacs_find_studies", { destination, study: P.ref("study", LOCAL_UID) });
    assert.equal(r.error, error, localPatientId);
    assert.equal(posts(s.log, "/api/dicom/qr/find-studies").length, 0);
  }
});

test("find: 結果は決めた項目だけ。includePhi がオンでも患者の値・検査日・UID を返さない。新しい順・枚数 0 は不明", async () => {
  for (const includePhi of [false, true]) {
    const s = setup({ rows: [row(1), row(3, { numberOfStudyRelatedInstances: 0, numberOfStudyRelatedSeries: 0, modality: "YAMADA^TARO" }), row(2)] });
    const P = createProjector({ includePhi });
    const [destination] = await s.destinations();
    const r = await tool(s, P, "pacs_find_studies", { destination, studyDateFrom: "20200101" }, { ...ON, includePhi });
    assert.equal(r.result.truncated, false);
    assert.deepEqual(r.result.studies.map((x) => Object.keys(x)), Array(3).fill(["pacsStudy", "subject", "modality", "numberOfSeries", "numberOfInstances"]));
    assert.deepEqual(r.result.studies[0], { pacsStudy: r.result.studies[0].pacsStudy, subject: "S001", modality: null, numberOfSeries: null, numberOfInstances: null });
    for (const x of r.result.studies) assert.match(x.pacsStudy, PACS_STUDY_RE);
    assert.doesNotMatch(JSON.stringify(r.result), SECRETS);
    assert.equal(r.auditDestination, "PACS1");
    const series = await tool(s, P, "pacs_find_series", { pacsStudy: r.result.studies[1].pacsStudy }, { ...ON, includePhi });
    assert.deepEqual(Object.keys(series.result.series[0]), ["pacsSeries", "modality", "seriesNumber", "numberOfInstances"]);
    assert.match(series.result.series[0].pacsSeries, PACS_SERIES_RE);
    assert.doesNotMatch(JSON.stringify(series.result), SECRETS);
    assert.equal(posts(s.log, "/api/dicom/qr/find-series")[0].body.studyUid, UID(2)); // 新しい順の 2 番目
  }
});

test("find: 50 件を超えたら新しい方から 50 件と truncated", async () => {
  const rows = Array.from({ length: MAX_STUDIES + 5 }, (_, i) => row(1, { studyInstanceUid: UID(i + 1), studyDate: String(20200101 + i), numberOfStudyRelatedInstances: i + 1 }));
  const s = setup({ rows });
  const { studies } = await found(s);
  assert.equal(studies.length, MAX_STUDIES);
  assert.deepEqual([studies[0].numberOfInstances, studies.at(-1).numberOfInstances], [55, 6]);
});

test("find: 相手の失敗は query-failed だけ。回数の上限を超えると通信しない", async () => {
  const bad = setup({ findReply: { status: 502, json: { message: "Connection refused 10.20.30.40" } } });
  const [d1] = await bad.destinations();
  assert.deepEqual(await bad.run("pacsFindStudies", { destination: d1, studyDateFrom: "20200101" }), { ok: false, error: "query-failed", auditDestination: "PACS1" });

  let t = 0;
  const s = setup({ now: () => t });
  const [destination] = await s.destinations();
  const q = { destination, studyDateFrom: "20200101" };
  for (let i = 0; i < QUERY_RATE.max; i++) assert.equal((await s.run("pacsFindStudies", q)).ok, true);
  assert.deepEqual(await s.run("pacsFindStudies", q), { ok: false, error: "rate-limited" });
  assert.equal(posts(s.log, "/api/dicom/qr/find-studies").length, QUERY_RATE.max);
  t = QUERY_RATE.windowMs;
  assert.equal((await s.run("pacsFindStudies", q)).ok, true);
});

test("handles: 負例 — 別の起動の札・未知の札・登録の消えた宛先では何もしない。宛先の混ざった items は断る", async () => {
  const a = setup();
  const { studies } = await found(a);
  const b = setup();
  assert.deepEqual(await b.run("pacsRetrieve", { items: items(1, studies) }), { ok: false, error: "unknown-handle:items" });
  assert.deepEqual(await b.run("pacsFindSeries", { pacsStudy: studies[0].pacsStudy }), { ok: false, error: "unknown-handle:pacsStudy" });

  const aes = [...AES];
  const s = setup({ aes });
  const [d1, d2] = await s.destinations();
  const one = (await s.run("pacsFindStudies", { destination: d1, studyDateFrom: "20200101" })).data.studies[0].pacsStudy;
  const two = (await s.run("pacsFindStudies", { destination: d2, studyDateFrom: "20200101" })).data.studies[0].pacsStudy;
  assert.notEqual(one, two); // 同じ検査でも、宛先が違えば別の札
  assert.deepEqual(await s.run("pacsRetrieve", { items: [one, two] }), { ok: false, error: "mixed-destinations" });
  aes.splice(0, 1);
  assert.equal((await s.run("pacsRetrieve", { items: [one] })).error, "unknown-destination");
  assert.equal((await s.run("pacsFindSeries", { pacsStudy: one })).error, "unknown-destination");
  assert.equal(posts(s.log, "/api/dicom/qr/retrieve").length, 0);
  assert.equal(s.log.asked.length, 0);
});

test("retrieve: 確認 → 1 件ずつ → 手元の枚数で complete。行き先は渡さない。監査は宛先と増えた枚数だけ", async () => {
  const s = setup({ local: { [`${UID(3)}|`]: 3 } });
  const { studies, projector } = await found(s);
  const r = await tool(s, projector, "pacs_retrieve_submit", { items: items(2, studies) });
  assert.equal(r.result.state, "awaiting-user");
  assert.match(r.result.jobId, PACS_JOB_ID_RE);
  await s.pacs.whenFinished(r.result.jobId);
  const done = (await tool(s, projector, "pacs_retrieve_status", { jobId: r.result.jobId })).result;
  assert.equal(done.state, "done");
  assert.deepEqual(done.items.map((i) => [i.state, i.instancesBefore, i.instancesNow, i.remoteInstances]), [["complete", 3, 10, 10], ["complete", 0, 10, 10]]);
  assert.equal(done.items[0].study, projector.ref("study", UID(3)));
  assert.doesNotMatch(JSON.stringify(done), SECRETS);
  const bodies = posts(s.log, "/api/dicom/qr/retrieve").map((c) => c.body);
  assert.deepEqual(bodies[0], { host: "pacs-host.example.test", port: 11112, calledAet: "PACS1", tls: false, studyUid: UID(3), seriesUid: null, expected: 10 });
  assert.equal(bodies.length, 2);
  const { opt, t } = s.log.asked[0];
  assert.equal(s.log.asked.length, 1);
  assert.match(opt.message, /宛先「PACS1」から 2 件（検査 2・シリーズ 0、患者 1 人）/);
  assert.match(opt.detail, /PID-7788 YAMADA\^TARO ／ 20200103 CT（10 枚）/);
  assert.match(opt.detail, /合計: 20 枚/);
  assert.match(opt.detail, /上書き/);
  assert.match(opt.detail, /中止できません/);
  assert.doesNotMatch(opt.detail, /匿名化/);
  assert.equal(opt.defaultId, 1);
  assert.ok(t.timeoutMs > 0);
  assert.deepEqual(s.log.audit, [{ event: "pacs-retrieve", client: "c1", outcome: "done", destination: "PACS1", count: 17, includePhi: false }]);
});

test("retrieve: シリーズは SERIES の UID で取り寄せる", async () => {
  const s = setup();
  const { studies } = await found(s);
  const se = (await s.run("pacsFindSeries", { pacsStudy: studies[0].pacsStudy })).data.series[0].pacsSeries;
  const job = await finished(s, await s.run("pacsRetrieve", { items: [se] }));
  assert.equal(job.state, "done");
  assert.deepEqual(posts(s.log, "/api/dicom/qr/retrieve")[0].body.seriesUid, SUID(1));
  assert.match(s.log.asked[0].opt.detail, /シリーズ 1 CT（4 枚）/);
});

test("retrieve: 負例 — 確認で断ると 1 枚も取り寄せない。受信が動いていなければ確認の前に not-receiving", async () => {
  const s = setup({ answers: [1] });
  const { studies } = await found(s);
  const job = await finished(s, await s.run("pacsRetrieve", { items: items(2, studies) }));
  assert.equal(job.state, "declined");
  assert.deepEqual(job.items.map((i) => i.state), ["not-started", "not-started"]);
  assert.equal(posts(s.log, "/api/dicom/qr/retrieve").length, 0);
  assert.equal(s.log.audit[0].count, 0);

  const off = setup({ running: false });
  const f = await found(off);
  assert.equal((await off.run("pacsRetrieve", { items: items(1, f.studies) })).error, "not-receiving");
  assert.equal(off.log.asked.length, 0);
  assert.equal(off.pacs.busy(), false); // 枠は返す

  let running = true;
  const stopped = setup({ running: () => running, ask: async () => { running = false; return { response: 0 }; } });
  const g = await found(stopped);
  const j = await finished(stopped, await stopped.run("pacsRetrieve", { items: items(1, g.studies) }));
  assert.deepEqual([j.state, j.error], ["failed", "not-receiving"]);
  assert.equal(posts(stopped.log, "/api/dicom/qr/retrieve").length, 0);
});

test("retrieve: 同時に 1 件。ほかの処理の実行中も busy", async () => {
  let answer;
  const s = setup({ ask: () => new Promise((r) => (answer = r)) });
  const { studies } = await found(s);
  const both = await Promise.all([s.run("pacsRetrieve", { items: items(1, studies) }), s.run("pacsRetrieve", { items: items(1, studies) })]);
  assert.deepEqual(both.map((x) => x.ok), [true, false]);
  assert.equal(both[1].error, "busy");
  await flush();
  answer({ response: 1 });
  await s.pacs.whenFinished(both[0].data.jobId);
  assert.equal(s.pacs.busy(), false);
  const other = setup({ otherBusy: () => true });
  const f = await found(other);
  assert.equal((await other.run("pacsRetrieve", { items: items(1, f.studies) })).error, "busy");
});

test("retrieve: 中止は始めていない件だけを取りやめる。取り寄せ中の 1 件は最後まで進む", async () => {
  let s;
  let jobId;
  s = setup({ onRetrieve: (body) => (s.cancelled ? { arrive: body.expected } : { pending: true }), sleep: async () => { if (jobId && !s.cancelled) { s.cancelled = true; await s.run("pacsCancel", { jobId }); } } });
  const { studies } = await found(s);
  const r = await s.run("pacsRetrieve", { items: items(3, studies) });
  jobId = r.data.jobId;
  const job = await finished(s, r);
  assert.equal(job.state, "cancelled");
  assert.deepEqual(job.items.map((i) => i.state), ["complete", "not-started", "not-started"]);
  assert.equal(posts(s.log, "/api/dicom/qr/retrieve").length, 1);
});

test("retrieve: backend が成功でも、相手の枚数に届かなければ incomplete", async () => {
  const s = setup({ onRetrieve: (body, n) => (n === 1 ? { arrive: 9, success: true } : { arrive: body.expected }) });
  const { studies } = await found(s);
  const job = await finished(s, await s.run("pacsRetrieve", { items: items(2, studies) }));
  assert.equal(job.state, "incomplete");
  assert.deepEqual(job.items.map((i) => [i.state, i.reason, i.instancesNow]), [["incomplete", "fewer-than-remote", 9], ["complete", undefined, 10]]);
});

test("retrieve: 全部失敗は failed。相手のエラー文は持ち出さない", async () => {
  const s = setup({ onRetrieve: () => ({ arrive: 0, success: false }) });
  const { studies, projector } = await found(s);
  const r = await s.run("pacsRetrieve", { items: items(1, studies) });
  const job = await finished(s, r);
  assert.deepEqual([job.state, job.error, job.items[0].state], ["failed", "retrieve-failed", "failed"]);
  assert.doesNotMatch(JSON.stringify(T.projectResult("pacs_retrieve_status", job, projector)), SECRETS);
});

test("retrieve: 相手が枚数を返さないときは null（0 にしない）で unverified", async () => {
  const s = setup({ rows: [row(1, { numberOfStudyRelatedInstances: 0 })], onRetrieve: () => ({ arrive: 7 }) });
  const { studies } = await found(s);
  assert.equal(studies[0].numberOfInstances, null);
  const job = await finished(s, await s.run("pacsRetrieve", { items: items(1, studies) }));
  assert.equal(job.state, "unverified");
  assert.deepEqual([job.items[0].remoteInstances, job.items[0].instancesNow, job.items[0].reason], [null, 7, "count-unknown"]);
  assert.match(s.log.asked[0].opt.detail, /枚数不明/);
  assert.match(s.log.asked[0].opt.detail, /合計: 不明/);
  assert.equal(posts(s.log, "/api/dicom/qr/retrieve")[0].body.expected, 0);
});

test("retrieve: 受信時の匿名化が有効なら確認に注意を出し、数えられない件は unverified。監査に枚数を書かない", async () => {
  const s = setup({ anonymize: true, onRetrieve: () => ({ arrive: 0 }) });
  const { studies } = await found(s);
  const job = await finished(s, await s.run("pacsRetrieve", { items: items(1, studies) }));
  assert.equal(job.state, "unverified");
  assert.equal(job.items[0].reason, "receive-anonymize");
  assert.equal(job.items[0].studyUid, null);
  assert.match(s.log.asked[0].opt.detail, /受信時の匿名化が有効です.*原本は残りません/);
  assert.equal(s.log.audit[0].count, undefined);
});

test("retrieve: backend のジョブを見失ったら failed。残りは始めない", async () => {
  const s = setup({ lost: true });
  const { studies } = await found(s);
  const job = await finished(s, await s.run("pacsRetrieve", { items: items(2, studies) }));
  assert.deepEqual([job.state, job.error], ["failed", "job-lost"]);
  assert.deepEqual(job.items.map((i) => i.state), ["unverified", "not-started"]);
});

test("verdict: 手元の枚数と backend の成否の組み合わせ", () => {
  const v = (o) => verdict({ success: true, remote: 10, before: 0, now: 10, receiveAnonymize: false, ...o }).state;
  assert.equal(v({}), "complete");
  assert.equal(v({ success: false }), "complete"); // 時間切れの扱いでも、増えて相手の枚数に届いた
  assert.equal(v({ success: false, before: 10 }), "failed"); // もともと手元にあって、何も起きなかった
  assert.equal(v({ before: 10 }), "complete");
  assert.equal(v({ now: 9 }), "incomplete");
  assert.equal(v({ now: 0 }), "incomplete");
  assert.equal(v({ success: false, now: 0 }), "failed");
  assert.equal(v({ success: false, now: 4 }), "incomplete");
  assert.equal(v({ remote: null }), "unverified");
  assert.equal(v({ remote: null, now: 0 }), "failed");
  assert.equal(v({ remote: null, success: false, now: 4 }), "incomplete");
  assert.equal(v({ now: null }), "unverified");
  assert.equal(v({ receiveAnonymize: true, before: 10 }), "unverified");
  assert.equal(v({ receiveAnonymize: true }), "complete"); // UID を保つプロファイルなら数えられる
});

test("確認の文面: 12 件まで。相手の値は 1 行にして切る", () => {
  const list = Array.from({ length: 14 }, (_, i) => ({ patientId: `P${i}`, patientName: `N${i}\n偽の行`, studyDate: "20200101", modality: "CT", remote: 1 }));
  const t = retrieveConfirmText("c\nlient", "PACS1", list, { receiveAnonymize: false });
  assert.match(t.detail, /ほか 2 件/);
  assert.match(t.detail, /N0 偽の行/);
  assert.equal(t.detail.split("\n").filter((l) => l.startsWith("・")).length, 12);
  assert.match(t.message, /患者 14 人/);
  assert.equal(t.message.includes("\n"), false);
});
