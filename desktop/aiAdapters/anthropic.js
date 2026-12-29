// Anthropic Messages API の電文アダプタ（`POST /v1/messages`、API 版 2026-10-21。公式文書で 2026-12-29 に確認）。
//
// 気をつける点:
//   - この版は temperature / top_p / top_k を送ると 400 になるので、送らない。
//   - 思考は指定しない（モデルの既定）。ツールの往復中は、応答の content（thinking と signature を含む）を
//     変えずに返す必要がある。応答の content を最初の呼び出しの providerState に持たせ、往復の中だけで返す。
//   - 断られた応答は HTTP 200 の `stop_reason: "refusal"`。ツールは `stop_reason: "tool_use"` のときだけ実行させる。
// `electron` を import しない。

const wire = require("./wire");

const KIND = "anthropic";
const DEFAULT_ENDPOINT = "https://api.anthropic.com";
/** `anthropic-version` ヘッダの値。提供元の `apiVersion` があればそちらを使う。 */
const DEFAULT_API_VERSION = "2026-10-21";
const DEFAULT_AUTH = { header: "x-api-key", prefix: "" };
/** `max_tokens` は必須。思考の分もここに含まれる。応答が途中で切れない大きさにする。 */
const MAX_TOKENS = 16000;
const SUPPORTED = new Set(["image-to-text", "text-to-text"]);
const PROTECTED_KEYS = new Set(["messages", "system", "tools", "tool_choice", "model", "stream", "temperature", "top_p", "top_k"]);

const asRecord = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);

function supports(capability) {
  return SUPPORTED.has(capability);
}
function modelInPath() {
  return false;
}

function headersFor(req, extra) {
  const provider = req.provider || {};
  const own = {
    ...extra,
    "anthropic-version": req.apiVersion || DEFAULT_API_VERSION,
    ...wire.authHeaders(provider, req.apiKey, DEFAULT_AUTH),
  };
  return wire.mergeHeaders(own, provider.headers);
}

const imageBlock = (mimeType, data) => ({ type: "image", source: { type: "base64", media_type: mimeType || "image/png", data } });

/** 会話 → `system` と `messages`。連続する tool 結果は 1 つの user にまとめる。 */
function toMessages(messages) {
  const system = [];
  const out = [];
  const lastUser = messages.reduce((at, m, i) => (m.role === "user" ? i : at), -1);
  messages.forEach((m, i) => {
    const text = wire.messageText(m);
    if (m.role === "system") {
      if (text) system.push(text);
      return;
    }
    if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: String(m.toolCallId || ""), content: text };
      const last = out[out.length - 1];
      if (last && last.role === "user" && last.content.every((c) => c.type === "tool_result")) last.content.push(block);
      else out.push({ role: "user", content: [block] });
      return;
    }
    if (m.role === "assistant") {
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
      const kept = calls[0] && calls[0].providerState && calls[0].providerState.anthropicContent;
      // 進行中の往復だけ、受け取ったとおりに返す。前の発言の分は、思考の無い形に組み直してよい。
      if (i > lastUser && Array.isArray(kept) && kept.length > 0) {
        out.push({ role: "assistant", content: kept });
        return;
      }
      const content = [];
      if (text) content.push({ type: "text", text });
      for (const c of calls) content.push({ type: "tool_use", id: String(c.id), name: String(c.name), input: c.args || {} });
      if (content.length > 0) out.push({ role: "assistant", content });
      return;
    }
    const content = (Array.isArray(m.images) ? m.images : []).map((im) => imageBlock(im.mimeType, im.base64));
    if (text) content.push({ type: "text", text });
    if (content.length > 0) out.push({ role: "user", content });
  });
  return { system, messages: out };
}

function buildChatRequest(req) {
  const provider = req.provider || {};
  const { system, messages } = toMessages(req.messages);
  const tools = provider.toolMode === "none" ? [] : req.tools || [];
  const body = {
    model: req.model,
    max_tokens: MAX_TOKENS,
    messages,
    ...(system.length > 0 ? { system: system.join("\n\n") } : {}),
    ...(tools.length > 0
      ? { tools: tools.map((t) => ({ name: t.name, description: t.description || "", input_schema: t.parameters || { type: "object", properties: {} } })) }
      : {}),
    ...(req.stream ? { stream: true } : {}),
  };
  if (asRecord(req.providerOptions)) {
    for (const [k, v] of Object.entries(req.providerOptions)) if (!PROTECTED_KEYS.has(k)) body[k] = v;
  }
  return {
    path: wire.pathFor(provider, "text-to-text", "/v1/messages"),
    headers: headersFor(req, { "Content-Type": "application/json", ...(req.stream ? { Accept: "text/event-stream" } : {}) }),
    body: Buffer.from(JSON.stringify(body), "utf8"),
    streaming: !!req.stream,
  };
}

/** 画像 1 枚＋指示、または指示だけの 1 往復。 */
function buildRequest(req) {
  if (!supports(req.capability)) return { error: "unsupported-capability" };
  if (req.capability === "text-to-text") {
    return buildChatRequest({ ...req, messages: [{ role: "user", text: req.prompt }] });
  }
  const body = {
    model: req.model,
    max_tokens: MAX_TOKENS,
    messages: [{
      role: "user",
      content: [
        ...(req.images || [{ base64: req.imageBase64, mimeType: req.mimeType }]).map((im) => imageBlock(im.mimeType, im.base64)),
        { type: "text", text: req.prompt },
      ],
    }],
  };
  if (asRecord(req.providerOptions)) {
    for (const [k, v] of Object.entries(req.providerOptions)) if (!PROTECTED_KEYS.has(k)) body[k] = v;
  }
  return {
    path: wire.pathFor(req.provider, req.capability, "/v1/messages"),
    headers: headersFor(req, { "Content-Type": "application/json" }),
    body: Buffer.from(JSON.stringify(body), "utf8"),
  };
}

/** content の並びと stop_reason → 提供元非依存の形。 */
function fromContent(content, stopReason, usage, model) {
  const texts = [];
  const toolCalls = [];
  for (const b of content) {
    const block = asRecord(b);
    if (!block) continue;
    if (block.type === "text" && typeof block.text === "string" && block.text) texts.push(block.text);
    if (block.type === "tool_use" && typeof block.name === "string" && block.name) {
      const parsed = block.argsError ? { args: {}, argsError: block.argsError } : wire.parseToolArgs(block.input);
      toolCalls.push({
        id: typeof block.id === "string" && block.id ? block.id : `call-${toolCalls.length}`,
        name: block.name,
        args: parsed.args,
        ...(parsed.argsError ? { argsError: parsed.argsError } : {}),
      });
    }
  }
  const out = {};
  const text = texts.join("").trim();
  if (text) out.text = text;
  if (toolCalls.length > 0 && stopReason === "tool_use") {
    toolCalls[0].providerState = { anthropicContent: content.map(({ argsError, ...b }) => b) };
    out.toolCalls = toolCalls;
  }
  if (stopReason) out.finishReason = stopReason;
  if (stopReason === "refusal" || (!out.text && !out.toolCalls && stopReason && stopReason !== "end_turn")) {
    out.blockReason = stopReason;
  }
  const u = asRecord(usage);
  const counted = wire.usageOf(u && u.input_tokens, u && u.output_tokens);
  if (counted) out.usage = counted;
  const mv = wire.modelVersionOf(model);
  if (mv) out.modelVersion = mv;
  return out;
}

function normalizeChat(json) {
  const root = asRecord(json);
  if (!root || !Array.isArray(root.content)) return {};
  return fromContent(root.content, typeof root.stop_reason === "string" ? root.stop_reason : null, root.usage, root.model);
}

function normalize(json) {
  const n = normalizeChat(json);
  const out = {};
  if (n.text) out.text = n.text;
  if (n.blockReason) out.blockReason = n.blockReason;
  return out;
}

/** SSE。`push(data)` は 1 イベントの本文。`result()` は非ストリーミングと同じ形。 */
function createStreamParser() {
  const blocks = [];
  const partial = new Map();
  let stopReason = null;
  let model = null;
  const usage = {};
  return {
    push(data) {
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        return [];
      }
      const ev = asRecord(json);
      if (!ev) return [];
      if (ev.type === "error") {
        const e = asRecord(ev.error) || {};
        throw new Error(`stream error: ${e.type || "unknown"}: ${e.message || ""}`);
      }
      if (ev.type === "message_start" && asRecord(ev.message)) {
        model = ev.message.model;
        Object.assign(usage, asRecord(ev.message.usage) || {});
      } else if (ev.type === "content_block_start" && asRecord(ev.content_block)) {
        blocks[ev.index] = { ...ev.content_block };
      } else if (ev.type === "content_block_delta" && asRecord(ev.delta) && blocks[ev.index]) {
        const b = blocks[ev.index];
        const d = ev.delta;
        if (d.type === "text_delta" && typeof d.text === "string") {
          b.text = (b.text || "") + d.text;
          return d.text ? [{ type: "delta", text: d.text }] : [];
        }
        if (d.type === "input_json_delta") partial.set(ev.index, (partial.get(ev.index) || "") + (d.partial_json || ""));
        if (d.type === "thinking_delta") b.thinking = (b.thinking || "") + (d.thinking || "");
        if (d.type === "signature_delta") b.signature = (b.signature || "") + (d.signature || "");
      } else if (ev.type === "content_block_stop" && blocks[ev.index] && blocks[ev.index].type === "tool_use") {
        const parsed = wire.parseToolArgs(partial.get(ev.index) || "");
        blocks[ev.index].input = parsed.args;
        if (parsed.argsError) blocks[ev.index].argsError = parsed.argsError;
      } else if (ev.type === "message_delta") {
        if (asRecord(ev.delta) && typeof ev.delta.stop_reason === "string") stopReason = ev.delta.stop_reason;
        Object.assign(usage, asRecord(ev.usage) || {});
      }
      return [];
    },
    result() {
      return fromContent(blocks.filter(Boolean), stopReason, usage, model);
    },
  };
}

/** `GET /v1/models`。ページ送りは `after_id`。 */
function buildListRequest(req) {
  const q = `?limit=1000${req.pageToken ? `&after_id=${encodeURIComponent(req.pageToken)}` : ""}`;
  return { path: `/v1/models${q}`, headers: headersFor(req, { Accept: "application/json" }) };
}

function parseModelList(json) {
  const data = asRecord(json) && Array.isArray(json.data) ? json.data : null;
  if (!data) return null;
  return {
    ids: data.map((m) => (asRecord(m) && typeof m.id === "string" ? m.id : null)).filter(Boolean),
    next: json.has_more === true && typeof json.last_id === "string" ? json.last_id : null,
  };
}

module.exports = {
  KIND,
  DEFAULT_AUTH,
  DEFAULT_ENDPOINT,
  DEFAULT_API_VERSION,
  MAX_TOKENS,
  modelInPath,
  supports,
  buildRequest,
  buildChatRequest,
  normalize,
  normalizeChat,
  createStreamParser,
  buildListRequest,
  parseModelList,
};
