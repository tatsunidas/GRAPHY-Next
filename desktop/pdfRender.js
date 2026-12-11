// プラグイン向け `host.renderPdf`: プラグインが組んだ HTML を、表示しない窓で PDF にする。
//
// 🔴 入力の HTML は信用しない。患者由来の文字（血管名・コメントなど）が入り得るので、
//    ・JavaScript を切る  ・sandbox  ・使い捨てのセッションで、**自前の画面（メモリ上の 1 URL）以外へは一切通信しない**
//    （`http(s):` `file:` を通すと、HTML 経由でローカルのファイルやイントラの URL を読みに行ける）
//    ・大きさに上限を付ける（巨大な HTML でのメモリ枯渇を防ぐ）
//    ・窓は成否にかかわらず破棄する。同時に走らせるのは 1 件。
// 🔴 `electron` を import しない（`node --test` が npm install 無しで走る）。必要なものは create() に渡す。

const MAX_HTML_BYTES = 8 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 15000;
const PAGE_SIZES = new Set(["A4", "Letter"]);
/** メモリ上で返す自前の画面の URL。これ以外の要求は全部止める。 */
const REPORT_SCHEME = "graphy-pdf";
const REPORT_URL = `${REPORT_SCHEME}://report/index.html`;

/** 要求の検証。通ったら正規化した値を返す。 */
function validateRequest(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return { ok: false, error: "bad-request" };
  const { html, pageSize, landscape } = req;
  if (typeof html !== "string" || html.length === 0) return { ok: false, error: "bad-request" };
  if (pageSize !== undefined && !PAGE_SIZES.has(pageSize)) return { ok: false, error: "bad-request" };
  if (landscape !== undefined && typeof landscape !== "boolean") return { ok: false, error: "bad-request" };
  // UTF-16 の長さの 3 倍が UTF-8 の上限なので、まず安い判定で弾き、通ったものだけ実バイトを数える
  if (html.length > MAX_HTML_BYTES || Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) return { ok: false, error: "too-large" };
  return { ok: true, html, pageSize: pageSize || "A4", landscape: landscape === true };
}

// 本体の印刷（用紙を mm で組んだページ）。プラグイン向けとは検証も順番待ちの列も別で、窓の守りは同じ。
// 上限はメモリの歯止め。画面の撮影は並べても画面 1 面ぶんで、4K を圧縮の効かない画像で埋めても base64 で約 32 MiB。
const MAX_PRINT_HTML_BYTES = 64 * 1024 * 1024;
const PRINT_PAPERS = new Set(["A4", "A3", "B4", "B5", "Letter"]);

// 紙への印刷に渡す用紙。Electron に名前の無い B 判（JIS）は大きさ（µm・縦置き）で渡す。
const PRINTER_PAGE_SIZES = { A4: "A4", A3: "A3", Letter: "Letter", B4: { width: 257000, height: 364000 }, B5: { width: 182000, height: 257000 } };

/** 本体の印刷の要求の検証。`mode` は PDF にする（既定）か、プリンタへ出すか。PDF の用紙の大きさと向きは HTML の `@page` が決める。 */
function validatePrintRequest(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return { ok: false, error: "bad-request" };
  const { html, paper, landscape, mode = "pdf", footer = "" } = req;
  if (mode !== "pdf" && mode !== "print") return { ok: false, error: "bad-request" };
  if (typeof html !== "string" || html.length === 0) return { ok: false, error: "bad-request" };
  if (!PRINT_PAPERS.has(paper)) return { ok: false, error: "bad-request" };
  if (typeof landscape !== "boolean") return { ok: false, error: "bad-request" };
  if (typeof footer !== "string" || footer.length > 300) return { ok: false, error: "bad-request" };
  if (html.length > MAX_PRINT_HTML_BYTES || Buffer.byteLength(html, "utf8") > MAX_PRINT_HTML_BYTES) return { ok: false, error: "too-large" };
  return { ok: true, html, paper, landscape, mode, ...(footer ? { footer } : {}) };
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 各ページの下端に文字とページ番号を入れる指定（余白はインチ）。 */
const footerOptions = (footer) => ({
  displayHeaderFooter: true,
  headerTemplate: "<span></span>",
  footerTemplate: `<div style="width:100%;box-sizing:border-box;padding:0 0.6in;display:flex;justify-content:space-between;font-size:8px;color:#333;font-family:'Noto Sans CJK JP','Noto Sans JP','Hiragino Sans','Yu Gothic','Meiryo',sans-serif"><span>${escapeHtml(footer)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
  margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 },
});

const PRINT_PROFILE = {
  validate: validatePrintRequest,
  // 余白は HTML の側で取る。下端の文字があるときだけ、ここで余白を空ける。
  pdfOptions: (v) => ({
    printBackground: true,
    preferCSSPageSize: true,
    ...(v && v.footer ? footerOptions(v.footer) : { margins: { top: 0, bottom: 0, left: 0, right: 0 } }),
  }),
  printerOptions: (v) => ({ silent: false, printBackground: true, color: true, margins: { marginType: "none" }, landscape: v.landscape, pageSize: PRINTER_PAGE_SIZES[v.paper] }),
};

const PLUGIN_PROFILE = {
  validate: validateRequest,
  pdfOptions: (v) => ({ pageSize: v.pageSize, landscape: v.landscape, printBackground: true, preferCSSPageSize: true }),
};

/** 窓の中から出る要求を通してよいか。自前の画面と、HTML に埋めた `data:` の画像だけ。 */
function isAllowedRequestUrl(url) {
  if (typeof url !== "string") return false;
  if (url === REPORT_URL) return true;
  return /^data:image\/(png|jpeg|gif|webp);base64,/i.test(url);
}

/**
 * @param {{ BrowserWindow: any, session: any, protocol?: any, randomId?: () => string, timeoutMs?: number }} deps
 * @param {{ validate: Function, pdfOptions: Function }} [profile] 省略時はプラグイン向け
 * @returns {(req: unknown, parent?: any) => Promise<{ok:true, bytes?: Uint8Array, blocked: string[]} | {ok:false, error?:string, canceled?:boolean}>}
 *   `parent` はプリンタへ出すときの OS の印刷ダイアログの親の窓
 */
function create(deps, profile = PLUGIN_PROFILE) {
  const { BrowserWindow, session } = deps;
  const timeoutMs = deps.timeoutMs || RENDER_TIMEOUT_MS;
  const randomId = deps.randomId || (() => `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  let chain = Promise.resolve();

  async function renderOne(v, parent) {
    const blocked = [];
    // 先頭に `persist:` を付けない ＝ ディスクに何も残らない使い捨てのセッション
    const ses = session.fromPartition(`graphy-pdf-${randomId()}`);
    let win = null;
    let timer = null;
    try {
      ses.webRequest.onBeforeRequest((details, cb) => {
        if (isAllowedRequestUrl(details.url)) cb({});
        else { blocked.push(String(details.url).slice(0, 200)); cb({ cancel: true }); }
      });
      ses.protocol.handle(REPORT_SCHEME, () => new Response(v.html, { headers: { "content-type": "text/html; charset=utf-8" } }));
      win = new BrowserWindow({
        show: false, width: 900, height: 1200,
        ...(v.mode === "print" && parent ? { parent } : {}),
        webPreferences: {
          session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
          javascript: false, webSecurity: true, allowRunningInsecureContent: false,
        },
      });
      const wc = win.webContents;
      wc.on("will-navigate", (e) => e.preventDefault());
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), timeoutMs); });
      await Promise.race([win.loadURL(REPORT_URL), timeout]);
      if (v.mode === "print") {
        // OS の印刷ダイアログは利用者が操作するので、打ち切らない。
        clearTimeout(timer);
        const [success, reason] = await new Promise((res) => wc.print(profile.printerOptions(v), (s, r) => res([s, r])));
        if (success) return { ok: true, blocked };
        if (/cancel/i.test(String(reason))) return { ok: false, canceled: true };
        console.warn(`[print] failed: ${reason}`);
        // プリンタが 1 台も無いと、OS の印刷の画面が出ずに失敗する。失敗した後にだけ調べる
        // （一覧の取得が当てにならない環境で、刷れるものを先に止めないため）。
        const printers = await wc.getPrintersAsync().catch(() => null);
        return { ok: false, error: printers && printers.length === 0 ? "no-printer" : "print-failed" };
      }
      const pdf = await Promise.race([
        wc.printToPDF(profile.pdfOptions(v)),
        timeout,
      ]);
      return { ok: true, bytes: new Uint8Array(pdf), blocked };
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      return { ok: false, error: msg === "timeout" ? "timeout" : "render-failed" };
    } finally {
      if (timer) clearTimeout(timer);
      try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* 破棄の失敗は握りつぶしてよい（結果は返す） */ }
      try { ses.protocol.unhandle(REPORT_SCHEME); } catch { /* 同上 */ }
    }
  }

  return function renderPdf(req, parent) {
    const v = profile.validate(req);
    if (!v.ok) return Promise.resolve(v);
    const run = chain.then(() => renderOne(v, parent));
    chain = run.catch(() => undefined);   // 1 件の失敗で後ろを止めない
    return run;
  };
}

module.exports = { create, validateRequest, validatePrintRequest, isAllowedRequestUrl, PRINT_PROFILE, MAX_HTML_BYTES, MAX_PRINT_HTML_BYTES, RENDER_TIMEOUT_MS, REPORT_URL };
