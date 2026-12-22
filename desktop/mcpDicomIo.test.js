const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpDicomIo, exportConfirmText, importFolderConfirmText, IO_JOB_ID_RE, POLL_FAILURES } = require("./mcpDicomIo");
const { createMcpDbTransfer, LISTED_STUDIES } = require("./mcpDbTransfer");
const { createProjector } = require("./mcpProjection");
const { confirmationsFor, defaults } = require("./mcpPrefs");
const { buildRecord } = require("./mcpAudit");
const T = require("./mcpTools");

const FOLDER = "/media/someone/SECRET-DRIVE/out";
const UID = "1.2.840.99.1.1";
const SERIES = "1.2.840.99.1.1.7";
const BACKEND_JOB = "0b6f4a52-1111-4222-8333-944455556666";
const STUDY = { studyInstanceUid: UID, patientId: "PID-7788", patientName: "YAMADA^TARO", studyDate: "20260101", modality: "MR", studyDescription: "HEAD", numberOfInstances: 10 };
// backend が返し得る、場所と患者 ID の入った項目。どれも外へ出てはいけない
const DIRTY = { outputPath: `${FOLDER}/PID-7788.zip`, error: `書けません ${FOLDER}/PID-7788` };
const SECRETS = /SECRET-DRIVE|PID-7788|YAMADA|0b6f4a52/;
const NAMES = ["export_dicom_studies", "import_dicom_folder", "dicom_io_status", "dicom_io_cancel"];
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

const PROFILES = [
  { name: "basic", options: [] },
  { name: "retainUIDs", options: ["RetainUIDs"] },
  { name: "research", options: ["RetainPatientCharacteristics", "CleanDescriptors"] },
  { name: "cleanPixel", options: ["CleanPixelData"] },
];
const exportStatus = (state, processed = 10) => ({ jobId: BACKEND_JOB, state, total: 10, processed, ...DIRTY });
const importStatus = (state, o = {}) => ({ jobId: BACKEND_JOB, state, total: 5, processed: 4, imported: 3, skipped: 1, failed: 0, error: DIRTY.error, result: state === "DONE" || state === "CANCELLED" ? { studyInstanceUids: [UID], errors: [DIRTY.error] } : null, ...o });

function setup(o = {}) {
  const log = { asked: [], calls: [], audit: [], picked: [] };
  const answers = [...(o.answers ?? [0])];
  const polls = [...(o.polls ?? [])];
  const x = createMcpDicomIo({
    describeStudies: async () => (o.missing ? null : [STUDY]),
    ask: o.ask ?? (async (opt, t) => { log.asked.push({ opt, t }); return { response: answers.shift() ?? 1 }; }),
    pickExportDirectory: async () => { log.picked.push("export"); return o.folder === undefined ? FOLDER : o.folder; },
    pickImportDirectory: async () => { log.picked.push("import"); return o.folder === undefined ? FOLDER : o.folder; },
    backend: async (method, path, opt) => {
      log.calls.push({ method, path, body: opt?.body });
      if (path === "/api/anonymizer/profiles") return o.profiles ?? { status: 200, json: PROFILES };
      if (path === `/api/studies/${UID}/series`) return o.series ?? { status: 200, json: [{ seriesInstanceUid: SERIES, seriesDescription: "x" }] };
      if (method === "POST" && /jobs$/.test(path)) return o.submit ?? { status: 200, json: /export|folder-jobs/.test(path) ? exportStatus("QUEUED", 0) : importStatus("QUEUED", { total: -1, processed: 0, imported: 0, skipped: 0 }) };
      if (path.endsWith("/cancel")) return o.cancelReply ?? { status: 200, json: exportStatus("RUNNING") };
      const next = polls.length > 1 ? polls.shift() : polls[0];
      if (next instanceof Error) throw next;
      return next ?? { status: 200, json: /export|folder-jobs/.test(path) ? exportStatus("DONE") : importStatus("DONE") };
    },
    otherBusy: o.otherBusy,
    audit: (r) => log.audit.push(r),
    sleep: o.sleep ?? (async () => undefined),
  });
  return { x, log };
}
const exportReq = { studyUids: [UID], zip: true, includeViewer: false };
async function done(x, r) {
  await x.whenFinished(r.data.jobId);
  return x.status(r.data.jobId).data;
}
const posts = (log) => log.calls.filter((c) => c.method === "POST");

test("書き出し: すぐ jobId。確認 → 書き出し先 → 全シリーズでジョブを投入。確認には患者と注意が出る", async () => {
  const { x, log } = setup();
  const r = await x.run("ioExport", { client: "test-client" }, exportReq);
  assert.equal(r.data.state, "awaiting-user");
  assert.match(r.data.jobId, IO_JOB_ID_RE);
  const job = await done(x, r);
  assert.equal(job.state, "done");
  assert.deepEqual(posts(log), [{ method: "POST", path: "/api/export/jobs", body: { selections: [{ studyUid: UID, seriesUids: [SERIES] }], includePortableViewer: false, zip: true, destination: FOLDER } }]);
  const { opt, t } = log.asked[0];
  assert.match(opt.detail, /PID-7788 YAMADA\^TARO/);
  assert.match(opt.message, /検査 1 件（患者 1 人）/);
  assert.match(opt.detail, /ZIP ファイル 1 つ/);
  assert.match(opt.detail, /患者情報が含まれ、暗号化されません/);
  assert.equal(opt.defaultId, 1);
  assert.ok(t.timeoutMs > 0, "答えなければ取り消し");
  assert.deepEqual(log.audit, [{ event: "dicom-export", client: "test-client", outcome: "done", count: 10, includePhi: false }]);
  assert.doesNotMatch(JSON.stringify([job, log.audit]), SECRETS);
});

test("取り込み: 確認に上書きの注意。件数と検査の UID だけが残る", async () => {
  const { x, log } = setup();
  const job = await done(x, await x.run("ioImport", { client: "c" }, {}));
  assert.deepEqual([job.state, job.total, job.processed, job.imported, job.skipped, job.failed, job.studyUids], ["done", 5, 4, 3, 1, 0, [UID]]);
  assert.deepEqual(posts(log), [{ method: "POST", path: "/api/import/paths/jobs", body: { paths: [FOLDER] } }]);
  assert.match(log.asked[0].opt.detail, /同じ UID（SOP Instance UID）の画像があると、取り込むファイルで上書き/);
  assert.deepEqual(log.audit.map((a) => [a.event, a.outcome, a.count]), [["dicom-import", "done", 3]]);
  assert.doesNotMatch(JSON.stringify([job, log.audit]), SECRETS);
});

test("取り消し・フォルダを選ばない・検査が無い・シリーズが読めないなら、ジョブを投入しない", async () => {
  for (const [kind, o, state, error] of [
    ["ioExport", { answers: [1] }, "declined", undefined],
    ["ioImport", { answers: [1] }, "declined", undefined],
    ["ioExport", { folder: null }, "declined", undefined],
    ["ioImport", { folder: null }, "declined", undefined],
    ["ioExport", { missing: true }, "failed", "study-not-found"],
    ["ioExport", { series: { status: 500, json: null } }, "failed", "study-not-found"],
  ]) {
    const { x, log } = setup(o);
    const job = await done(x, await x.run(kind, { client: "c" }, exportReq));
    assert.deepEqual([job.state, job.error], [state, error], `${kind} ${JSON.stringify(o)}`);
    assert.equal(posts(log).length, 0);
    if (o.answers) assert.deepEqual(log.picked, [], "断ると、フォルダ選択も出ない");
  }
});

test("backend の失敗は固定の符号だけ（場所の入った文は読まない）", async () => {
  for (const [kind, o, error] of [
    ["ioExport", { submit: { status: 409, json: null } }, "no-instances"],
    ["ioExport", { submit: { status: 400, json: { error: DIRTY.error } } }, "backend-rejected"],
    ["ioExport", { polls: [{ status: 200, json: exportStatus("FAILED", 2) }] }, "export-failed"],
    ["ioImport", { polls: [{ status: 200, json: importStatus("FAILED") }] }, "import-failed"],
    ["ioImport", { polls: [{ status: 404, json: null }] }, "job-lost"],
    ["ioImport", { polls: [new Error(DIRTY.error)] }, "backend-unreachable"],
  ]) {
    const { x, log } = setup(o);
    const job = await done(x, await x.run(kind, { client: "c" }, exportReq));
    assert.deepEqual([job.state, job.error], ["failed", error]);
    assert.doesNotMatch(JSON.stringify([job, log.audit]), SECRETS);
    const count = log.audit[0].count;
    if (error === "job-lost" || error === "backend-unreachable") assert.equal(count, undefined, "分からない件数は書かない");
    else if (kind === "ioExport") assert.equal(count, 0);
  }
});

test("状況の問い合わせが数回失敗しても、続けて追う", async () => {
  const fail = { status: 502, json: null };
  const { x } = setup({ polls: [...Array(POLL_FAILURES - 1).fill(fail), { status: 200, json: exportStatus("DONE") }] });
  assert.equal((await done(x, await x.run("ioExport", { client: "c" }, exportReq))).state, "done");
});

test("中止: 利用者の操作待ちなら、許可されても投入しない", async () => {
  let answer;
  const { x, log } = setup({ ask: () => new Promise((r) => { answer = r; }) });
  const r = await x.run("ioImport", { client: "c" }, {});
  await flush();
  const c = await x.run("ioCancel", { client: "c" }, { jobId: r.data.jobId });
  assert.equal(c.data.state, "awaiting-user", "画面が閉じるまでは操作待ち");
  assert.equal((await x.run("ioImport", { client: "c" }, {})).error, "busy");
  answer({ response: 0 });
  assert.equal((await done(x, r)).state, "cancelled");
  assert.deepEqual([log.picked, log.calls], [[], []]);
});

test("中止: 実行中なら backend の中止を呼び、backend の状態に合わせて cancelled になる", async () => {
  let release;
  const { x, log } = setup({ polls: [{ status: 200, json: importStatus("CANCELLED") }], sleep: () => new Promise((r) => { release = r; }) });
  const r = await x.run("ioImport", { client: "c" }, {});
  await flush();
  assert.equal(x.status(r.data.jobId).data.state, "running");
  assert.equal((await x.run("ioCancel", { client: "c" }, { jobId: r.data.jobId })).ok, true);
  release();
  const job = await done(x, r);
  assert.deepEqual([job.state, job.imported, job.studyUids], ["cancelled", 3, [UID]]);
  assert.equal(posts(log)[1].path, `/api/import/paths/jobs/${BACKEND_JOB}/cancel`);
  assert.deepEqual(log.audit.map((a) => [a.outcome, a.count]), [["cancelled", 3]]);
  // 終わったジョブへの中止は何も呼ばない
  const n = log.calls.length;
  assert.equal((await x.run("ioCancel", { client: "c" }, { jobId: r.data.jobId })).data.state, "cancelled");
  assert.equal(log.calls.length, n);
});

test("中止: backend の中止が失敗したら cancel-failed", async () => {
  let release;
  const { x } = setup({ cancelReply: { status: 500, json: null }, sleep: () => new Promise((r) => { release = r; }) });
  const r = await x.run("ioImport", { client: "c" }, {});
  await flush();
  assert.equal((await x.run("ioCancel", { client: "c" }, { jobId: r.data.jobId })).error, "cancel-failed");
  release();
  await done(x, r);
});

test("ジョブは同時に 1 件。検査のコピー・荷物の取り込みとも重ならない。知らない jobId は job-not-found", async () => {
  let answer;
  const ask = () => new Promise((r) => { answer = r; });
  let io;
  const db = createMcpDbTransfer({ otherBusy: () => io.busy(), ask, describeStudies: async () => [STUDY], importFlow: {}, audit: () => {} });
  io = setup({ ask, otherBusy: () => db.busy() }).x;
  const a = await io.run("ioImport", { client: "c" }, {});
  assert.equal((await io.run("ioExport", { client: "c" }, exportReq)).error, "busy");
  assert.equal((await db.run("dbImport", { client: "c" }, {})).error, "busy");
  await flush();
  answer({ response: 1 });
  await io.whenFinished(a.data.jobId);
  const b = await db.run("dbImport", { client: "c" }, {});
  assert.equal(b.ok, true);
  assert.equal((await io.run("ioImport", { client: "c" }, {})).error, "busy");
  await flush();
  answer({ response: 1 });
  await db.whenFinished(b.data.jobId);
  assert.equal(io.status("dio_" + "0".repeat(32)).error, "job-not-found");
  assert.equal((await io.run("ioCancel", { client: "c" }, { jobId: "dio_" + "0".repeat(32) })).error, "job-not-found");
});

test("文面: 長い一覧は省き、改行や制御文字を持ち込まない", () => {
  const many = Array.from({ length: LISTED_STUDIES + 3 }, (_, i) => ({ ...STUDY, patientId: `P${i}`, studyDescription: "a\nb‮" }));
  const t = exportConfirmText("x\ny", many, { zip: false, includeViewer: true });
  assert.match(t.detail, /ほか 3 件/);
  assert.match(t.detail, /形式: フォルダ（2D Viewer を同梱）/);
  assert.doesNotMatch(t.message + t.detail, /‮|x\ny|a\nb/);
  assert.match(importFolderConfirmText("x\ny").message, /「x y」/);
});

test("tools: 設定オフでは transfer-disabled。パス・出力名の引数と、札でない検査は受け付けない", () => {
  const off = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowPacsQuery: true };
  const on = { ...defaults(), allowDbTransfer: true };
  const P = createProjector({ includePhi: false });
  const handle = P.ref("study", UID);
  const jobId = `dio_${"0".repeat(32)}`;
  const args = { export_dicom_studies: { studies: [handle] }, import_dicom_folder: {}, dicom_io_status: { jobId }, dicom_io_cancel: { jobId } };
  for (const name of NAMES) {
    assert.ok(!T.listTools(off).some((t) => t.name === name), name);
    assert.ok(T.listTools(on).some((t) => t.name === name), name);
    assert.deepEqual(T.buildRequest(name, args[name], { projector: P, prefs: off }), { error: "transfer-disabled" });
    for (const k of ["path", "destination", "folder", "fileName", "targetFolder", "paths"]) {
      assert.deepEqual(T.buildRequest(name, { ...args[name], [k]: "/tmp/x" }, { projector: P, prefs: on }), { error: `unknown-arg:${k}` }, `${name} ${k}`);
    }
  }
  const ctx = { projector: P, prefs: on };
  assert.deepEqual(T.buildRequest("export_dicom_studies", { studies: [handle], zip: true }, ctx), { main: { kind: "ioExport", studyUids: [UID], zip: true, includeViewer: false } });
  for (const v of [UID, "st_0000000000000000", "../x"]) assert.deepEqual(T.buildRequest("export_dicom_studies", { studies: [v] }, ctx), { error: "unknown-handle:studies" }, v);
  assert.equal(T.buildRequest("export_dicom_studies", { studies: [] }, ctx).error, "bad-arg:studies");
  assert.equal(T.buildRequest("export_dicom_studies", { studies: [handle], zip: "yes" }, ctx).error, "bad-arg:zip");
  assert.equal(T.buildRequest("dicom_io_status", { jobId: BACKEND_JOB }, ctx).error, "bad-arg:jobId");
  // 拒否リストは緩めていない
  for (const p of ["/api/export/jobs", "/api/import/paths/jobs"]) assert.equal(T.checkBackendCall("POST", p).ok, false, p);
  assert.deepEqual(confirmationsFor(defaults(), { allowDbTransfer: true }), ["allowDbTransfer"]);
});

test("tools: 射影は決めた項目だけ（場所・出力の名前・エラーの文は付いて来ても出ない）。監査の件数", () => {
  const P = createProjector({ includePhi: false });
  const dirty = { jobId: `dio_${"1".repeat(32)}`, kind: "import", state: "failed", ...DIRTY, destination: FOLDER, paths: [FOLDER], result: { errors: [DIRTY.error] }, backend: `/api/x/${BACKEND_JOB}`, imported: 2, studyUids: [UID] };
  for (const name of NAMES) {
    const out = T.projectResult(name, dirty, P);
    assert.deepEqual(Object.keys(out).sort(), ["imported", "jobId", "kind", "state", "studies"]);
    assert.doesNotMatch(JSON.stringify(out), SECRETS);
    assert.match(out.studies[0], /^st_/);
  }
  const r = buildRecord({ event: "dicom-export", outcome: "done", count: 12, outputPath: FOLDER, studies: ["PID-7788"] });
  assert.equal(r.count, 12);
  assert.doesNotMatch(JSON.stringify(r), SECRETS);
  assert.ok(!("count" in JSON.parse(JSON.stringify(buildRecord({ outcome: "ok" })))), "件数の無い記録には出さない");
  assert.equal(buildRecord({ count: "PID-7788" }).count, undefined);
});

// ---- 匿名化しての書き出し（export_anonymized_dicom）----
const anonReq = (profile = "retainUIDs", zip = false) => ({ studyUids: [UID], profile, zip });
const anonTool = (args, prefs) => T.buildRequest("export_anonymized_dicom", args, prefs);

test("匿名化の書き出し: プロファイルの中身は backend の一覧から引く。置き換え値は固定。確認に限界と UID の注意が出る", async () => {
  const { x, log } = setup();
  const r = await x.run("ioAnonExport", { client: "test-client" }, anonReq("retainUIDs", true));
  assert.equal(r.data.state, "awaiting-user");
  const job = await done(x, r);
  assert.equal(job.state, "done");
  assert.deepEqual(posts(log), [{ method: "POST", path: "/api/anonymizer/folder-jobs", body: { studyUids: [UID], options: ["RetainUIDs"], replacePatientName: "ANON", replacePatientId: "ANON", zip: true, destination: FOLDER } }]);
  const { opt, t } = log.asked[0];
  assert.match(opt.detail, /焼き込まれた文字（氏名など）は消えません/);
  assert.match(opt.detail, /PDF などの文書は含めません/);
  assert.match(opt.detail, /完全な匿名化は保証できません/);
  assert.match(opt.detail, /UID は元のままです/);
  assert.match(opt.detail, /元のデータは消しません/);
  assert.equal(opt.defaultId, 1);
  assert.ok(t.timeoutMs > 0);
  assert.deepEqual(log.audit, [{ event: "dicom-anon-export", client: "test-client", outcome: "done", count: 10, includePhi: false }]);
  assert.doesNotMatch(JSON.stringify([job, log.audit]), SECRETS);
  assert.doesNotMatch(JSON.stringify(job), /匿名化済み/);
  // basic では UID の注意は出ない
  const b = setup();
  await done(b.x, await b.x.run("ioAnonExport", { client: "c" }, anonReq("basic")));
  assert.doesNotMatch(b.log.asked[0].opt.detail, /UID は元のままです/);
  assert.deepEqual(posts(b.log)[0].body.options, []);
});

test("匿名化の書き出し: 3 つ以外のプロファイル・取れない一覧・一覧に無い名前・マスクが要る設定は unknown-profile で、確認も出さない", async () => {
  for (const [profile, o] of [
    ["cleanPixel", {}],
    ["other", {}],
    ["basic", { profiles: { status: 500, json: null } }],
    ["basic", { profiles: { status: 200, json: [{ name: "retainUIDs", options: [] }] } }],
    ["research", { profiles: { status: 200, json: [{ name: "research", options: ["CleanPixelData"] }] } }],
  ]) {
    const { x, log } = setup(o);
    const job = await done(x, await x.run("ioAnonExport", { client: "c" }, anonReq(profile)));
    assert.deepEqual([job.state, job.error], ["failed", "unknown-profile"], profile);
    assert.equal(log.asked.length, 0);
    assert.equal(posts(log).length, 0);
  }
});

test("匿名化の書き出し: 断る・フォルダを選ばない・検査が無いなら投入しない。失敗は固定の符号だけ。中止もできる", async () => {
  for (const [o, state, error] of [[{ answers: [1] }, "declined"], [{ folder: null }, "declined"], [{ missing: true }, "failed", "study-not-found"]]) {
    const { x, log } = setup(o);
    const job = await done(x, await x.run("ioAnonExport", { client: "c" }, anonReq()));
    assert.deepEqual([job.state, job.error], [state, error]);
    assert.equal(posts(log).length, 0);
  }
  for (const [o, error] of [
    [{ submit: { status: 409, json: null } }, "no-instances"],
    [{ submit: { status: 400, json: { error: "inside-db-folder" } } }, "target-inside-db"],
    [{ polls: [{ status: 200, json: exportStatus("FAILED", 2) }] }, "anon-export-failed"],
  ]) {
    const { x, log } = setup(o);
    const job = await done(x, await x.run("ioAnonExport", { client: "c" }, anonReq()));
    assert.deepEqual([job.state, job.error], ["failed", error]);
    assert.equal(log.audit[0].count, 0);
    assert.doesNotMatch(JSON.stringify([job, log.audit]), SECRETS);
  }
  let release;
  const gate = new Promise((r) => { release = r; });
  const { x, log } = setup({ polls: [{ status: 200, json: exportStatus("RUNNING", 3) }, { status: 200, json: exportStatus("CANCELLED", 3) }], sleep: () => gate });
  const r = await x.run("ioAnonExport", { client: "c" }, anonReq());
  for (let i = 0; i < 50 && x.status(r.data.jobId).data.state !== "running"; i++) await flush();
  const c = await x.run("ioCancel", { client: "c" }, { jobId: r.data.jobId });
  assert.equal(c.ok, true);
  release();
  const job = await done(x, r);
  assert.equal(job.state, "cancelled");
  assert.ok(log.calls.some((k) => k.method === "POST" && k.path.endsWith("/cancel")));
  assert.equal(log.audit[0].count, 0);
});

test("tools(匿名化): 許可オフでは出ない。引数は studies・profile・zip だけで、profile は 3 つ。結果に出力先が出ない", () => {
  const off = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowPacsQuery: true };
  const on = { ...defaults(), allowDbTransfer: true };
  const P = createProjector({ includePhi: false });
  const handle = P.ref("study", UID);
  assert.ok(!T.listTools(off).some((t) => t.name === "export_anonymized_dicom"));
  assert.ok(T.listTools(on).some((t) => t.name === "export_anonymized_dicom"));
  assert.deepEqual(anonTool({ studies: [handle], profile: "basic" }, { projector: P, prefs: off }), { error: "transfer-disabled" });
  const ctx = { projector: P, prefs: on };
  assert.deepEqual(anonTool({ studies: [handle], profile: "research", zip: true }, ctx), { main: { kind: "ioAnonExport", studyUids: [UID], profile: "research", zip: true } });
  for (const profile of ["cleanPixel", "other", "", undefined]) assert.ok(anonTool({ studies: [handle], profile }, ctx).error, String(profile));
  for (const k of ["options", "replacePatientName", "replacePatientId", "randomSeed", "customReplacements", "manualRetainTags", "burnIn", "destination", "path", "folder"]) {
    assert.deepEqual(anonTool({ studies: [handle], profile: "basic", [k]: "x" }, ctx), { error: `unknown-arg:${k}` }, k);
  }
  assert.equal(anonTool({ studies: [], profile: "basic" }, ctx).error, "bad-arg:studies");
  assert.equal(anonTool({ studies: Array(21).fill(handle), profile: "basic" }, ctx).error, "bad-arg:studies");
  assert.equal(anonTool({ studies: [UID], profile: "basic" }, ctx).error, "unknown-handle:studies");
  assert.equal(anonTool({ studies: [handle] }, ctx).error, "missing-arg:profile");
  const dirty = { jobId: `dio_${"1".repeat(32)}`, kind: "anonExport", state: "done", ...DIRTY, destination: FOLDER, processed: 3, total: 3, skipped: 0, profile: "basic" };
  const out = T.projectResult("export_anonymized_dicom", dirty, P);
  assert.deepEqual(Object.keys(out).sort(), ["jobId", "kind", "processed", "skipped", "state", "total"]);
  assert.equal(out.kind, "anonExport");
  assert.doesNotMatch(JSON.stringify(out), SECRETS);
  assert.equal(T.checkBackendCall("POST", "/api/anonymizer/folder-jobs").ok, false);
});
