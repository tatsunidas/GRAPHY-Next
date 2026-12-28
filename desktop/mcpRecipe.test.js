const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpRecipe, recipeConfirmText, RECIPE_RE, RUN_ID_RE, MAX_LISTED, POLL_FAILURES } = require("./mcpRecipe");
const { createProjector } = require("./mcpProjection");
const { confirmationsFor, defaults } = require("./mcpPrefs");
const { buildRecord } = require("./mcpAudit");
const T = require("./mcpTools");

const RID = "rcp_0123456789abcdef";
const BACKEND_RUN = "0b6f4a52-1111-4222-8333-944455556666";
const SRC = { aeTitle: "PACS_SRC", host: "10.20.30.40", port: 11112, tls: false };
const DST = { aeTitle: "PACS_DST", host: "10.20.30.50", port: 2762, tls: true };
const RECIPE = { id: RID, name: "夜間の取り寄せ", sourceAet: "PACS_SRC", destAet: "PACS_DST", modality: "CT", dateRange: { kind: "pastDays", days: 3 }, skipMcpConfirm: false };
const STUDY = { studyUid: "1.2.840.99.1.1", patientName: "YAMADA^TARO", patientId: "PID-7788", studyDate: "20260101", modalities: ["CT"], instances: 10 };
const DIRTY = { error: "send-failed", message: "10.20.30.50:2762 PID-7788 YAMADA^TARO 拒否されました", studies: [STUDY] };
const SECRETS = /10\.20\.30\.|11112|2762|PID-7788|YAMADA|1\.2\.840|0b6f4a52|PACS_SRC|PACS_DST/;
const NAMES = ["list_recipes", "run_recipe", "recipe_run_status", "recipe_run_cancel"];

const st = (state, o = {}) => ({ runId: BACKEND_RUN, state, total: 2, retrieved: 0, sent: 0, failed: 0, error: null, ...o });

// 乱数の ID は、漏れの検査の番号（2762 など）を偶然含むことがあるので、固定の形にする。
let idSeq = 0;
const testId = () => `rr_${String(++idSeq).padStart(32, "f")}`;

function setup(o = {}) {
  const log = { asked: [], calls: [], audit: [] };
  const answers = [...(o.answers ?? [0])];
  const polls = [...(o.polls ?? [])];
  const recipe = { ...RECIPE, ...(o.recipe ?? {}) };
  let handle;
  const x = createMcpRecipe({
    backend: async (method, path, opt) => {
      log.calls.push({ method, path, body: opt?.body });
      if (method === "GET" && path === "/api/recipes") return o.list ?? { status: 200, json: o.noRecipe ? [] : [recipe] };
      if (method === "GET" && path === "/api/dicom/remote-aes") return { status: 200, json: [SRC, DST] };
      if (path.endsWith("/preview")) return o.preview ?? { status: 200, json: { studies: o.studies ?? [STUDY, { ...STUDY, studyUid: "1.2.840.99.1.2" }], total: 2 } };
      if (method === "POST" && path.endsWith("/runs")) return o.submit ?? { status: 200, json: st("QUEUED") };
      if (path.endsWith("/cancel")) return o.cancelReply ?? { status: 200, json: st("RUNNING") };
      const next = polls.length > 1 ? polls.shift() : polls[0];
      if (next instanceof Error) throw next;
      return next ?? { status: 200, json: st("DONE", { retrieved: 2, sent: 2 }) };
    },
    ask: o.ask ?? (async (opt, t) => { log.asked.push({ opt, t }); return { response: answers.shift() ?? 1 }; }),
    otherBusy: o.otherBusy,
    audit: (r) => log.audit.push(r),
    sleep: o.sleep ?? (async () => undefined),
    key: Buffer.alloc(32, 7),
    newId: testId,
  });
  const handleOf = async () => (handle ??= (await x.run("recipeList", { client: "c" }, {})).data.recipes[0].recipe);
  return { x, log, handleOf };
}
const posts = (log) => log.calls.filter((c) => c.method === "POST");
async function start(s, extra = {}) {
  const h = await s.handleOf();
  return s.x.run("recipeRun", { client: "test-client" }, { recipe: h, ...extra });
}
async function done(x, r) {
  await x.whenFinished(r.data.runId);
  return (await x.run("recipeStatus", { client: "c" }, { runId: r.data.runId })).data;
}

test("list: 札・名前・AE 名・条件・確認を省くか。接続先・id・UID は出ない。札は id から導かれ、鍵が違えば変わる", async () => {
  const s = setup({ recipe: { skipMcpConfirm: true } });
  const l = await s.x.run("recipeList", { client: "c" }, {});
  assert.deepEqual(l.data.recipes, [{ recipe: l.data.recipes[0].recipe, name: "夜間の取り寄せ", sourceAet: "PACS_SRC", destAet: "PACS_DST", condition: "CT・過去 3 日", skipMcpConfirm: true }]);
  assert.match(l.data.recipes[0].recipe, RECIPE_RE);
  assert.doesNotMatch(JSON.stringify(l), /rcp_|0123456789abcdef|10\.20|2762/);
  const again = await s.x.run("recipeList", { client: "c" }, {});
  assert.equal(again.data.recipes[0].recipe, l.data.recipes[0].recipe, "同じ鍵なら同じ札");
  const other = createMcpRecipe({ backend: async () => ({ status: 200, json: [RECIPE] }), ask: async () => ({ response: 1 }), audit: () => {} });
  assert.notEqual((await other.run("recipeList", { client: "c" }, {})).data.recipes[0].recipe, l.data.recipes[0].recipe);
  const bad = setup({ list: { status: 500, json: null } });
  assert.deepEqual(await bad.x.run("recipeList", { client: "c" }, {}), { ok: false, error: "backend-unreachable" });
});

test("正例: すぐ runId。照会 → 確認 → 実行。全件送れると done。確認の既定は［取り消す］。監査は固定の項目だけ", async () => {
  const s = setup({ polls: [{ status: 200, json: st("RUNNING", { retrieved: 1 }) }, { status: 200, json: st("DONE", { retrieved: 2, sent: 2 }) }] });
  const r = await start(s);
  assert.equal(r.data.state, "awaiting-user");
  assert.match(r.data.runId, RUN_ID_RE);
  assert.equal(r.auditDestination, "PACS_DST");
  assert.deepEqual(await done(s.x, r), { runId: r.data.runId, state: "done", total: 2, retrieved: 2, sent: 2, failed: 0 });
  assert.equal(s.log.asked.length, 1);
  assert.deepEqual([s.log.asked[0].opt.defaultId, s.log.asked[0].opt.cancelId, s.log.asked[0].t.timeoutMs], [1, 1, 120000]);
  assert.deepEqual(posts(s.log).map((c) => c.path), [`/api/recipes/${RID}/preview`, `/api/recipes/${RID}/runs`]);
  assert.deepEqual(posts(s.log)[1].body, { studyUids: ["1.2.840.99.1.1", "1.2.840.99.1.2"] });
  assert.deepEqual(s.log.audit[0], { event: "recipe-run", client: "test-client", outcome: "done", recipe: "夜間の取り寄せ", source: "PACS_SRC", destination: "PACS_DST", confirmed: "yes", count: 2, retrieved: 2, includePhi: false });
  assert.doesNotMatch(JSON.stringify(buildRecord(s.log.audit[0])), /10\.20|2762|PID-7788|YAMADA|1\.2\.840/);
});

test("確認の文面: レシピ名・AE 名・接続先・検査の一覧（最大 12）・注意。制御文字は 1 行にする", () => {
  const many = Array.from({ length: MAX_LISTED + 3 }, (_, i) => ({ ...STUDY, patientId: `P${i}` }));
  const t = recipeConfirmText("x\ny", "名\n前", "SRC\n1", "DST", { source: { host: "h\nost", port: 104, tls: false }, dest: null }, many);
  assert.match(t.detail, /ほか 3 件/);
  assert.equal((t.detail.match(/^・/gm) ?? []).length, MAX_LISTED);
  assert.match(t.detail, /取り寄せ元: SRC 1　接続先: h ost:104（TLS なし）/);
  assert.match(t.detail, /送り先: DST　接続先: 不明/);
  for (const re of [/元のまま送ります（匿名化しません）/, /送った画像は取り戻せません/, /取り寄せた画像は、この PC に残ります/, /自己申告で、確認できません/, /［取り消す］/]) assert.match(t.detail, re);
  assert.doesNotMatch(t.message + t.detail, /x\ny|名\n前/);
  assert.match(t.message, /レシピ「名 前」/);
  assert.match(t.message, new RegExp(`検査 ${many.length} 件（患者 ${many.length} 人・${many.length * 10} 枚）`));
  const one = recipeConfirmText("c", "r", "A", "B", { source: SRC, dest: DST }, [STUDY, { ...STUDY, instances: null }]);
  assert.match(one.detail, /PID-7788 YAMADA\^TARO ／ 20260101 CT（10 枚）/);
  assert.match(one.detail, /（枚数不明）/);
  assert.match(one.message, /10 枚以上/);
  const none = recipeConfirmText("c", "r", "A", "B", { source: SRC, dest: DST }, [{ ...STUDY, instances: null }]);
  assert.match(none.message, /枚数不明/);
  assert.doesNotMatch(none.message, /0 枚/);
  assert.match(one.detail, /10\.20\.30\.50:2762（TLS あり）/);
});

test("確認の内容は実際のダイアログに出る（接続先は利用者にだけ。結果には出ない）", async () => {
  const s = setup();
  const r = await start(s);
  await done(s.x, r);
  const d = s.log.asked[0].opt;
  assert.match(d.detail, /10\.20\.30\.40:11112（TLS なし）/);
  assert.match(d.detail, /10\.20\.30\.50:2762（TLS あり）/);
  assert.match(d.detail, /YAMADA\^TARO/);
  assert.doesNotMatch(JSON.stringify(r.data), SECRETS);
});

test("負例: 断る・答えない（既定の取り消し）と、実行の要求が backend に出ない。確認中に中止しても動かない", async () => {
  for (const answers of [[1], []]) {
    const s = setup({ answers });
    const r = await start(s);
    assert.equal((await done(s.x, r)).state, "declined");
    assert.deepEqual(posts(s.log).map((c) => c.path), [`/api/recipes/${RID}/preview`], "照会だけ。実行は出ない");
    assert.equal(s.log.audit[0].outcome, "declined");
    assert.equal(s.log.audit[0].confirmed, "no");
  }
  let release;
  const gate = new Promise((res) => { release = res; });
  const s = setup({ ask: async () => { await gate; return { response: 0 }; } });
  const r = await start(s);
  assert.equal((await s.x.run("recipeCancel", { client: "c" }, { runId: r.data.runId })).ok, true);
  release();
  assert.equal((await done(s.x, r)).state, "cancelled");
  assert.equal(posts(s.log).filter((c) => c.path.endsWith("/runs")).length, 0, "確認の後に許可されても、中止済みなら動かさない");
});

test("確認を省くレシピ: ダイアログ無しで実行し、監査に confirmed:skipped。省かないレシピは必ず確認する", async () => {
  const s = setup({ recipe: { skipMcpConfirm: true } });
  const r = await start(s);
  assert.equal(r.data.state, "running"); // 確認を省くときは、操作待ちを経ない
  assert.equal((await done(s.x, r)).state, "done");
  assert.equal(s.log.asked.length, 0);
  assert.equal(s.log.audit[0].confirmed, "skipped");
  assert.equal(s.log.audit[0].outcome, "done");
  assert.equal(buildRecord(s.log.audit[0]).confirmed, "skipped");
  const n = setup({ recipe: { skipMcpConfirm: "true" } }); // 真偽値以外は省かない
  await done(n.x, await start(n));
  assert.equal(n.log.asked.length, 1);
  // 「省く」は AI の引数では変えられない（run の引数に足しても無視）
  const t = setup();
  const r2 = await start(t, { skipMcpConfirm: true, confirmed: "skipped" });
  await done(t.x, r2);
  assert.equal(t.log.asked.length, 1);
});

test("実行前の拒否: 偽の札・消えたレシピ・too-many・no-studies・destination-missing・query-failed。確認は出ず、枠も残さない", async () => {
  const bad = [
    [{}, "rc_" + "2".repeat(16), "unknown-recipe"],
    [{}, "rcp_0123456789abcdef", "unknown-recipe"],
    [{}, `RC_${"1".repeat(16)}`, "unknown-recipe"],
    [{ preview: { status: 404, json: { error: "unknown-recipe" } } }, null, "unknown-recipe"],
    [{ preview: { status: 409, json: { error: "too-many" } } }, null, "too-many"],
    [{ preview: { status: 409, json: { error: "no-studies" } } }, null, "no-studies"],
    [{ preview: { status: 409, json: { error: "destination-missing" } } }, null, "destination-missing"],
    [{ preview: { status: 409, json: { error: "10.20.30.40 の何か" } } }, null, "backend-rejected"],
    [{ preview: { status: 502, json: { error: "query-failed" } } }, null, "query-failed"],
    [{ preview: { status: 500, json: null } }, null, "backend-rejected"],
    [{ preview: { status: 200, json: { studies: [], total: 0 } } }, null, "backend-rejected"],
    [{ preview: { status: 200, json: { studies: [{ patientId: "x" }], total: 1 } } }, null, "backend-rejected"],
    [{ list: { status: 500, json: null } }, "rc_" + "1".repeat(16), "backend-unreachable"],
  ];
  for (const [o, h, err] of bad) {
    const s = setup(o);
    const handle = h ?? (await setup().handleOf());
    const r = await s.x.run("recipeRun", { client: "c" }, { recipe: handle });
    assert.deepEqual([r.ok, r.error], [false, err], JSON.stringify(o));
    assert.equal(s.log.asked.length, 0);
    assert.equal(posts(s.log).filter((c) => c.path.endsWith("/runs")).length, 0);
    assert.equal(s.x.busy(), false, "枠を残さない");
  }
  // ほかのリクエストが、準備中の枠を奪えない／拒否の後は次を受ける
  const s = setup({ preview: { status: 409, json: { error: "no-studies" } } });
  await start(s);
  assert.equal(s.x.busy(), false);
});

test("同時の依頼は busy（自分の進行中・ほかの転送の進行中）。backend の busy は failed/busy", async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const s = setup({ ask: async () => { await gate; return { response: 1 }; } });
  const a = await start(s);
  assert.deepEqual(await start(s), { ok: false, error: "busy" });
  release();
  await done(s.x, a);
  assert.equal((await start(s)).ok, true);
  const o = setup({ otherBusy: () => true });
  assert.deepEqual(await start(o), { ok: false, error: "busy" });
  assert.equal(o.log.asked.length, 0);
  const b = setup({ submit: { status: 409, json: { error: "busy" } } });
  const job = await done(b.x, await start(b));
  assert.deepEqual([job.state, job.error], ["failed", "busy"]);
});

test("done は全件が取り寄せ・送信されたときだけ。一部は incomplete、1 件も送れなければ failed。知らない文字列は持ち出さない", async () => {
  const run = async (final) => {
    const s = setup({ polls: [{ status: 200, json: final }], recipe: { skipMcpConfirm: true } });
    return done(s.x, await start(s));
  };
  assert.equal((await run(st("DONE", { retrieved: 2, sent: 2 }))).state, "done");
  assert.equal((await run(st("DONE", { retrieved: 2, sent: 1 }))).state, "incomplete", "数が合わないものは done にしない");
  assert.equal((await run(st("DONE", { retrieved: 2, sent: 2, failed: 1 }))).state, "incomplete");
  assert.equal((await run(st("DONE", { total: 0 }))).state, "incomplete", "0 件は done にしない");
  const inc = await run(st("INCOMPLETE", { retrieved: 2, sent: 1, failed: 1, error: "send-failed" }));
  assert.deepEqual([inc.state, inc.error, inc.sent], ["incomplete", "send-failed", 1]);
  const f = await run(st("FAILED", { error: "query-failed" }));
  assert.deepEqual([f.state, f.error], ["failed", "query-failed"]);
  const part = await run(st("FAILED", { retrieved: 2, sent: 1, error: "connect-failed" }));
  assert.equal(part.state, "incomplete");
  assert.equal((await run(st("FAILED", { error: "接続できません 10.20.30.50:2762" }))).error, "internal");
  assert.equal((await run(st("CANCELLED", { sent: 1 }))).state, "cancelled");
});

test("追跡が途切れたとき: 404 は job-lost、続けて失敗すると backend-unreachable。監査に件数を書かない。1 回の失敗では諦めない", async () => {
  const lost = setup({ polls: [{ status: 404, json: null }], recipe: { skipMcpConfirm: true } });
  const a = await done(lost.x, await start(lost));
  assert.deepEqual([a.state, a.error], ["failed", "job-lost"]);
  assert.equal(lost.log.audit[0].count, undefined);
  const down = setup({ polls: [new Error("ECONNREFUSED")], recipe: { skipMcpConfirm: true } });
  const b = await done(down.x, await start(down));
  assert.deepEqual([b.state, b.error], ["failed", "backend-unreachable"]);
  assert.equal(down.log.calls.filter((c) => c.method === "GET" && c.path.startsWith("/api/recipes/runs")).length, POLL_FAILURES);
  const flaky = setup({ polls: [new Error("x"), { status: 200, json: st("DONE", { retrieved: 2, sent: 2 }) }], recipe: { skipMcpConfirm: true } });
  assert.equal((await done(flaky.x, await start(flaky))).state, "done");
  const rej = setup({ submit: { status: 400, json: { error: "not-in-preview", message: "10.20.30.40" } }, recipe: { skipMcpConfirm: true } });
  const rj = await done(rej.x, await start(rej));
  assert.deepEqual([rj.state, rj.error], ["failed", "backend-rejected"]);
  assert.doesNotMatch(JSON.stringify(rj), SECRETS);
});

test("中止: 依頼が backend に届き CANCELLED。以後 sent は増えない。届かなければ cancel-failed。偽の runId は run-not-found", async () => {
  const log = { calls: [], audit: [] };
  let cancelled = false;
  const runId = `rr_${"1".repeat(32)}`;
  const x = createMcpRecipe({
    newId: () => runId,
    backend: async (method, path) => {
      log.calls.push({ method, path });
      if (path === "/api/recipes") return { status: 200, json: [{ ...RECIPE, skipMcpConfirm: true }] };
      if (path === "/api/dicom/remote-aes") return { status: 200, json: [SRC, DST] };
      if (path.endsWith("/preview")) return { status: 200, json: { studies: [STUDY], total: 1 } };
      if (path.endsWith("/cancel")) { cancelled = true; return { status: 200, json: st("RUNNING") }; }
      if (method === "POST") return { status: 200, json: st("QUEUED") };
      return { status: 200, json: cancelled ? st("CANCELLED", { retrieved: 1, sent: 1 }) : st("RUNNING", { retrieved: 1, sent: 1 }) };
    },
    ask: async () => ({ response: 0 }),
    audit: (r) => log.audit.push(r),
    sleep: async () => { if (!cancelled) assert.equal((await x.run("recipeCancel", { client: "c" }, { runId })).ok, true); },
  });
  const h = (await x.run("recipeList", { client: "c" }, {})).data.recipes[0].recipe;
  const r = await x.run("recipeRun", { client: "c" }, { recipe: h });
  const job = await done(x, r);
  assert.deepEqual(job, { runId, state: "cancelled", total: 2, retrieved: 1, sent: 1, failed: 0 });
  assert.equal(log.calls.filter((c) => c.path.endsWith("/cancel")).length, 1);
  assert.equal(log.audit[0].count, 1);
  await x.run("recipeCancel", { client: "c" }, { runId });
  assert.equal(log.calls.filter((c) => c.path.endsWith("/cancel")).length, 1, "終わったジョブへの中止は何もしない");
  // 届かない中止
  const id2 = `rr_${"2".repeat(32)}`;
  let result;
  let stop = false;
  const y = createMcpRecipe({
    newId: () => id2,
    backend: async (method, path) => {
      if (path === "/api/recipes") return { status: 200, json: [{ ...RECIPE, skipMcpConfirm: true }] };
      if (path === "/api/dicom/remote-aes") return { status: 200, json: [SRC, DST] };
      if (path.endsWith("/preview")) return { status: 200, json: { studies: [STUDY], total: 1 } };
      if (path.endsWith("/cancel")) return { status: 500, json: null };
      if (method === "POST") return { status: 200, json: st("QUEUED") };
      return { status: 200, json: stop ? st("DONE", { retrieved: 2, sent: 2 }) : st("RUNNING") };
    },
    ask: async () => ({ response: 0 }),
    audit: () => {},
    sleep: async () => { if (result === undefined) result = await y.run("recipeCancel", { client: "c" }, { runId: id2 }); stop = true; },
  });
  const h2 = (await y.run("recipeList", { client: "c" }, {})).data.recipes[0].recipe;
  const r2 = await y.run("recipeRun", { client: "c" }, { recipe: h2 });
  await done(y, r2);
  assert.deepEqual(result, { ok: false, error: "cancel-failed" });
  for (const bad of ["rr_" + "0".repeat(32), "../x", 5, undefined, BACKEND_RUN]) assert.deepEqual(await y.run("recipeCancel", { client: "c" }, { runId: bad }), { ok: false, error: "run-not-found" });
  assert.deepEqual(await y.run("recipeStatus", { client: "c" }, { runId: "x" }), { ok: false, error: "run-not-found" });
});

test("結果・射影・監査のどこにも、患者の値・UID・接続先・検査の札・エラー文が出ない（状況に付いて来ても落とす）", async () => {
  const dirty = st("FAILED", { retrieved: 1, sent: 0, failed: 2, ...DIRTY, host: DST.host, calledAet: DST.aeTitle });
  const s = setup({ polls: [{ status: 200, json: dirty }], recipe: { skipMcpConfirm: true } });
  const r = await start(s);
  const job = await done(s.x, r);
  assert.doesNotMatch(JSON.stringify(r.data) + JSON.stringify(job), SECRETS);
  const rec = JSON.stringify(s.log.audit);
  assert.doesNotMatch(rec, /10\.20\.30\.|2762|11112|PID-7788|YAMADA|1\.2\.840/);
  const P = createProjector({ includePhi: true });
  for (const name of NAMES.slice(1)) {
    const out = T.projectResult(name, { ...job, ...DIRTY, host: DST.host, destination: "PACS_DST", patientName: "YAMADA^TARO", total: 2, retrieved: 1, sent: 0, failed: 2 }, P);
    assert.deepEqual(Object.keys(out).sort(), ["error", "failed", "retrieved", "runId", "sent", "state", "total"]);
    assert.doesNotMatch(JSON.stringify(out), SECRETS);
  }
  assert.deepEqual(T.projectResult("recipe_run_status", { runId: "x", state: "running", error: "10.20.30.40:1", total: -1, sent: "9" }, P), { runId: "x", state: "running" });
  const list = T.projectResult("list_recipes", { recipes: [{ recipe: `rc_${"1".repeat(16)}`, name: "n", sourceAet: "A", destAet: "B", condition: "CT・今日", skipMcpConfirm: true, host: "10.20.30.40", id: RID, studies: [STUDY] }] }, P);
  assert.deepEqual(Object.keys(list.recipes[0]).sort(), ["condition", "destAet", "name", "recipe", "skipMcpConfirm", "sourceAet"]);
  assert.doesNotMatch(JSON.stringify(list), /10\.20|rcp_|PID-7788/);
});

test("tools: 設定オフでは一覧に出ず、呼んでも拒否（ほかの許可では開かない）。許可の既定はオフ", () => {
  const others = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowDbTransfer: true, allowPacsQuery: true, allowDicomSend: true };
  const on = { ...defaults(), allowRecipeRun: true };
  const P = createProjector({ includePhi: false });
  const args = { list_recipes: {}, run_recipe: { recipe: `rc_${"1".repeat(16)}` }, recipe_run_status: { runId: `rr_${"0".repeat(32)}` }, recipe_run_cancel: { runId: `rr_${"0".repeat(32)}` } };
  for (const name of NAMES) {
    assert.ok(!T.listTools(others).some((t) => t.name === name), name);
    assert.ok(T.listTools(on).some((t) => t.name === name), name);
    assert.deepEqual(T.buildRequest(name, args[name], { projector: P, prefs: others }), { error: "recipe-disabled" });
    assert.deepEqual(Object.keys(T.buildRequest(name, args[name], { projector: P, prefs: on })), ["main"]);
  }
  assert.ok(!T.listTools(on).some((t) => /send_dicom|pacs_|export_/.test(t.name)), "ほかの許可は開かない");
  assert.deepEqual(confirmationsFor(defaults(), { allowRecipeRun: true }), ["allowRecipeRun"]);
  assert.equal(defaults().allowRecipeRun, false);
});

test("tools: 引数の検査 — 札だけ。条件・宛先・確認・id・AE 名は受け付けない。偽の札・形の違う runId。拒否リストに /api/recipes", () => {
  const on = { ...defaults(), allowRecipeRun: true };
  const P = createProjector({ includePhi: false });
  const ctx = { projector: P, prefs: on };
  const h = `rc_${"a".repeat(16)}`;
  assert.deepEqual(T.buildRequest("run_recipe", { recipe: h }, ctx), { main: { kind: "recipeRun", recipe: h } });
  for (const k of ["modality", "dateRange", "sourceAet", "destAet", "destination", "host", "port", "skipMcpConfirm", "studies", "anonymize", "id", "name"]) {
    assert.deepEqual(T.buildRequest("run_recipe", { recipe: h, [k]: "x" }, ctx), { error: `unknown-arg:${k}` }, k);
    assert.deepEqual(T.buildRequest("list_recipes", { [k]: "x" }, ctx), { error: `unknown-arg:${k}` }, k);
  }
  for (const v of [RID, "PACS", "rc_zz", "../x", `RC_${"a".repeat(16)}`]) assert.deepEqual(T.buildRequest("run_recipe", { recipe: v }, ctx), { error: "unknown-recipe" }, v);
  assert.equal(T.buildRequest("run_recipe", {}, ctx).error, "missing-arg:recipe");
  for (const t of ["recipe_run_status", "recipe_run_cancel"]) {
    for (const v of [BACKEND_RUN, `dsj_${"0".repeat(32)}`, "rr_x"]) assert.equal(T.buildRequest(t, { runId: v }, ctx).error, "bad-arg:runId", v);
  }
  for (const [m, p] of [["GET", "/api/recipes"], ["PUT", "/api/recipes"], ["POST", `/api/recipes/${RID}/preview`], ["POST", `/api/recipes/${RID}/runs`], ["GET", `/api/recipes/runs/${BACKEND_RUN}`]]) {
    assert.equal(T.checkBackendCall(m, p).ok, false, p);
    assert.ok(T.DENIED.some((re) => re.test(p)), p);
  }
});
