// 院内の推論サーバーの登録（<dataDir>/inference-servers.json）。設計: fw/inference-server-design.md
//
// 計算機（compute-endpoints.json）とは別に持つ（コードを実行する接続ではなく、既定の計算機の選び方にも乗らない）。
// URL の規則は計算機と同じ parseUrl（平文 http は院内の宛先だけ）。トークンは secretStore。
// 🔴 electron を import しない。

const fs = require("node:fs");
const path = require("node:path");
const { ID_RE } = require("./aiProviders");
const { parseUrl } = require("./computeEndpoints");

const FILE_NAME = "inference-servers.json";
const MAX_SERVERS = 16;
const MAX_LABEL = 64;
const KINDS = new Set(["nninteractive", "monailabel"]);

let filePath = null;

function init(dataDir) {
  filePath = path.join(dataDir, FILE_NAME);
}

function secretKeyFor(id) {
  return `compute.inference.${id}.token`;
}

function validate(raw) {
  const problems = [];
  const servers = [];
  const list = raw && Array.isArray(raw.servers) ? raw.servers : null;
  if (!list) return { ok: false, problems: ["servers-not-array"], servers };
  if (list.length > MAX_SERVERS) problems.push("too-many");
  const seen = new Set();
  for (const s of list) {
    if (!s || typeof s.id !== "string" || !ID_RE.test(s.id) || seen.has(s.id)) {
      problems.push("bad-id");
      continue;
    }
    seen.add(s.id);
    if (!KINDS.has(s.kind)) {
      problems.push(`${s.id}:bad-kind`);
      continue;
    }
    const u = parseUrl(s.url);
    if (!u.ok) {
      problems.push(`${s.id}:${u.reason}`);
      continue;
    }
    const label = typeof s.label === "string" && s.label.trim() ? s.label.trim().slice(0, MAX_LABEL) : s.id;
    servers.push({ id: s.id, label, kind: s.kind, url: u.url, plaintext: u.plaintext });
  }
  return { ok: problems.length === 0, problems, servers };
}

/** 保存されている一覧。読めない・壊れている項目は使わない。 */
function get() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (e) {
    return { servers: [], problems: e && e.code === "ENOENT" ? [] : ["unreadable"] };
  }
  const v = validate(raw);
  return { servers: v.servers, problems: v.problems };
}

/** 1 件でも不正なら書かない（黙って消さない）。 */
function save(raw) {
  const v = validate(raw);
  if (!v.ok) return { ok: false, problems: v.problems };
  const stored = { version: 1, servers: v.servers.map(({ id, label, kind, url }) => ({ id, label, kind, url })) };
  fs.writeFileSync(`${filePath}.tmp`, JSON.stringify(stored, null, 2));
  fs.renameSync(`${filePath}.tmp`, filePath);
  return { ok: true, problems: [] };
}

/** 送り先が変わったか（確認を出す判断）。 */
function destinationOf(s) {
  return `${s.kind} ${s.url}`;
}

module.exports = { init, get, save, validate, secretKeyFor, destinationOf };
