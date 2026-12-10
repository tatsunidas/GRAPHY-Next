// `node --test`。MCP の DICOM の宛先の一覧・自局の状態・C-ECHO。正例（通る）と負例（落ちる）の両方を持つ。
const test = require("node:test");
const assert = require("node:assert");

const { createMcpDicomOps, DESTINATION_RE, ECHO_RATE } = require("./mcpDicomOps");
const { createProjector } = require("./mcpProjection");
const { buildRecord } = require("./mcpAudit");
const { confirmationsFor, defaults } = require("./mcpPrefs");
const T = require("./mcpTools");

const AES = [
  { aeTitle: "PACS1", host: "pacs-host.example.test", port: 11112, tls: false, find: null },
  { aeTitle: "ARCHIVE", host: "10.20.30.40", port: 2762, tls: true },
];
const SECRETS = ["pacs-host.example.test", "11112", "10.20.30.40", "2762", "Connection refused"];
const NAMES = ["list_dicom_destinations", "get_dicom_node_status", "echo_dicom_destination"];

function fakeBackend({ echo = { success: true, status: 0, elapsedMs: 3, message: "C-ECHO succeeded" }, over = {}, throwOn } = {}) {
  const calls = [];
  const bodies = {
    "/api/dicom/remote-aes": AES,
    "/api/dicom/scp": { enabled: true, running: true, aeTitle: "GRAPHY", port: 11113, queryRetrieve: {} },
    "/api/dicom/receive-anonymize": { enabled: false, profile: { patientName: "SECRET-NAME" }, status: { recentRejections: ["Connection refused"] } },
    "/api/dicom/auto-send/status": { aeTitle: "PACS1", enabled: true, pending: 3, rejected: 0, lastError: "Connection refused 10.20.30.40" },
    "/api/dicom/echo": echo,
    ...over,
  };
  const backend = async (method, path, opts) => {
    calls.push({ method, path, body: opts?.body });
    if (throwOn && path === throwOn.path) throw Object.assign(new Error("x"), { name: throwOn.name });
    const b = bodies[path];
    return b && b.status500 ? { status: 500, json: { message: "boom" } } : { status: 200, json: b };
  };
  return { backend, calls };
}

const run = (ops, kind, desc = {}) => ops.run(kind, { client: "c1" }, desc);

test("destinations: 札と AE 名だけ。host・port・TLS は返さない", async () => {
  const ops = createMcpDicomOps({ backend: fakeBackend().backend });
  const r = await run(ops, "dicomDestinations");
  assert.deepEqual(r.data.destinations.map((d) => d.aeTitle), ["PACS1", "ARCHIVE"]);
  for (const d of r.data.destinations) {
    assert.match(d.destination, DESTINATION_RE);
    assert.deepEqual(Object.keys(d), ["destination", "aeTitle"]);
  }
  const s = JSON.stringify(r);
  for (const v of SECRETS) assert.equal(s.includes(v), false, v);
});

test("destinations: 札は起動ごとの鍵で変わる（別の起動の札は解決しない）", async () => {
  const a = createMcpDicomOps({ backend: fakeBackend().backend });
  const f = fakeBackend();
  const b = createMcpDicomOps({ backend: f.backend });
  const h = (await run(a, "dicomDestinations")).data.destinations[0].destination;
  assert.deepEqual(await run(b, "dicomEcho", { destination: h }), { ok: false, error: "unknown-destination" });
  assert.equal(f.calls.some((c) => c.path === "/api/dicom/echo"), false);
});

test("status: 固定の 3 項目。文面・プロファイルの値は返さない", async () => {
  const r = await run(createMcpDicomOps({ backend: fakeBackend().backend }), "dicomNodeStatus");
  assert.deepEqual(r, { ok: true, data: { receiving: true, receiveAnonymize: false, autoSendPending: 3 } });
});

test("status: 負例 — 読めない応答は 0 や false にせず失敗にする", async () => {
  for (const over of [{ "/api/dicom/auto-send/status": { status500: true } }, { "/api/dicom/scp": {} }, { "/api/dicom/receive-anonymize": null }]) {
    const r = await run(createMcpDicomOps({ backend: fakeBackend({ over }).backend }), "dicomNodeStatus");
    assert.deepEqual(r, { ok: false, error: "backend-failed" });
  }
});

test("echo: 札の宛先へ登録の host・port・TLS で送り、符号だけ返す", async () => {
  for (const [success, result] of [[true, "success"], [false, "failed"]]) {
    const f = fakeBackend({ echo: { success, status: success ? 0 : -1, elapsedMs: 1, message: "Connection refused 10.20.30.40" } });
    const ops = createMcpDicomOps({ backend: f.backend });
    const h = (await run(ops, "dicomDestinations")).data.destinations[1].destination;
    const r = await run(ops, "dicomEcho", { destination: h });
    assert.deepEqual(r, { ok: true, data: { destination: h, result }, auditDestination: "ARCHIVE" });
    assert.deepEqual(f.calls.at(-1), { method: "POST", path: "/api/dicom/echo", body: { host: "10.20.30.40", port: 2762, calledAet: "ARCHIVE", tls: true } });
  }
});

test("echo: 時間切れは failed、backend の異常は固定の符号", async () => {
  for (const [name, expected] of [["AbortError", "failed"], ["TypeError", null]]) {
    const ops = createMcpDicomOps({ backend: fakeBackend({ throwOn: { path: "/api/dicom/echo", name } }).backend });
    const h = (await run(ops, "dicomDestinations")).data.destinations[0].destination;
    const r = await run(ops, "dicomEcho", { destination: h });
    if (expected) assert.equal(r.data.result, expected);
    else assert.deepEqual(r, { ok: false, error: "backend-unreachable" });
  }
});

test("echo: 負例 — 未知の札・生の AE 名では通信しない", async () => {
  const f = fakeBackend();
  const ops = createMcpDicomOps({ backend: f.backend });
  for (const destination of [`ae_${"0".repeat(16)}`, "PACS1", "pacs-host.example.test:11112", undefined]) {
    assert.deepEqual(await run(ops, "dicomEcho", { destination }), { ok: false, error: "unknown-destination" });
  }
  assert.equal(f.calls.some((c) => c.path === "/api/dicom/echo"), false);
});

test("echo: 回数の上限を超えると通信せず rate-limited。時間が経てば戻る", async () => {
  const f = fakeBackend();
  let t = 0;
  const ops = createMcpDicomOps({ backend: f.backend, now: () => t });
  const destination = (await run(ops, "dicomDestinations")).data.destinations[0].destination;
  for (let i = 0; i < ECHO_RATE.max; i++) assert.equal((await run(ops, "dicomEcho", { destination })).ok, true);
  assert.deepEqual(await run(ops, "dicomEcho", { destination }), { ok: false, error: "rate-limited" });
  assert.equal(f.calls.filter((c) => c.path === "/api/dicom/echo").length, ECHO_RATE.max);
  t = ECHO_RATE.windowMs;
  assert.equal((await run(ops, "dicomEcho", { destination })).ok, true);
});

test("tools: 設定オフでは一覧に出ず、呼ぶと pacs-disabled。オンなら出る", () => {
  const off = { ...defaults(), includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowDbTransfer: true };
  const on = { ...defaults(), allowPacsQuery: true };
  const P = createProjector({ includePhi: false });
  for (const name of NAMES) {
    assert.equal(T.listTools(off).some((t) => t.name === name), false, name);
    assert.equal(T.listTools(on).some((t) => t.name === name), true, name);
    const args = name === "echo_dicom_destination" ? { destination: `ae_${"0".repeat(16)}` } : {};
    assert.deepEqual(T.buildRequest(name, args, { projector: P, prefs: off }), { error: "pacs-disabled" });
    assert.ok(T.buildRequest(name, args, { projector: P, prefs: on }).main);
  }
  assert.deepEqual(confirmationsFor(defaults(), { allowPacsQuery: true }), ["allowPacsQuery"]);
});

test("tools: 負例 — host・port・AE 名の引数と、札でない値は受けない。拒否リストは緩めていない", () => {
  const ctx = { projector: createProjector({ includePhi: true }), prefs: { ...defaults(), includePhi: true, allowPacsQuery: true } };
  const destination = `ae_${"0".repeat(16)}`;
  for (const k of ["host", "port", "calledAet", "aeTitle", "tls"]) {
    assert.deepEqual(T.buildRequest("echo_dicom_destination", { destination, [k]: "x" }, ctx), { error: `unknown-arg:${k}` });
    assert.deepEqual(T.buildRequest("list_dicom_destinations", { [k]: "x" }, ctx), { error: `unknown-arg:${k}` });
  }
  for (const v of ["PACS1", "127.0.0.1:104", "ae_XYZ"]) assert.deepEqual(T.buildRequest("echo_dicom_destination", { destination: v }, ctx), { error: "unknown-destination" });
  for (const p of ["/api/dicom/echo", "/api/dicom/send", "/api/dicom/qr/find"]) assert.equal(T.checkBackendCall("POST", p).ok, false, p);
  for (const p of ["/api/dicom/remote-aes", "/api/dicom/scp"]) assert.equal(T.checkBackendCall("GET", p).ok, false, p);
});

test("projection: 余分な項目（host・port・文面）が付いて来ても出さない", () => {
  const P = createProjector({ includePhi: true });
  const h = `ae_${"1".repeat(16)}`;
  const dirty = { host: "10.20.30.40", port: 2762, message: "Connection refused" };
  const out = [
    T.projectResult("list_dicom_destinations", { destinations: [{ destination: h, aeTitle: "A", ...dirty }], ...dirty }, P),
    T.projectResult("get_dicom_node_status", { receiving: true, receiveAnonymize: true, autoSendPending: 0, ...dirty }, P),
    T.projectResult("echo_dicom_destination", { destination: h, result: "failed", ...dirty }, P),
  ];
  const s = JSON.stringify(out);
  for (const v of SECRETS) assert.equal(s.includes(v), false, v);
});

test("audit: 宛先の AE 名は残す（16 文字・1 行）。host は項目が無い", () => {
  const r = buildRecord({ tool: "echo_dicom_destination", outcome: "ok", destination: `PACS1\n${"x".repeat(40)}`, host: "10.20.30.40", port: 2762 });
  assert.equal(r.destination.length, 16);
  assert.equal(/\n/.test(r.destination), false);
  assert.equal(JSON.stringify(r).includes("10.20.30.40"), false);
  assert.equal("destination" in JSON.parse(JSON.stringify(buildRecord({ tool: "get_status" }))), false);
});
