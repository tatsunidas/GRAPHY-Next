// `node --test`。host.renderPdf の検証・通信の遮断・後始末・直列化（electron は偽物）。
const test = require("node:test");
const assert = require("node:assert");
const { create, validateRequest, isAllowedRequestUrl, MAX_HTML_BYTES, REPORT_URL } = require("./pdfRender");

test("要求の検証: 正例は既定値を補う", () => {
  assert.deepEqual(validateRequest({ html: "<p>x</p>" }), { ok: true, html: "<p>x</p>", pageSize: "A4", landscape: false });
  assert.deepEqual(validateRequest({ html: "x", pageSize: "Letter", landscape: true }), { ok: true, html: "x", pageSize: "Letter", landscape: true });
});

test("要求の検証: 型違い・未知のページ・空・過大は落ちる（負例）", () => {
  for (const bad of [null, undefined, [], "x", 1, {}, { html: "" }, { html: 1 }, { html: "x", pageSize: "A3" }, { html: "x", landscape: "yes" }]) {
    assert.deepEqual(validateRequest(bad), { ok: false, error: "bad-request" }, JSON.stringify(bad));
  }
  assert.deepEqual(validateRequest({ html: "a".repeat(MAX_HTML_BYTES + 1) }), { ok: false, error: "too-large" });
  // UTF-16 では上限以下でも、UTF-8 に直すと超える（日本語は 3 バイト）
  assert.deepEqual(validateRequest({ html: "あ".repeat(Math.ceil(MAX_HTML_BYTES / 3) + 1) }), { ok: false, error: "too-large" });
  assert.equal(validateRequest({ html: "a".repeat(MAX_HTML_BYTES) }).ok, true);
});

test("通信の遮断: 自前の画面と data: の画像だけ通す。http(s)・file・その他は全部止める", () => {
  assert.equal(isAllowedRequestUrl(REPORT_URL), true);
  assert.equal(isAllowedRequestUrl("data:image/png;base64,AAAA"), true);
  for (const u of [
    "http://127.0.0.1:8080/x.png", "https://example.com/a", "file:///etc/hostname", "ftp://x/y", "ws://x",
    "data:text/html;base64,AAAA", "data:image/svg+xml;base64,AAAA", "graphy-pdf://report/other.html",
    "javascript:alert(1)", "", null, undefined, 1,
  ]) {
    assert.equal(isAllowedRequestUrl(u), false, String(u));
  }
});

/** electron の偽物。作った窓・セッションを記録する。 */
function fakes(opts = {}) {
  const log = { windows: [], sessions: [], events: [] };
  const session = {
    fromPartition(name) {
      const s = {
        name, handler: null, hook: null, unhandled: false,
        webRequest: { onBeforeRequest(h) { s.hook = h; } },
        protocol: { handle(_scheme, h) { s.handler = h; }, unhandle() { s.unhandled = true; } },
      };
      log.sessions.push(s);
      return s;
    },
  };
  class BrowserWindow {
    constructor(o) {
      this.opts = o; this.destroyed = false; log.windows.push(this); log.events.push(`new${log.windows.length}`);
      this.webContents = {
        on() {}, setWindowOpenHandler() {},
        printToPDF: async (p) => { this.printOpts = p; if (opts.printFails) throw new Error("boom"); return Buffer.from("%PDF-1.4 fake"); },
      };
    }
    async loadURL(url) { this.url = url; if (opts.loadHangs) await new Promise(() => {}); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; log.events.push(`destroy${log.windows.indexOf(this) + 1}`); }
  }
  return { deps: { BrowserWindow, session, randomId: (() => { let i = 0; return () => String(++i); })(), timeoutMs: opts.timeoutMs }, log };
}

test("PDF が出る。窓は安全な設定で作られ、終わったら破棄される。セッションは使い捨て", async () => {
  const { deps, log } = fakes();
  const r = await create(deps)({ html: "<p>あ</p>", landscape: true });
  assert.equal(r.ok, true);
  assert.equal(Buffer.from(r.bytes).toString().startsWith("%PDF"), true);
  assert.ok(r.bytes instanceof Uint8Array);
  const w = log.windows[0];
  assert.equal(w.url, REPORT_URL);
  assert.deepEqual(
    { s: w.opts.webPreferences.sandbox, j: w.opts.webPreferences.javascript, n: w.opts.webPreferences.nodeIntegration, c: w.opts.webPreferences.contextIsolation, show: w.opts.show },
    { s: true, j: false, n: false, c: true, show: false });
  assert.equal(w.printOpts.landscape, true);
  assert.equal(w.printOpts.pageSize, "A4");
  assert.equal(w.destroyed, true);
  assert.match(log.sessions[0].name, /^graphy-pdf-/);
  assert.doesNotMatch(log.sessions[0].name, /^persist:/);
  assert.equal(log.sessions[0].unhandled, true);
  // 自前の画面の応答は、渡した HTML そのもの
  const res = await log.sessions[0].handler();
  assert.equal(await res.text(), "<p>あ</p>");
});

test("窓の中から出た外部要求は止め、止めた URL を結果に残す", async () => {
  const { deps, log } = fakes();
  const render = create(deps);
  const p = render({ html: "<img src='http://127.0.0.1:1/x'>" });
  // 描画中に外部要求が来た想定
  await new Promise((r) => setImmediate(r));
  const hook = log.sessions[0].hook;
  const seen = [];
  hook({ url: "http://127.0.0.1:1/x" }, (d) => seen.push(d));
  hook({ url: "file:///etc/hostname" }, (d) => seen.push(d));
  hook({ url: REPORT_URL }, (d) => seen.push(d));
  const r = await p;
  assert.deepEqual(seen, [{ cancel: true }, { cancel: true }, {}]);
  assert.deepEqual(r.blocked, ["http://127.0.0.1:1/x", "file:///etc/hostname"]);
});

test("失敗しても窓は破棄され、次の要求は通る（1 件の失敗で後ろを止めない）", async () => {
  const f1 = fakes({ printFails: true });
  const r1 = await create(f1.deps)({ html: "x" });
  assert.deepEqual(r1, { ok: false, error: "render-failed" });
  assert.equal(f1.log.windows[0].destroyed, true);

  const { deps, log } = fakes();
  const render = create(deps);
  const bad = await render({ html: "" });
  assert.deepEqual(bad, { ok: false, error: "bad-request" });
  assert.equal(log.windows.length, 0);          // 検証で落ちたら窓を作らない
  assert.equal((await render({ html: "ok" })).ok, true);
});

test("読み込みが固まったら timeout で返り、窓を破棄する", async () => {
  const { deps, log } = fakes({ loadHangs: true, timeoutMs: 30 });
  const r = await create(deps)({ html: "x" });
  assert.deepEqual(r, { ok: false, error: "timeout" });
  assert.equal(log.windows[0].destroyed, true);
});

test("同時に走るのは 1 件（2 件目は 1 件目の窓が消えてから作る）", async () => {
  const { deps, log } = fakes();
  const render = create(deps);
  const a = render({ html: "a" });
  const b = render({ html: "b" });
  await Promise.all([a, b]);
  assert.deepEqual(log.events, ["new1", "destroy1", "new2", "destroy2"]);
});

test("本体の印刷の検証: 5 つの用紙と向き。不正な値と大きすぎる HTML は拒否し、プラグイン向けは変えない", () => {
  const { validatePrintRequest, validateRequest, MAX_PRINT_HTML_BYTES, MAX_HTML_BYTES } = require("./pdfRender");
  for (const paper of ["A4", "A3", "B4", "B5", "Letter"]) {
    assert.deepEqual(validatePrintRequest({ html: "<p>x</p>", paper, landscape: false }), { ok: true, html: "<p>x</p>", paper, landscape: false, mode: "pdf" });
  }
  for (const bad of [null, [], {}, { html: "", paper: "A4", landscape: true }, { html: "x", paper: "A5", landscape: true }, { html: "x", paper: "A4" }, { html: "x", paper: "A4", landscape: "yes" }]) {
    assert.equal(validatePrintRequest(bad).error, "bad-request");
  }
  assert.equal(validatePrintRequest({ html: "x".repeat(MAX_PRINT_HTML_BYTES + 1), paper: "A4", landscape: true }).error, "too-large");
  assert.equal(validateRequest({ html: "x", pageSize: "A3" }).error, "bad-request");
  assert.equal(validateRequest({ html: "x".repeat(MAX_HTML_BYTES + 1) }).error, "too-large");
});

/** プリンタへ出すときの偽の窓。`wc.print` の応答は呼び出し側が返す。 */
function fakePrintDeps() {
  const state = { windows: [], prints: [], reply: null, printers: [{ name: "p" }] };
  const BrowserWindow = function (opts) {
    const win = {
      opts, destroyed: false,
      webContents: {
        on() {}, setWindowOpenHandler() {},
        print(options, cb) { state.prints.push(options); state.reply = cb; },
        async getPrintersAsync() { if (state.printers === "error") throw new Error("x"); return state.printers; },
        async printToPDF() { return Buffer.from("%PDF"); },
      },
      async loadURL() {},
      isDestroyed() { return this.destroyed; },
      destroy() { this.destroyed = true; },
    };
    state.windows.push(win);
    return win;
  };
  const session = { fromPartition: () => ({ webRequest: { onBeforeRequest() {} }, protocol: { handle() {}, unhandle() {} } }) };
  return { deps: { BrowserWindow, session, timeoutMs: 20 }, state };
}

test("プリンタへの印刷: ダイアログの操作中は打ち切らず、応答のあとで窓を破棄する", async () => {
  const { PRINT_PROFILE } = require("./pdfRender");
  const { deps, state } = fakePrintDeps();
  const render = create(deps, PRINT_PROFILE);
  const parent = { name: "viewer" };
  const run = render({ html: "x", paper: "B5", landscape: true, mode: "print" }, parent);
  await new Promise((r) => setTimeout(r, 80)); // 打ち切り（20ms）より長く待つ
  assert.equal(state.windows[0].destroyed, false);
  assert.equal(state.windows[0].opts.parent, parent);
  assert.equal(state.windows[0].opts.show, false);
  assert.deepEqual(state.prints[0], { silent: false, printBackground: true, color: true, margins: { marginType: "none" }, landscape: true, pageSize: { width: 182000, height: 257000 } });
  state.reply(true, "");
  assert.deepEqual(await run, { ok: true, blocked: [] });
  assert.equal(state.windows[0].destroyed, true);
});

test("プリンタへの印刷: 取り消しと失敗を区別する。PDF のときは親を付けない。不正な mode は拒否", async () => {
  const { PRINT_PROFILE } = require("./pdfRender");
  const { deps, state } = fakePrintDeps();
  const render = create(deps, PRINT_PROFILE);
  for (const [reason, want] of [["cancelled", { ok: false, canceled: true }], ["failed", { ok: false, error: "print-failed" }]]) {
    const run = render({ html: "x", paper: "A4", landscape: false, mode: "print" });
    await new Promise((r) => setTimeout(r, 5));
    state.reply(false, reason);
    assert.deepEqual(await run, want);
  }
  assert.equal(state.prints[0].pageSize, "A4");
  await render({ html: "x", paper: "A4", landscape: false }, { name: "viewer" });
  assert.equal(state.windows.at(-1).opts.parent, undefined);
  assert.equal((await render({ html: "x", paper: "A4", landscape: false, mode: "silent" })).error, "bad-request");
});

test("プリンタへの印刷: 失敗してプリンタが 0 台なら no-printer。取り消しと、台数を調べられないときは変えない", async () => {
  const { PRINT_PROFILE } = require("./pdfRender");
  const { deps, state } = fakePrintDeps();
  const render = create(deps, PRINT_PROFILE);
  for (const [printers, reason, want] of [
    [[], "Invalid printer settings", { ok: false, error: "no-printer" }],
    [[], "cancelled", { ok: false, canceled: true }],
    ["error", "failed", { ok: false, error: "print-failed" }],
  ]) {
    state.printers = printers;
    const run = render({ html: "x", paper: "A4", landscape: false, mode: "print" });
    await new Promise((r) => setTimeout(r, 5));
    state.reply(false, reason);
    assert.deepEqual(await run, want);
    assert.equal(state.windows.at(-1).destroyed, true);
  }
});

test("本体の印刷: footer を指定したときだけ、各ページの下端にエスケープした文字とページ番号を付ける", () => {
  const { PRINT_PROFILE } = require("./pdfRender");
  const base = { html: "x", paper: "A4", landscape: false };
  const plain = PRINT_PROFILE.validate(base);
  assert.deepEqual(PRINT_PROFILE.pdfOptions(plain), { printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  const o = PRINT_PROFILE.pdfOptions(PRINT_PROFILE.validate({ ...base, footer: 'ID <1> & "x"' }));
  assert.equal(o.displayHeaderFooter, true);
  assert.ok(o.footerTemplate.includes("ID &#60;1&#62; &#38; &#34;x&#34;"));
  assert.ok(!o.footerTemplate.includes("<1>"));
  assert.ok(o.footerTemplate.includes('class="totalPages"'));
  assert.ok(o.margins.bottom > 0);
  assert.equal(PRINT_PROFILE.validate({ ...base, footer: 1 }).ok, false);
  assert.equal(PRINT_PROFILE.validate({ ...base, footer: "a".repeat(301) }).ok, false);
});
