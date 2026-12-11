// 外部 AI クライアント（MCP）からの、DICOM の宛先の一覧・自局の状態・C-ECHO。データは動かさない（照会と取り寄せは mcpPacs.js）。
//
// 🔴 宛先は登録済みの AE だけ。AI は一覧の札（`ae_…`。起動ごとの鍵の HMAC）で指し、AE 名・host・port は渡せない。
//    host・port・TLS の有無・相手や backend の文面は AI に返さない（返すのは AE 名と、固定の符号・真偽・件数だけ）。
// 🔴 backend は main だけが呼ぶ（AI が組める要求の拒否リストに /api/dicom/echo を残したまま）。
// electron に依存しない（backend は呼ぶ側が渡す）。
const crypto = require("node:crypto");
const { oneLine } = require("./mcpAudit");

const DESTINATION_RE = /^ae_[0-9a-f]{16}$/;
/** C-ECHO の回数の上限（クライアントごと）。表示操作の制限（mcpViewerControl）と同じ値。連打で相手のサーバーを叩かせない。 */
const ECHO_RATE = { max: 20, windowMs: 10_000 };
/** AE タイトルの上限（DICOM の AE は 16 文字）。 */
const AE_MAX = 16;

class OpError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @param deps {
 *   backend(method, path, {body}?): Promise<{status:number, json:any}>,  // main の呼び出し。時間切れは AbortError で投げる
 *   now?(), key?
 * }
 */
function createMcpDicomOps({ backend, now = Date.now, key = crypto.randomBytes(32), rate = ECHO_RATE }) {
  const hits = new Map(); // クライアント名 → 直近の C-ECHO の時刻

  const handle = (aeTitle) => `ae_${crypto.createHmac("sha256", key).update(`ae\u0000${aeTitle}`).digest("hex").slice(0, 16)}`;

  /** 2xx の本文だけを使う。読めないものを 0 や false にしない。 */
  async function get(path) {
    const r = await backend("GET", path);
    if (!r || r.status < 200 || r.status >= 300 || !r.json) throw new OpError("backend-failed");
    return r.json;
  }

  async function destinations() {
    const list = await get("/api/dicom/remote-aes");
    if (!Array.isArray(list)) throw new OpError("backend-failed");
    return list.filter((a) => a && typeof a.aeTitle === "string" && a.aeTitle.trim() !== "");
  }

  async function list() {
    return { destinations: (await destinations()).map((a) => ({ destination: handle(a.aeTitle), aeTitle: oneLine(a.aeTitle, AE_MAX) })) };
  }

  async function status() {
    const scp = await get("/api/dicom/scp");
    const anon = await get("/api/dicom/receive-anonymize");
    const auto = await get("/api/dicom/auto-send/status");
    if (typeof scp.running !== "boolean" || typeof anon.enabled !== "boolean" || !Number.isInteger(auto.pending) || auto.pending < 0) throw new OpError("backend-failed");
    return { receiving: scp.running, receiveAnonymize: anon.enabled, autoSendPending: auto.pending };
  }

  function limited(client) {
    const t = now();
    const recent = (hits.get(client) ?? []).filter((x) => t - x < rate.windowMs);
    const over = recent.length >= rate.max;
    if (!over) recent.push(t);
    hits.set(client, recent);
    return over;
  }

  async function echo(client, destination) {
    if (!DESTINATION_RE.test(String(destination))) return { ok: false, error: "unknown-destination" };
    if (limited(client)) return { ok: false, error: "rate-limited" };
    const ae = (await destinations()).find((a) => handle(a.aeTitle) === destination);
    if (!ae) return { ok: false, error: "unknown-destination" };
    let result = "failed";
    try {
      const r = await backend("POST", "/api/dicom/echo", { body: { host: ae.host, port: ae.port, calledAet: ae.aeTitle, tls: ae.tls === true } });
      if (!r || r.status < 200 || r.status >= 300 || typeof r.json?.success !== "boolean") throw new OpError("backend-failed");
      if (r.json.success) result = "success";
    } catch (e) {
      if (!e || e.name !== "AbortError") throw e; // 時間内に相手が答えない場合は、疎通の失敗
    }
    return { ok: true, data: { destination, result }, auditDestination: ae.aeTitle };
  }

  /** 札・AE 名 → 登録済みの宛先（接続先を含む。main の中だけで使う）。無ければ null。 */
  const destination = async (h) => (DESTINATION_RE.test(String(h)) ? (await destinations()).find((a) => handle(a.aeTitle) === h) ?? null : null);
  const destinationByTitle = async (aeTitle) => (await destinations()).find((a) => a.aeTitle === aeTitle) ?? null;

  /** mcpBridge の口。 */
  async function run(kind, { client }, desc) {
    try {
      if (kind === "dicomDestinations") return { ok: true, data: await list() };
      if (kind === "dicomNodeStatus") return { ok: true, data: await status() };
      if (kind === "dicomEcho") return await echo(client, desc.destination);
      return { ok: false, error: "unknown-tool" };
    } catch (e) {
      return { ok: false, error: e instanceof OpError ? e.code : "backend-unreachable" };
    }
  }

  return { run, destination, destinationByTitle };
}

module.exports = { createMcpDicomOps, DESTINATION_RE, ECHO_RATE };
