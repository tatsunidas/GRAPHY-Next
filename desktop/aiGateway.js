// 外部 AI へのリクエストを中継する層。電文の組み立てと応答の正規化は
// aiAdapters/<kind>.js が持つ（設計: fw/ai-routing-design.md）。
//
// なぜ main プロセスに置くのか:
//   製品ビルドの CSP（frontend/vite.config.ts の cspPlugin）が
//   `connect-src 'self' http://localhost:* http://127.0.0.1:*` を注入するため、
//   レンダラから generativelanguage.googleapis.com へは到達できない。
//   しかも **dev では CSP を注入しない**ので、レンダラ直叩きは「開発では動くが
//   配布ビルドだけ壊れる」という最悪の壊れ方をする（v0.2.1〜v0.2.3 の実例）。
//   既存の graphy:check-update（api.github.com）が同じ理由で main に居る。
//
// ここでやらないこと（意図的に）:
//   レスポンスの解釈・画像デコード・プロンプト組み立ては一切しない。
//   それらは全部プラグイン側の TypeScript に置いて vitest で試験する。
//   main.js には単体テストの仕組みが無いため、テストできない層を厚くしない。

const aiHttp = require("./aiHttp");
const secretStore = require("./secretStore");
const gemini = require("./aiAdapters/gemini");
const openai = require("./aiAdapters/openai");
const anthropic = require("./aiAdapters/anthropic");
const aiProviders = require("./aiProviders");

/** `kind` → アダプタ。提供元を足すときはここに 1 行足す（設計 §4.2）。 */
const ADAPTERS = {
  [gemini.KIND]: gemini,
  [openai.KIND]: openai,
  [openai.KIND_AZURE]: openai,
  [anthropic.KIND]: anthropic,
};

/** 旧名（`statusOf` の既存呼び出し互換のために公開したまま）。 */
const SECRET_KEY = aiProviders.LEGACY_SECRET_KEY;
/** 送信画像の上限。これを超えるものはプラグイン側の縮小漏れなので、ここで弾く。 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * 宛先に送る直前に呼ぶ準備（この PC のローカル LLM を遅延起動して endpoint を確定する）。
 * `fn(provider)` → `{ok:true}` か `{ok:false, error}`。electron に依存させないため、結線は main.js が行う。
 */
let prepareHook = null;
function setPrepareHook(fn) {
  prepareHook = typeof fn === "function" ? fn : null;
}

/**
 * 会話 1 ターンごとの記録の受け口（本文なしの 1 件。`aiRequestLog.createRequestLog().append`）。electron に依存させないため、結線は main.js が行う。
 * 無ければ何もしない。フックの例外で会話を止めない。
 */
let requestLogHook = null;
function setRequestLogHook(fn) {
  requestLogHook = typeof fn === "function" ? fn : null;
}

/**
 * 画像を送る前の関門（`aiImageGate.createImageGate()`）。結線は main.js が行う。
 * 🔴 **無ければ画像は送らない。** 配線を忘れた経路が、確認なしで送れてしまわないように。
 */
let imageGate = null;
function setImageGate(gate) {
  imageGate = gate || null;
}

/** API キーなしの院内サーバーの宛先が承認済みか（`aiKeylessApproval`）。結線は main.js。無ければ未承認。 */
let keylessCheck = () => false;
function setKeylessCheck(fn) {
  keylessCheck = typeof fn === "function" ? fn : () => false;
}

/** 鍵なしの提供元で、この PC でも承認済みでもない宛先。ここへは何も送らない。 */
function keylessBlocked(provider) {
  return provider.auth === "none" && !aiProviders.isThisPcProvider(provider) && keylessCheck(provider.endpoint) !== true;
}

/** 関門と記録に渡す宛先の説明。 */
function destinationFor(provider) {
  const t = targetOf(provider);
  return {
    label: provider.label || provider.id,
    host: t.display,
    endpoint: provider.endpoint,
    plaintext: t.plaintext,
    thisPc: aiProviders.isThisPcProvider(provider),
  };
}

/** 同時実行は 1 本に限る。誤操作や暴走ループで課金が積み上がるのを防ぐ。 */
let inFlight = false;

/**
 * モデル名の形。**入る場所で厳しさを変える。**
 *
 * <p>🔴 **URL のパスに入るときは厳格**（パス・インジェクション防止）。Gemini は常にパス、
 * Azure はデプロイ名をパスに入れる。
 * <p>🔑 **body に入るときはスラッシュを許す。** OpenRouter 系のモデル名は `openai/gpt-4o` の形で、
 * 厳格側だけで検査していると**足せるはずの提供元が登録できない**（一般化を妨げていた 1 つ）。
 * それでも制御文字・引用符・空白は許さない（JSON の中に入るため）。
 */
function validModel(model, inPath) {
  if (typeof model !== "string" || model.length === 0 || model.length > 120) return false;
  return inPath ? /^[A-Za-z0-9._-]+$/.test(model) : /^[A-Za-z0-9._\-\/:]+$/.test(model);
}

/**
 * API バージョンも URL パスに入るので同様に検査する。
 * 既定を v1beta にしてあるのは、新モデルの機能が先に載るのが常に v1beta 側だから。
 * 公式ドキュメントの例は v1 を使うので、必要なら設定から切り替えられるようにしてある。
 */
function validApiVersion(v) {
  // 🔑 使わない提供元もある（OpenAI の公開 API はパスに版を持たない）。未指定は許す。
  //    Azure の `2024-10-21` のような日付形も通す必要がある。
  if (v == null) return true;
  // 🔴 `..` はパス要素に入ると 1 つ上の階層を指す。`.` を許しているので明示的に弾く。
  if (typeof v !== "string" || v.includes("..")) return false;
  return /^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/.test(v);
}

/**
 * エラー文からキーを消す。Google のエラー本文がリクエストを反射することがあるため、
 * 例外メッセージをそのまま UI やログへ流すと鍵が漏れうる。
 */
function mask(text, key) {
  let s = String(text == null ? "" : text);
  // 🔴 **長さの下限を付けない。** 短い鍵（試験用の値や院内サーバの簡易鍵）が素通りする。
  if (key) s = s.split(key).join("***REDACTED***");
  s = scrubSecrets(s);
  return s.length > 2000 ? `${s.slice(0, 2000)}…` : s;
}

/**
 * 鍵らしい文字列を消す。
 *
 * <p>🔑 **鍵そのものと一致しなくても消す。** 提供元が鍵を一部だけ（`sk-abc…XYZ`）返すことがあり、
 * `auth.header` を設定で選べる以上、**相手が本文に反射する経路を全部は読めない**。
 * だから形で消す。
 */
function scrubSecrets(text) {
  return String(text)
    .replace(/\b(sk|xai|gsk|sk-ant|sk-proj)-[A-Za-z0-9_-]{6,}/g, "***REDACTED***")
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, "***REDACTED***")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{6,}=*/gi, "Bearer ***REDACTED***");
}

// 送出は aiHttp.js（テストで差し替えられるようにモジュール越しに呼ぶ）。
/**
 * 画像 1 枚 ＋ 指示を送り、**提供元非依存の形**で返す。
 *
 * <p>🔑 応答の解釈はアダプタが行う。以前は生 JSON をそのまま返し、プラグインが
 * `candidates[].content.parts[]` を読んでいた——提供元が増えるとプラグインごとに
 * 解釈が生えるので、ここへ寄せた（設計 §3.2）。
 *
 * @param {{capability?: string, model: string, apiVersion?: string, prompt: string,
 *          imageBase64: string, mimeType: string, responseModalities?: string[],
 *          temperature?: number, providerOptions?: object}} req
 * @param {{sender: "assistant"|"plugin"|"report", pluginName?: string}} [ctx] 呼び出し元。**main が決める**（要求の中身からは取らない）。
 *   無ければプラグイン扱い。`report`（レポートの下書き）だけが `req.images`（複数枚）を使える。
 * @returns {Promise<object>} **例外を投げずに結果で返す。**
 *   鍵入りのスタックトレースが IPC 境界を越えるのを避けるため。
 */
async function generate(req, ctx) {
  if (!req) return { ok: false, error: "empty-request" };

  // 🔴 **宛先とモデルは本体が決める。** プラグインが名指ししてきても、用途が来ていれば
  //    レジストリの解決を優先する——宛先を呼び出し側に決めさせない（設計 §3.1）。
  // 会話は `chat()` の仕事（画像 1 枚の単発とは経路も錠も別）。
  if (req.capability === "text-to-text" || req.capability === "speech-to-text") return { ok: false, error: "unsupported-capability", kind: "capability" };
  const plan = resolvePlan(req);
  if (!plan.ok) return plan;
  const { provider, adapter, model } = plan;

  const apiKey = secretForProvider(provider.id);
  if (!apiKey && provider.auth !== "none") return { ok: false, error: "no-api-key" };
  if (keylessBlocked(provider)) return { ok: false, error: "keyless-not-approved" };
  if (!validModel(model, adapter.modelInPath(provider))) return { ok: false, error: "invalid-model" };
  const apiVersion = resolveApiVersion(provider, adapter, req);
  if (!validApiVersion(apiVersion)) return { ok: false, error: "invalid-api-version" };
  if (typeof req.prompt !== "string" || req.prompt.length === 0) return { ok: false, error: "empty-prompt" };
  const sender = ctx && (ctx.sender === "assistant" || ctx.sender === "report") ? ctx.sender : "plugin";
  // 要求に `images` があっても、レポートの下書き以外は 1 枚（`imageBase64`）だけを見る
  const images = sender === "report" ? (Array.isArray(req.images) ? req.images : []) : [{ base64: req.imageBase64, origin: req.origin }];
  if (images.length === 0 || images.some((im) => !im || typeof im.base64 !== "string" || im.base64.length === 0)) return { ok: false, error: "empty-image" };
  if (images.some((im) => im.base64.length > MAX_IMAGE_BYTES)) return { ok: false, error: "image-too-large" };
  if (images.reduce((n, im) => n + im.base64.length, 0) > MAX_CHAT_BODY_BYTES) return { ok: false, error: "request-too-large" };
  if (inFlight) return { ok: false, error: "busy" };
  if (!imageGate) return { ok: false, error: "egress-gate-missing" };

  const target = targetOf(provider);
  inFlight = true; // 確認の窓を開いている間も、次の要求は受けない
  let gated;
  try {
    gated = await imageGate.check({
      sender,
      pluginName: ctx && ctx.pluginName,
      destination: destinationFor(provider),
      model,
      instruction: req.prompt,
      images,
    });
  } catch (e) {
    console.error("[ai] 送信の関門で失敗:", e && e.message);
    gated = { ok: false, error: "egress-gate-failed" };
  } finally {
    inFlight = false;
  }
  if (!gated.ok) return { ok: false, error: gated.error };
  const image = gated.images[0];
  const built = adapter.buildRequest({ ...req, model, apiVersion, apiKey, provider, imageBase64: image.base64, mimeType: image.mimeType,
    images: sender === "report" ? gated.images : undefined });
  if (built.error) return { ok: false, error: built.error, kind: "capability" };
  const provenance = {
    providerId: provider.id,
    kind: provider.kind,
    model,
    endpointHost: target.display,
    // 🔑 平文で送ったことは作品の由来として残す（院内ホストだけ起こりうる）。
    ...(target.plaintext ? { plaintext: true } : {}),
  };

  inFlight = true;
  try {
    const res = await aiHttp.post(target, built.path, built.headers, built.body);
    if (res.statusCode !== 200) {
      const msg = (res.json && res.json.error && res.json.error.message) || res.text || `HTTP ${res.statusCode}`;
      // 認証失敗だけは呼び出し側で「鍵を入れ直して」と案内したいので区別する。
      const kind = res.statusCode === 400 || res.statusCode === 401 || res.statusCode === 403 ? "auth-or-request" : "http";
      console.error(`[ai] ${provider.id} エラー ${res.statusCode}:`, mask(msg, apiKey));
      return { ok: false, error: mask(msg, apiKey), status: res.statusCode, kind };
    }
    if (!res.json) return { ok: false, error: "invalid-json", status: 200 };

    const norm = adapter.normalize(res.json);
    // 🔴 **何も取れていないのに成功を返さない。** 200 が返っても中身が読めないことがある
    //    （`paths` が別の API を指している等）。成功として返すと、プラグインは
    //    「成功したが何も無い」を受け取り、**設定の誤りが成功として報告される**。
    if (!norm.image && !norm.text && !norm.blockReason) {
      console.error(`[ai] ${provider.id}: 応答から画像も文章も取れませんでした`);
      return { ok: false, error: "empty-response", status: 200, data: res.json };
    }
    return {
      ok: true,
      image: norm.image,
      text: norm.text,
      blockReason: norm.blockReason,
      provenance,
      // @deprecated 移行期間だけ残す。0.3.0 で配ったプラグインが自分で解釈するため。
      data: res.json,
    };
  } catch (e) {
    console.error("[ai] 送信に失敗:", mask(e && e.message, apiKey));
    return { ok: false, error: mask(e && e.message, apiKey) };
  } finally {
    inFlight = false;
  }
}

/**
 * 用途 → 提供元・アダプタ・モデル。
 *
 * <p>用途が来ていなければ**旧来の呼び出し**（プラグインがモデルを名指し）として扱い、
 * 既定の提供元へ送る——0.3.0 で配ったプラグインを動かし続けるため。
 */
function resolvePlan(req) {
  const capability = req.capability;
  if (capability) {
    const r = aiProviders.resolve(capability);
    // 🔴 扱えない用途は**送る前に**断る。送ってから「できません」と返るのでは課金が発生する。
    if (!r.ok) return { ok: false, error: r.error, kind: "capability" };
    const adapter = ADAPTERS[r.provider.kind];
    if (!adapter) return { ok: false, error: "unknown-provider-kind", kind: "capability" };
    if (!adapter.supports(capability, r.provider)) return { ok: false, error: "unsupported-capability", kind: "capability" };
    return { ok: true, provider: r.provider, adapter, model: r.model };
  }
  // 旧来の呼び出し（0.3.0 のプラグイン）。モデルは呼び出し側の指定を使うが、
  // **宛先は既定の提供元**。
  const fallback = aiProviders.resolve("image-to-image");
  if (!fallback.ok) return { ok: false, error: fallback.error, kind: "capability" };
  const adapter = ADAPTERS[fallback.provider.kind];
  if (!adapter) return { ok: false, error: "unknown-provider-kind", kind: "capability" };
  // 🔴 **用途が無い呼び出しを、Gemini 以外へ流さない。** あの形は
  //    `responseModalities` で「何を返してほしいか」を言う Gemini の語彙で、
  //    他社の電文には対応する概念が無い。**勝手に画像生成へ読み替えると、
  //    文章が欲しかった呼び出しで画像を作って課金する。**
  if (!adapter.acceptsLegacyRequest) {
    return { ok: false, error: "unsupported-capability", kind: "capability" };
  }
  return { ok: true, provider: fallback.provider, adapter, model: req.model };
}

/**
 * 使う API バージョンを決める。
 *
 * <p>🔴 **提供元の設定がいちばん強い。** これは宛先（URL）に入る値であり、
 * 「宛先は本体が決める」（§3.1）の一部だから——呼び出し側に決めさせない。
 * <p>🔴 **プラグインの指定は Gemini のときだけ見る。** `apiVersion` は Gemini の語彙で入った
 * 項目なので、そのまま Azure へ渡すと `?api-version=v1beta` で 404 になる。
 * 用途なし呼び出しを Gemini 以外へ流さないのと同じ理由（黙って無視し、エラーにはしない
 * ——0.3.0 のプラグインを止めないため）。
 */
function resolveApiVersion(provider, adapter, req) {
  if (provider.apiVersion != null) return provider.apiVersion;
  if (req.apiVersion != null && adapter.acceptsLegacyRequest) return req.apiVersion;
  return adapter.DEFAULT_API_VERSION;
}

/** その提供元の鍵。出荷時の Gemini は旧名も見る（版を上げて鍵が消えたように見えるのを防ぐ）。 */
function secretForProvider(providerId) {
  for (const key of aiProviders.secretKeyCandidates(providerId)) {
    const v = secretStore.getSecret(key);
    if (v) return v;
  }
  return null;
}

/**
 * 提供元の宛先。**ホスト名・ポート・平文かどうかを分けて持つ。**
 *
 * <p>🔑 `display` は画面（同意ダイアログ）とログに出す表記。**ポートを含める**——
 * 同じホストの別ポートに別のモデルが立っていることがあり、宛先が同じに見えてはいけない。
 */
function targetOf(provider) {
  const endpoint = provider.endpoint;
  try {
    const u = new URL(endpoint);
    const plaintext = u.protocol === "http:";
    return {
      hostname: u.hostname,
      port: u.port ? Number(u.port) : plaintext ? 80 : 443,
      plaintext,
      display: u.host,
    };
  } catch {
    const host = String(endpoint).replace(/^https?:\/\//, "");
    return { hostname: host, port: 443, plaintext: false, display: host };
  }
}

/**
 * レンダラが同意ダイアログを出す前に「どこへ何で送るか」を知るための問い合わせ。
 *
 * <p>🔑 **解決の権限は main に 1 つ。** レンダラ側で同じ計算を持つと、
 * 同意画面に出す宛先と実際の宛先がずれる余地ができる。
 *
 * @returns {{ok: true, providerId: string, kind: string, model: string, endpointHost: string,
 *            hasApiKey: boolean} | {ok: false, error: string}}
 */
function resolveCapability(capability) {
  const r = aiProviders.resolve(capability);
  if (!r.ok) return { ok: false, error: r.error };
  return {
    ok: true,
    providerId: r.provider.id,
    label: r.provider.label,
    kind: r.provider.kind,
    model: r.model,
    endpointHost: targetOf(r.provider).display,
    // 🔑 画面（同意ダイアログ）が「平文で出ます」と言えるようにする。
    ...(r.provider.plaintext ? { plaintext: true } : {}),
    // 鍵なし（ループバックのローカルモデル）は鍵が要らない＝送れる状態として扱う。
    hasApiKey: r.provider.auth === "none" || !!secretForProvider(r.provider.id),
    // 会話の呼び出し側が、ツールを送るか／テキスト中の JSON で代替するかを決めるのに要る。
    toolMode: r.provider.toolMode || "native",
    local: aiProviders.isLocalProvider(r.provider),
    // この PC（ループバック）宛て。**確認を省くのはこれだけ**（院内 LAN の宛先は確認する）。
    thisPc: aiProviders.isThisPcProvider(r.provider),
  };
}

// ── 接続テスト（疎通確認） ─────────────────────────────────────────────────
//
// 🔑 **なぜ要るのか。** 利用者が自分で提供元を足せる形にした以上、**私たちが全社を事前に
// 検証することはできない**（各社の API は版が変わる）。だから「登録したら押して確かめる」
// 手段を本体が持つ。これが無いと、最初の 1 回が必ず患者画像での試行になり、
// 失敗しても原因（鍵・パス・応答の形）が切り分けられない。
//
// 🔴 **呼び出し側は「どの提供元の・どの用途か」しか決められない。** 送る指示と画像は
//    ここにある定数。プラグインも同じレンダラに居るのでこの口を呼べてしまうが、
//    **内容を決められないので患者画像は絶対に出ない**——これが安全性の根拠。

/** 送る画像。**1×1 の白 1 枚**（69 バイト）。患者画像は使わない。 */
const TEST_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";
const TEST_IMAGE_MIME = "image/png";
/** 送る音声。**0.3 秒の無音**（16 kHz mono 16 bit の WAV、9644 バイト）。患者の音声は使わない。 */
const TEST_AUDIO_BASE64 = (() => {
  const n = 4800;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  return b.toString("base64");
})();
/** 送る指示。**短く・当たり障りがなく・返答の形が読みやすいもの。** */
const TEST_PROMPT = "Reply with OK.";
/** 連続で押されたときの最短間隔。課金と相手への負荷を抑える。 */
const TEST_MIN_INTERVAL_MS = 3000;
let lastTestAt = 0;

/** HTTP の結果を「何を直せばよいか」へ写す。 */
function verdictForStatus(status) {
  if (status === 401 || status === 403) return "auth-failed";
  if (status === 404) return "not-found";
  if (status === 400 || status === 422) return "bad-request";
  if (status === 429) return "rate-limited";
  if (status >= 500) return "server-error";
  return "http-error";
}

/** 例外を「何を直せばよいか」へ写す。 */
function verdictForError(message) {
  const m = String(message || "");
  if (/タイムアウト|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(m)) return "timeout";
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(m)) return "tls";
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/i.test(m)) return "network";
  return "network";
}

/**
 * 1 度だけ実物の API へ送って、電文が通るかを確かめる。
 *
 * <p>返すのは**診断に必要な最小限**。🔴 **ヘッダは名前だけ**（値は絶対に返さない——
 * 認証ヘッダ名を設定で選べる以上、どのヘッダに鍵が載るか固定できない）。
 *
 * @param {{providerId: string, capability: string}} args
 */
async function testConnection(args) {
  const providerId = args && args.providerId;
  const capability = args && args.capability;
  let provider = aiProviders.byId(providerId);
  if (!provider) return { ok: false, verdict: "config", error: "unknown-provider" };
  if (!aiProviders.CAPABILITIES.includes(capability)) {
    return { ok: false, verdict: "config", error: "unsupported-capability" };
  }
  if (prepareHook) {
    const prep = await prepareHook(provider);
    if (prep && prep.ok === false) return { ok: false, verdict: "network", error: prep.error || "local-unavailable" };
    provider = aiProviders.byId(providerId) || provider;
  }
  const model = provider.models[capability];
  if (!model) return { ok: false, verdict: "config", error: "no-provider-for-capability" };
  const adapter = ADAPTERS[provider.kind];
  if (!adapter || !adapter.supports(capability, provider)) {
    return { ok: false, verdict: "config", error: "unsupported-capability" };
  }
  const apiKey = secretForProvider(provider.id);
  if (!apiKey && provider.auth !== "none") return { ok: false, verdict: "no-api-key", error: "no-api-key" };
  if (keylessBlocked(provider)) return { ok: false, verdict: "config", error: "keyless-not-approved" };
  if (!validModel(model, adapter.modelInPath(provider))) {
    return { ok: false, verdict: "config", error: "invalid-model" };
  }
  // 🔴 本番の送信と同じ 1 本の錠を使う（試験連打で生成が止まる／その逆を防ぐ）。
  if (inFlight) return { ok: false, verdict: "busy", error: "busy" };
  const since = Date.now() - lastTestAt;
  if (since < TEST_MIN_INTERVAL_MS) {
    return { ok: false, verdict: "too-soon", error: "too-soon", retryAfterMs: TEST_MIN_INTERVAL_MS - since };
  }

  const apiVersion = resolveApiVersion(provider, adapter, {});
  const target = targetOf(provider);
  // 🔑 **`generate()` と同じ組み立てを通す。** 別経路で組むと、設定の効き方を確かめられない。
  //    音声は 0.3 秒の無音（患者の音声は使わない）を送る。
  const stt = capability === "speech-to-text";
  const built = stt ? adapter.buildTranscribeRequest({
    model, apiVersion, apiKey, provider, audio: { base64: TEST_AUDIO_BASE64, mimeType: "audio/wav" },
  }) : adapter.buildRequest({
    capability,
    model,
    apiVersion,
    apiKey,
    prompt: TEST_PROMPT,
    imageBase64: TEST_IMAGE_BASE64,
    mimeType: TEST_IMAGE_MIME,
    provider,
  });
  if (built.error) return { ok: false, verdict: "config", error: built.error };

  const requestLine = `POST ${target.plaintext ? "http" : "https"}://${target.display}${built.path}`;
  const headerNames = Object.keys(built.headers).map((k) => k.toLowerCase()).sort();
  console.log(`[ai] connection-test provider=${provider.id} host=${target.display} capability=${capability}`);

  inFlight = true;
  lastTestAt = Date.now();
  const startedAt = Date.now();
  try {
    const res = await aiHttp.post(target, built.path, built.headers, built.body);
    const elapsedMs = Date.now() - startedAt;
    const bodyPreview = mask(res.text, apiKey).replace(/[\u0000-\u001f]+/g, " ").slice(0, 1000);
    if (res.statusCode !== 200) {
      const msg = (res.json && res.json.error && res.json.error.message) || res.text || `HTTP ${res.statusCode}`;
      return {
        ok: false, verdict: verdictForStatus(res.statusCode), status: res.statusCode, elapsedMs,
        requestLine, headerNames, bodyPreview, plaintext: target.plaintext || undefined,
        error: mask(msg, apiKey),
      };
    }
    // 無音の文字起こしは空になりうる。「読めた（形が合っている）」を見るので、空でも到達したことにする。
    if (stt && res.json) {
      const tr = adapter.parseTranscript(res.json);
      return { ok: true, verdict: "reachable", text: mask(tr.text || "", apiKey).slice(0, 200), status: 200, elapsedMs, requestLine, headerNames, bodyPreview, plaintext: target.plaintext || undefined };
    }
    const norm = res.json ? adapter.normalize(res.json) : {};
    const base = {
      status: 200, elapsedMs, requestLine, headerNames, bodyPreview,
      plaintext: target.plaintext || undefined,
    };
    if (norm.image) return { ok: true, verdict: "reachable", imageBytes: norm.image.base64.length, ...base };
    if (norm.text) return { ok: true, verdict: "reachable", text: mask(norm.text, apiKey).slice(0, 200), ...base };
    if (norm.blockReason) return { ok: true, verdict: "blocked", blockReason: norm.blockReason, ...base };
    // 200 なのに読めない＝**別の API を指している**ことが多い（`paths` の設定間違い）。
    return { ok: false, verdict: "unreadable-response", error: "empty-response", ...base };
  } catch (e) {
    const message = mask(e && e.message, apiKey);
    return {
      ok: false, verdict: verdictForError(message), error: message,
      elapsedMs: Date.now() - startedAt, requestLine, headerNames,
      plaintext: target.plaintext || undefined,
    };
  } finally {
    inFlight = false;
  }
}


// ── 会話（text-to-text・ツール・ストリーミング） ───────────────────────────
//
// 🔑 **1 呼び出し＝1 ターン。** ツール結果を受けて次を呼ぶループは呼び出し側（アシスタント）が持つ。
//    gateway にループを置くと、課金の上限と中断の責任が見えなくなる。
// 🔴 **錠は `sessionId` ごとで、画像生成・接続テストの `inFlight` とは別。** 会話が長く走っても
//    画像生成を止めず、その逆も同じ（1 つの提供元で全機能を止めない）。
// 🔴 **gateway はツールを実行しない。** 引数を JSON として読むだけ（壊れていれば `argsError`）。

/** セッションごとの実行中の会話。値は中断用。 */
const chatSessions = new Map();

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CHAT_ROLES = new Set(["system", "user", "assistant", "tool"]);
/**
 * 1 要求の本文の上限。**調整値ではなく暴走防止の上限**——応答側の上限（`aiHttp.MAX_RESPONSE_BYTES`）に
 * 揃えた。画像 1 枚の上限（`MAX_IMAGE_BYTES`）は別に効く。実測で見直す（S1 以降）。
 */
const MAX_CHAT_BODY_BYTES = 20 * 1024 * 1024;

/** 会話の要求を検査する。通れば null、落ちればエラーコード。 */
function validateChatRequest(req) {
  if (typeof req.sessionId !== "string" || !SESSION_ID_RE.test(req.sessionId)) return "invalid-session";
  if (!Array.isArray(req.messages) || req.messages.length === 0) return "empty-messages";
  for (const m of req.messages) {
    if (!m || typeof m !== "object" || !CHAT_ROLES.has(m.role)) return "invalid-message";
    if (m.text != null && typeof m.text !== "string") return "invalid-message";
    if (m.images != null) {
      if (!Array.isArray(m.images) || m.role !== "user") return "invalid-message";
      for (const im of m.images) {
        if (!im || typeof im.base64 !== "string" || im.base64.length === 0) return "empty-image";
        if (im.base64.length > MAX_IMAGE_BYTES) return "image-too-large";
      }
    }
    if (m.toolCalls != null && (!Array.isArray(m.toolCalls) || m.role !== "assistant")) return "invalid-message";
  }
  if (req.tools != null) {
    if (!Array.isArray(req.tools)) return "invalid-tools";
    const seen = new Set();
    for (const t of req.tools) {
      if (!t || typeof t.name !== "string" || !TOOL_NAME_RE.test(t.name) || seen.has(t.name)) return "invalid-tools";
      seen.add(t.name);
    }
  }
  return null;
}

/** 別の宛先を試してよい失敗か。ネットワーク断・タイムアウト・5xx だけ。認証・要求の誤り・429 では切り替えない。 */
function isRetriable(outcome) {
  if (outcome.status) return outcome.status >= 500;
  return outcome.verdict === "network" || outcome.verdict === "timeout";
}

/**
 * 会話 1 ターンを送る。
 *
 * @param {object} req {sessionId, messages, tools?, temperature?, stream?}
 * @param {{onEvent?: (e: {type: "delta", text: string}) => void}} [opts] ストリーミングの差分の受け口
 * @returns {Promise<object>} **例外を投げず結果で返す**（鍵入りのスタックトレースを境界の外へ出さない）。
 */
async function chat(req, opts) {
  if (!req) return { ok: false, error: "empty-request" };
  const invalid = validateChatRequest(req);
  if (invalid) return { ok: false, error: invalid };
  const resolved = aiProviders.resolveChain("text-to-text");
  if (!resolved.ok) return { ok: false, error: resolved.error, kind: "capability" };
  if (chatSessions.has(req.sessionId)) return { ok: false, error: "busy" };
  const controller = new AbortController();
  chatSessions.set(req.sessionId, controller);

  const onEvent = (opts && opts.onEvent) || (() => {});
  const primary = resolved.chain[0].provider;
  let lastFailure = null;
  const startedAt = Date.now();
  let usedProvider = primary;
  let finalAttempt = null;
  try {
    for (let i = 0; i < resolved.chain.length; i++) {
      let { provider } = resolved.chain[i];
      usedProvider = provider;
      let attempt;
      const prep = prepareHook ? await prepareHook(provider, controller.signal) : { ok: true };
      if (prep && prep.ok === false) {
        attempt = { ok: false, error: prep.error || "local-unavailable", verdict: "network", streamed: false };
      } else {
        // 起動のたびにポートが変わるので、準備のあとで保存済みの宛先を引き直す
        provider = aiProviders.byId(provider.id) || provider;
        usedProvider = provider;
        attempt = await chatOnce(req, provider, controller.signal, onEvent);
      }
      if (attempt.ok) {
        if (i > 0) {
          attempt.degraded = true;
          attempt.provenance.fallbackFrom = primary.id;
        }
        finalAttempt = attempt;
        return attempt;
      }
      lastFailure = attempt;
      // 差分を既に画面へ流したあとの切り替えは、同じ文が二重に出るので行わない。
      if (attempt.streamed || controller.signal.aborted || !isRetriable(attempt)) break;
    }
    finalAttempt = lastFailure;
    const { streamed, verdict, ...failure } = lastFailure;
    return failure;
  } finally {
    chatSessions.delete(req.sessionId);
    recordChat(req, usedProvider, finalAttempt, Date.now() - startedAt);
  }
}

/**
 * 会話 1 ターンの記録を渡す。🔴 本文・ツール引数・画像・エラーの自由文は渡さない（件数・名前・コードだけ）。
 * 宛先の種別は main の判定（`isLocalProvider`）で、レンダラの申告ではない。
 */
function recordChat(req, provider, attempt, latencyMs) {
  if (!requestLogHook || !attempt) return;
  try {
    const images = req.messages.flatMap((m) => (Array.isArray(m.images) ? m.images : []));
    const prov = attempt.provenance;
    requestLogHook({
      sessionId: req.sessionId,
      provider: prov ? prov.providerId : provider.id,
      kind: prov ? prov.kind : provider.kind,
      modelId: prov ? prov.model : provider.models && provider.models["text-to-text"],
      modelVersion: attempt.modelVersion,
      destination: aiProviders.isLocalProvider(provider) ? "local" : "external",
      fallbackFrom: prov ? prov.fallbackFrom : undefined,
      temperature: req.temperature,
      usage: attempt.usage,
      latencyMs,
      outcome: attempt.ok ? "ok" : /^[a-z0-9-]{1,40}$/.test(String(attempt.error)) ? attempt.error : attempt.verdict,
      toolsOffered: Array.isArray(req.tools) ? req.tools.length : 0,
      toolCalls: Array.isArray(attempt.toolCalls) ? attempt.toolCalls.map((t) => t && t.name) : [],
      attachments: { images: { count: images.length, bytes: images.reduce((n, im) => n + Math.floor((im.base64.length * 3) / 4), 0) } },
    });
  } catch {
    /* 記録できなくても会話は止めない */
  }
}

/** 1 つの宛先へ送る。失敗は `{ok:false, …, verdict, status?, streamed}`（呼び出し元が切り替えを判断する）。 */
async function chatOnce(req, provider, signal, onEvent) {
  const adapter = ADAPTERS[provider.kind];
  if (!adapter || !adapter.supports("text-to-text") || !adapter.buildChatRequest) {
    return { ok: false, error: "unsupported-capability", kind: "capability", verdict: "config" };
  }
  const apiKey = secretForProvider(provider.id);
  if (!apiKey && provider.auth !== "none") return { ok: false, error: "no-api-key", verdict: "no-api-key" };
  if (keylessBlocked(provider)) return { ok: false, error: "keyless-not-approved", verdict: "config" };

  // 画像は、同じ提供元の image-to-text のモデル（画像を扱えると宣言済み）で送る。無ければ落として数える。
  const wantsImages = req.messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
  const useImageModel = wantsImages && !!provider.models["image-to-text"];
  const model = useImageModel ? provider.models["image-to-text"] : provider.models["text-to-text"];
  let droppedImages = 0;
  let messages = useImageModel
    ? req.messages
    : req.messages.map((m) => {
        if (!Array.isArray(m.images) || m.images.length === 0) return m;
        droppedImages += m.images.length;
        const { images, ...rest } = m;
        return rest;
      });

  if (!validModel(model, adapter.modelInPath(provider))) return { ok: false, error: "invalid-model", verdict: "config" };
  const apiVersion = resolveApiVersion(provider, adapter, {});
  if (!validApiVersion(apiVersion)) return { ok: false, error: "invalid-api-version", verdict: "config" };

  const target = targetOf(provider);
  if (useImageModel) {
    const gated = await gateChatImages(req.sessionId, messages, provider, model);
    if (!gated.ok) return { ok: false, error: gated.error, verdict: "canceled" };
    if (signal.aborted) return { ok: false, error: "canceled", verdict: "canceled" };
    messages = gated.messages;
  }
  const built = adapter.buildChatRequest({
    model, apiVersion, apiKey, provider, messages, tools: req.tools,
    stream: !!req.stream, temperature: req.temperature, providerOptions: req.providerOptions,
  });
  if (built.error) return { ok: false, error: built.error, kind: "capability", verdict: "config" };
  if (built.body.length > MAX_CHAT_BODY_BYTES) return { ok: false, error: "request-too-large", verdict: "config" };

  const provenance = {
    providerId: provider.id, kind: provider.kind, model, endpointHost: target.display,
    ...(target.plaintext ? { plaintext: true } : {}),
  };
  const extra = droppedImages > 0 ? { droppedImages } : {};
  let streamed = false;
  try {
    let norm;
    if (built.streaming) {
      const parser = adapter.createStreamParser();
      const res = await aiHttp.postStream(target, built.path, built.headers, built.body, {
        signal,
        onData: (data) => {
          for (const ev of parser.push(data)) {
            streamed = true;
            onEvent(ev);
          }
        },
      });
      if (res.statusCode !== 200) return httpFailure(res, apiKey, streamed);
      norm = parser.result();
    } else {
      const res = await aiHttp.post(target, built.path, built.headers, built.body);
      if (res.statusCode !== 200) return httpFailure(res, apiKey, streamed);
      if (!res.json) return { ok: false, error: "invalid-json", status: 200, verdict: "unreadable-response" };
      norm = adapter.normalizeChat(res.json);
    }
    // 🔴 何も取れていないのに成功を返さない（設定の誤りが成功として報告される）。
    if (!norm.text && !norm.toolCalls && !norm.blockReason) {
      console.error(`[ai] ${provider.id}: 会話の応答から文章もツール呼び出しも取れませんでした`);
      return { ok: false, error: "empty-response", status: 200, verdict: "unreadable-response", streamed };
    }
    return { ok: true, ...norm, ...extra, provenance };
  } catch (e) {
    if (signal.aborted) return { ok: false, error: "canceled", verdict: "canceled", streamed };
    const message = mask(e && e.message, apiKey);
    console.error(`[ai] ${provider.id} 会話の送信に失敗:`, message);
    return { ok: false, error: message, verdict: verdictForError(message), streamed };
  }
}

/**
 * 会話の画像を関門へ通し、付帯情報を落とした画像に差し替える。
 * 今回の利用者の発言（最後が user の 1 件）に付いた画像は必ず確認する。往復で送り直す分は、同じ宛先へ承認済みなら聞かない。
 */
async function gateChatImages(sessionId, messages, provider, model) {
  if (!imageGate) return { ok: false, error: "egress-gate-missing" };
  const images = [];
  const fresh = new Set();
  messages.forEach((m, i) => {
    for (const im of Array.isArray(m.images) ? m.images : []) {
      if (i === messages.length - 1 && m.role === "user") fresh.add(images.length);
      images.push(im);
    }
  });
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  let gated;
  try {
    gated = await imageGate.check({
      sender: "assistant",
      sessionId,
      destination: destinationFor(provider),
      model,
      instruction: String((lastUser && lastUser.text) || "").slice(0, 500),
      images,
      fresh,
    });
  } catch (e) {
    console.error("[ai] 送信の関門で失敗:", e && e.message);
    return { ok: false, error: "egress-gate-failed" };
  }
  if (!gated.ok) return gated;
  let at = 0;
  return {
    ok: true,
    messages: messages.map((m) => (Array.isArray(m.images) && m.images.length > 0 ? { ...m, images: m.images.map(() => gated.images[at++]) } : m)),
  };
}

function httpFailure(res, apiKey, streamed) {
  const msg = (res.json && res.json.error && res.json.error.message) || res.text || `HTTP ${res.statusCode}`;
  console.error(`[ai] 会話のエラー ${res.statusCode}:`, mask(msg, apiKey));
  return { ok: false, error: mask(msg, apiKey), status: res.statusCode, verdict: verdictForStatus(res.statusCode), streamed };
}

// ── 音声の文字起こし（speech-to-text） ─────────────────────────────────────
//
// 🔴 **録音は保存しない・ログに出さない。** 受けた base64 はこの関数の中で電文に組み込み、
//    送って終わり（失敗時のメッセージにも本文は入れない）。音声には患者の氏名や ID が話されうる。
// 🔑 宛先の決め方は会話と同じ（本体が `resolveChain` で決め、フォールバックはローカル判定の宛先だけ）。
//    画面は送る前に `aiResolve("speech-to-text")` で宛先を表示している。

/** 音声 1 本の上限（base64 の文字数）。16 kHz mono 16 bit の WAV で約 5 分。暴走防止の値で、調整値ではない。 */
const MAX_AUDIO_BYTES = 14 * 1024 * 1024;
const AUDIO_MIME_RE = /^audio\/(wav|x-wav|wave|mpeg|mp3|webm|ogg|mp4|flac|x-flac)$/;
const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
let transcribing = false;

function validateTranscribeRequest(req) {
  const a = req && req.audio;
  if (!a || typeof a.base64 !== "string" || a.base64.length === 0) return "empty-audio";
  if (a.base64.length > MAX_AUDIO_BYTES) return "audio-too-large";
  const mime = typeof a.mimeType === "string" ? a.mimeType.split(";")[0].trim().toLowerCase() : "";
  if (!AUDIO_MIME_RE.test(mime)) return "unsupported-audio-type";
  if (req.language != null && (typeof req.language !== "string" || !LANGUAGE_RE.test(req.language))) return "invalid-language";
  return null;
}

/** @param {{audio: {base64: string, mimeType: string}, language?: string}} req */
async function transcribe(req) {
  const invalid = validateTranscribeRequest(req);
  if (invalid) return { ok: false, error: invalid };
  const resolved = aiProviders.resolveChain("speech-to-text");
  if (!resolved.ok) return { ok: false, error: resolved.error, kind: "capability" };
  if (transcribing) return { ok: false, error: "busy" };
  transcribing = true;
  const audio = { base64: req.audio.base64, mimeType: req.audio.mimeType.split(";")[0].trim().toLowerCase() };
  const primary = resolved.chain[0].provider;
  let lastFailure = null;
  try {
    for (let i = 0; i < resolved.chain.length; i++) {
      let { provider } = resolved.chain[i];
      const prep = prepareHook ? await prepareHook(provider) : { ok: true };
      let attempt;
      if (prep && prep.ok === false) {
        attempt = { ok: false, error: prep.error || "local-unavailable", verdict: "network" };
      } else {
        provider = aiProviders.byId(provider.id) || provider;
        attempt = await transcribeOnce(provider, audio, req.language);
      }
      if (attempt.ok) {
        if (i > 0) { attempt.degraded = true; attempt.provenance.fallbackFrom = primary.id; }
        return attempt;
      }
      lastFailure = attempt;
      if (!isRetriable(attempt)) break;
    }
    const { verdict, ...failure } = lastFailure;
    return failure;
  } finally {
    transcribing = false;
  }
}

async function transcribeOnce(provider, audio, language) {
  const adapter = ADAPTERS[provider.kind];
  const model = provider.models["speech-to-text"];
  if (!adapter || !model || !adapter.supports("speech-to-text", provider) || !adapter.buildTranscribeRequest) {
    return { ok: false, error: "unsupported-capability", kind: "capability", verdict: "config" };
  }
  const apiKey = secretForProvider(provider.id);
  if (!apiKey && provider.auth !== "none") return { ok: false, error: "no-api-key", verdict: "no-api-key" };
  if (keylessBlocked(provider)) return { ok: false, error: "keyless-not-approved", verdict: "config" };
  if (!validModel(model, adapter.modelInPath(provider))) return { ok: false, error: "invalid-model", verdict: "config" };
  const apiVersion = resolveApiVersion(provider, adapter, {});
  if (!validApiVersion(apiVersion)) return { ok: false, error: "invalid-api-version", verdict: "config" };
  const target = targetOf(provider);
  const built = adapter.buildTranscribeRequest({ model, apiVersion, apiKey, provider, audio, language });
  if (built.body.length > MAX_CHAT_BODY_BYTES) return { ok: false, error: "request-too-large", verdict: "config" };
  const provenance = {
    providerId: provider.id, kind: provider.kind, model, endpointHost: target.display,
    local: aiProviders.isLocalProvider(provider),
    ...(target.plaintext ? { plaintext: true } : {}),
  };
  try {
    if (imageGate) imageGate.noteAudio(destinationFor(provider), Buffer.byteLength(audio.base64, "base64"));
    const res = await aiHttp.post(target, built.path, built.headers, built.body);
    if (res.statusCode !== 200) {
      const msg = (res.json && res.json.error && res.json.error.message) || res.text || `HTTP ${res.statusCode}`;
      console.error(`[ai] ${provider.id} 文字起こしのエラー ${res.statusCode}:`, mask(msg, apiKey));
      return { ok: false, error: mask(msg, apiKey), status: res.statusCode, verdict: verdictForStatus(res.statusCode) };
    }
    if (!res.json) return { ok: false, error: "invalid-json", status: 200, verdict: "unreadable-response" };
    const norm = adapter.parseTranscript(res.json);
    if (norm.blockReason) return { ok: false, error: `blocked:${norm.blockReason}`, status: 200, verdict: "blocked" };
    // 🔴 空の結果を成功にしない（無音・設定誤り・別の API を指している、のどれかが利用者に見えなくなる）。
    if (!norm.text) return { ok: false, error: "empty-transcript", status: 200, verdict: "unreadable-response" };
    return { ok: true, text: norm.text, provenance };
  } catch (e) {
    const message = mask(e && e.message, apiKey);
    console.error(`[ai] ${provider.id} 文字起こしの送信に失敗:`, message);
    return { ok: false, error: message, verdict: verdictForError(message) };
  }
}

/** 実行中の会話を中断する。無ければ何もしない。 */
function cancelChat(sessionId) {
  const c = chatSessions.get(String(sessionId || ""));
  if (!c) return { ok: false, error: "not-running" };
  c.abort();
  return { ok: true };
}

/** 一覧を取得してよい「組み込みの」宛先。未保存の候補（追加フォーム）はここにだけ送れる。 */
const LIST_PRESET_HOSTS = {
  [openai.KIND]: "api.openai.com",
  [gemini.KIND]: "generativelanguage.googleapis.com",
  [anthropic.KIND]: "api.anthropic.com",
};
const LIST_MIN_INTERVAL_MS = 1000;
const LIST_MAX_PAGES = 10;
const LIST_MAX_MODELS = 500;
let lastListAt = 0;
let listInFlight = false;

/**
 * 提供元のモデル名の一覧を取る（`GET`。課金も患者データの送信も無い）。
 *
 * <p>🔴 **鍵を送る宛先を絞る。** 保存済みの提供元は**保存済みの接続先と鍵**だけを使う（呼び出し側は
 * 接続先を指せない）。未保存の候補（追加フォームで鍵を入れた直後）は、**組み込みの公式ホストだけ**に限る
 * ——任意の宛先へ入力中の鍵を送れる口を作らない。それ以外は手入力に落とす。
 *
 * @param {{providerId?: string, kind?: string, endpoint?: string, apiKey?: string}} args
 * @returns {Promise<{ok: true, models: string[], truncated?: boolean} | {ok: false, verdict: string, error: string}>}
 */
async function listModels(args) {
  const a = args || {};
  let provider;
  let apiKey;
  if (typeof a.providerId === "string" && a.providerId) {
    provider = aiProviders.byId(a.providerId);
    if (!provider) return { ok: false, verdict: "config", error: "unknown-provider" };
    apiKey = secretForProvider(provider.id);
  } else {
    const host = LIST_PRESET_HOSTS[a.kind];
    const ep = aiProviders.parseEndpoint(a.endpoint);
    if (!host || !ep.ok || ep.plaintext || ep.hostname !== host || ep.port !== 443) {
      return { ok: false, verdict: "manual", error: "unsupported-endpoint" };
    }
    provider = { id: "", kind: a.kind, endpoint: ep.endpoint, models: {} };
    apiKey = typeof a.apiKey === "string" ? a.apiKey.trim() : "";
    if (apiKey.length > 512) return { ok: false, verdict: "config", error: "invalid-key" };
  }
  const adapter = ADAPTERS[provider.kind];
  if (!adapter || !adapter.buildListRequest) return { ok: false, verdict: "manual", error: "list-unsupported" };
  if (!apiKey && provider.auth !== "none") return { ok: false, verdict: "no-api-key", error: "no-api-key" };
  if (keylessBlocked(provider)) return { ok: false, verdict: "config", error: "keyless-not-approved" };
  const first = adapter.buildListRequest({ provider, apiKey, apiVersion: resolveApiVersion(provider, adapter, {}) });
  if (first.error) return { ok: false, verdict: "manual", error: first.error };
  if (listInFlight) return { ok: false, verdict: "busy", error: "busy" };
  if (Date.now() - lastListAt < LIST_MIN_INTERVAL_MS) return { ok: false, verdict: "too-soon", error: "too-soon" };

  const target = targetOf(provider);
  console.log(`[ai] list-models provider=${provider.id || "(unsaved)"} host=${target.display}`);
  listInFlight = true;
  lastListAt = Date.now();
  try {
    const ids = [];
    let req = first;
    for (let page = 0; page < LIST_MAX_PAGES; page++) {
      const res = await aiHttp.get(target, req.path, req.headers);
      if (res.statusCode !== 200) {
        const msg = (res.json && res.json.error && res.json.error.message) || res.text || `HTTP ${res.statusCode}`;
        return { ok: false, verdict: verdictForStatus(res.statusCode), status: res.statusCode, error: mask(msg, apiKey) };
      }
      const parsed = res.json ? adapter.parseModelList(res.json) : null;
      // 200 なのに読めない＝別の API を指している（自前サーバーで起きやすい）。手入力に落とす。
      if (!parsed) return { ok: false, verdict: "unreadable-response", error: "unreadable-response" };
      ids.push(...parsed.ids);
      if (!parsed.next) break;
      req = adapter.buildListRequest({
        provider, apiKey, pageToken: parsed.next, apiVersion: resolveApiVersion(provider, adapter, {}),
      });
    }
    const inPath = adapter.modelInPath(provider);
    // 🔴 保存後に invalid-model で弾かれる名前は候補に出さない（選べるのに使えない、を作らない）。
    const unique = [...new Set(ids)].filter((m) => validModel(m, inPath)).sort();
    return { ok: true, models: unique.slice(0, LIST_MAX_MODELS), truncated: unique.length > LIST_MAX_MODELS || undefined };
  } catch (e) {
    const message = mask(e && e.message, apiKey);
    return { ok: false, verdict: verdictForError(message), error: message };
  } finally {
    listInFlight = false;
  }
}

module.exports = {
  setPrepareHook,
  setRequestLogHook,
  setImageGate,
  setKeylessCheck,
  generate,
  chat,
  transcribe,
  cancelChat,
  MAX_CHAT_BODY_BYTES,
  MAX_AUDIO_BYTES,
  resolveCapability,
  testConnection,
  listModels,
  LIST_MIN_INTERVAL_MS,
  SECRET_KEY,
  MAX_IMAGE_BYTES,
  TEST_PROMPT,
  TEST_IMAGE_BASE64,
  TEST_MIN_INTERVAL_MS,
};
