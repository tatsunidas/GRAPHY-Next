// 外部 AI クライアント（MCP）からの、利用者が画面で作ったレシピ（PACS から自局へ取り寄せ → 登録済みの宛先へ送信）の起動。
//
// 🔴 画像が PC の外へ出る経路。AI ができるのは「レシピの一覧」「起動」「状況の確認」「中止」だけ。レシピの作成・変更・条件や宛先の上書きはできない。
//    レシピは一覧の札（`rc_…`。レシピ id から起動ごとの鍵の HMAC で導く不透明な札）で指す。接続先（host・port・TLS）は利用者にだけ見せ、AI には返さない。
// 🔴 起動のたびに、取り寄せる検査の一覧（照会だけ。データは動かない）を main のダイアログで見せて確認する（既定は［取り消す］・120 秒で取り消し）。
//    レシピが「確認を省く」と利用者が設定していれば、ダイアログは出さない。そのときは監査に confirmed:"skipped" を残す。
//    「省く」の値は、起動のたびに backend から読み直す（AI の引数では変えられない）。
// 🔴 結果は固定の符号と整数だけ（total・retrieved・sent・failed）。患者の値・UID・接続先・検査の札・backend のエラー文は持ち出さない。
//    「送れた」は相手が受け付けたという意味で、保存の確認ではない。
// ジョブは同時に 1 件（ほかの転送・書き出し・取り込み・取り寄せ・送信とも重ねない）。electron に依存しない。
const crypto = require("node:crypto");
const { oneLine } = require("./mcpAudit");
const { CONFIRM_TIMEOUT_MS } = require("./mcpConfirm");

const RECIPE_RE = /^rc_[0-9a-f]{16}$/;
const RUN_ID_RE = /^rr_[0-9a-f]{32}$/;
/** backend の runId の形（パスに載せるので、字種を絞る）。 */
const BACKEND_RUN_RE = /^[A-Za-z0-9_-]{1,64}$/;
const LISTED_STUDIES = 12;
const POLL_MS = 1000;
const POLL_FAILURES = 5;
/** 照会（preview）の待ち時間。相手の PACS の応答を待つ。 */
const PREVIEW_TIMEOUT_MS = 60_000;

const ACTIVE = new Set(["awaiting-user", "running"]);
const TERMINAL = new Set(["DONE", "INCOMPLETE", "FAILED", "CANCELLED"]);
/** backend が返す失敗の符号。これ以外の文字列は持ち出さない。 */
const BACKEND_ERRORS = new Set(["query-failed", "retrieve-failed", "connect-failed", "send-failed", "destination-missing", "too-many", "no-studies", "internal"]);
const PREVIEW_ERRORS = new Set(["destination-missing", "too-many", "no-studies"]);

const natural = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const ok2xx = (r) => !!r && r.status >= 200 && r.status < 300 && !!r.json;

/** 一覧に出す条件の要約（固定の語だけ）。 */
function conditionText(r) {
  const k = r?.dateRange?.kind;
  const days = Number.isInteger(r?.dateRange?.days) ? r.dateRange.days : null;
  const period = k === "today" ? "今日" : k === "yesterday" ? "昨日" : k === "pastDays" && days ? `過去 ${days} 日` : "検査日の指定なし";
  const mod = typeof r?.modality === "string" && /^[A-Z]{1,16}$/.test(r.modality) ? r.modality : "全モダリティ";
  return `${mod}・${period}`;
}

function studyLine(s) {
  const f = (v, n) => oneLine(v, n) || "—";
  const mods = Array.isArray(s.modalities) ? s.modalities.filter((m) => typeof m === "string").slice(0, 8).join("/") : "";
  const n = Number.isInteger(s.instances) && s.instances >= 0 ? `${s.instances} 枚` : "枚数不明";
  return `・${f(s.patientId, 40)} ${f(s.patientName, 40)} ／ ${f(s.studyDate, 10)} ${f(mods, 24)}（${n}）`;
}

/**
 * 確認の文面。患者の情報・接続先を出すのは、利用者が読むこのダイアログだけ。
 * @param ends { source: {aeTitle, host, port, tls}|null, dest: {aeTitle, host, port, tls}|null }
 */
function recipeConfirmText(client, recipeName, sourceAet, destAet, ends, studies) {
  const patients = new Set(studies.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`)).size;
  const images = studies.reduce((n, s) => n + (Number.isInteger(s.instances) ? s.instances : 0), 0);
  const unknown = studies.some((s) => !Number.isInteger(s.instances));
  const lines = studies.slice(0, LISTED_STUDIES).map(studyLine);
  if (studies.length > LISTED_STUDIES) lines.push(`ほか ${studies.length - LISTED_STUDIES} 件`);
  const where = (e) => (e ? `${oneLine(e.host, 64)}:${e.port}（TLS ${e.tls ? "あり" : "なし"}）` : "不明");
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、レシピ「${oneLine(recipeName, 60)}」を実行するよう求めています。検査 ${studies.length} 件（患者 ${patients} 人・${images === 0 && unknown ? "枚数不明" : images + " 枚" + (unknown ? "以上" : "")}）を、「${oneLine(sourceAet, 16)}」から取り寄せ、「${oneLine(destAet, 16)}」へ送信します。`,
    detail:
      `取り寄せ元: ${oneLine(sourceAet, 16)}　接続先: ${where(ends.source)}\n送り先: ${oneLine(destAet, 16)}　接続先: ${where(ends.dest)}\n\n${lines.join("\n")}\n\n` +
      "元のまま送ります（匿名化しません）。患者情報が含まれます。\n" +
      "送った画像は取り戻せません。宛先が保存する・ほかへ転送するかは、このアプリでは分かりません。\n" +
      "取り寄せた画像は、この PC に残ります（手元の同じ画像は上書きされます）。\n" +
      "心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\nクライアント名は相手の自己申告で、確認できません。",
  };
}

/**
 * @param deps {
 *   backend(method, path, {body, timeoutMs}?): Promise<{status:number, json:any}>,
 *   ask(options, {timeoutMs}): Promise<{response:number}>,    // 確認ダイアログ（mcpConfirm の待ち行列）
 *   otherBusy?(): boolean,
 *   audit(record): void,
 *   sleep?(ms), newId?(), key?
 * }
 */
function createMcpRecipe(deps) {
  const jobs = new Map();
  const key = deps.key || crypto.randomBytes(32);
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const newId = deps.newId || (() => `rr_${crypto.randomBytes(16).toString("hex")}`);

  const handle = (id) => `rc_${crypto.createHmac("sha256", key).update(`rc\u0000${id}`).digest("hex").slice(0, 16)}`;
  const busy = () => [...jobs.values()].some((j) => ACTIVE.has(j.state));

  function finish(job, state, error) {
    job.state = state;
    if (error) job.error = error;
  }

  /** AI に返す形（backend の場所・レシピ・AE 名・検査は出さない）。 */
  function view(job) {
    return {
      runId: job.runId,
      state: job.state,
      ...(job.error ? { error: job.error } : {}),
      ...(job.total !== undefined ? { total: job.total } : {}),
      ...(job.retrieved !== undefined ? { retrieved: job.retrieved } : {}),
      ...(job.sent !== undefined ? { sent: job.sent } : {}),
      ...(job.failed !== undefined ? { failed: job.failed } : {}),
    };
  }

  function take(job, s) {
    job.total = natural(s.total) ?? job.total;
    job.retrieved = natural(s.retrieved) ?? job.retrieved;
    job.sent = natural(s.sent) ?? job.sent;
    job.failed = natural(s.failed) ?? job.failed;
    job.backendError = typeof s.error === "string" && BACKEND_ERRORS.has(s.error) ? s.error : s.error ? "internal" : undefined;
  }

  async function sendCancel(job) {
    try {
      return ok2xx(await deps.backend("POST", `${job.backend}/cancel`));
    } catch {
      return false;
    }
  }

  function conclude(job, backendState) {
    if (backendState === "CANCELLED") return finish(job, "cancelled");
    if (backendState === "DONE") {
      const all = job.total !== undefined && job.total > 0 && job.sent === job.total && (job.failed ?? 0) === 0;
      return all ? finish(job, "done") : finish(job, "incomplete");
    }
    if (backendState === "INCOMPLETE") return finish(job, "incomplete", job.backendError);
    return (job.sent ?? 0) > 0 ? finish(job, "incomplete", job.backendError) : finish(job, "failed", job.backendError ?? "internal");
  }

  async function follow(job, recipeId, studyUids) {
    job.state = "running";
    let r;
    try {
      r = await deps.backend("POST", `/api/recipes/${recipeId}/runs`, { body: { studyUids }, timeoutMs: CONFIRM_TIMEOUT_MS });
    } catch {
      return finish(job, "failed", "backend-unreachable");
    }
    if (r?.status === 409 && r.json?.error === "busy") return finish(job, "failed", "busy");
    if (!ok2xx(r) || typeof r.json.runId !== "string" || !BACKEND_RUN_RE.test(r.json.runId)) return finish(job, "failed", "backend-rejected");
    job.backend = `/api/recipes/runs/${r.json.runId}`;
    if (job.cancelRequested) await sendCancel(job);
    let status = r.json;
    let failures = 0;
    for (;;) {
      take(job, status);
      if (TERMINAL.has(status.state)) break;
      await sleep(POLL_MS);
      let next = null;
      try {
        next = await deps.backend("GET", job.backend);
      } catch {
        /* 下で数える */
      }
      if (next?.status === 404) return finish(job, "failed", "job-lost");
      if (ok2xx(next)) {
        status = next.json;
        failures = 0;
      } else if (++failures >= POLL_FAILURES) {
        return finish(job, "failed", "backend-unreachable");
      }
    }
    return conclude(job, status.state);
  }

  async function runJob(job, client, recipe, ends, studies) {
    if (recipe.skipMcpConfirm === true) {
      job.confirmed = "skipped";
    } else {
      const text = recipeConfirmText(client, recipe.name, recipe.sourceAet, recipe.destAet, ends, studies);
      const answer = await deps.ask(
        { type: "warning", buttons: ["実行する", "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの操作の確認", message: text.message, detail: text.detail },
        { timeoutMs: CONFIRM_TIMEOUT_MS },
      );
      if (job.cancelRequested) return finish(job, "cancelled");
      if (answer.response !== 0) return finish(job, "declined");
      job.confirmed = "yes";
    }
    if (job.cancelRequested) return finish(job, "cancelled");
    return follow(job, recipe.id, studies.map((s) => s.studyUid));
  }

  /** 一覧（札・名前・AE 名・条件・確認を省くか）。接続先は返さない。 */
  async function list() {
    const r = await deps.backend("GET", "/api/recipes");
    if (!ok2xx(r) || !Array.isArray(r.json)) return { ok: false, error: "backend-unreachable" };
    const recipes = r.json
      .filter((x) => x && typeof x.id === "string" && x.id !== "")
      .map((x) => ({
        recipe: handle(x.id),
        name: oneLine(x.name, 60),
        sourceAet: oneLine(x.sourceAet, 16),
        destAet: oneLine(x.destAet, 16),
        condition: conditionText(x),
        skipMcpConfirm: x.skipMcpConfirm === true,
      }));
    return { ok: true, data: { recipes } };
  }

  async function endpoints(recipe) {
    const r = await deps.backend("GET", "/api/dicom/remote-aes");
    const all = ok2xx(r) && Array.isArray(r.json) ? r.json : [];
    const pick = (aet) => {
      const a = all.find((x) => x && x.aeTitle === aet);
      return a && typeof a.host === "string" && Number.isInteger(a.port) ? { host: a.host, port: a.port, tls: a.tls === true } : null;
    };
    return { source: pick(recipe.sourceAet), dest: pick(recipe.destAet) };
  }

  async function submit(client, recipeHandle) {
    if (!RECIPE_RE.test(String(recipeHandle))) return { ok: false, error: "unknown-recipe" };
    if (busy() || deps.otherBusy?.()) return { ok: false, error: "busy" };
    // 先に枠を取る（下の await の間に、別の依頼が通らないように）
    const job = { runId: newId(), state: "awaiting-user" };
    jobs.set(job.runId, job);
    const refuse = (error, auditDestination) => {
      jobs.delete(job.runId);
      return { ok: false, error, auditDestination };
    };
    let recipe;
    let studies;
    let ends;
    try {
      const rl = await deps.backend("GET", "/api/recipes");
      if (!ok2xx(rl) || !Array.isArray(rl.json)) return refuse("backend-unreachable");
      recipe = rl.json.find((x) => x && typeof x.id === "string" && x.id !== "" && handle(x.id) === recipeHandle);
      if (!recipe || !/^[A-Za-z0-9_-]{1,64}$/.test(recipe.id)) return refuse("unknown-recipe");
      const pv = await deps.backend("POST", `/api/recipes/${recipe.id}/preview`, { timeoutMs: PREVIEW_TIMEOUT_MS });
      if (pv?.status === 404) return refuse("unknown-recipe", recipe.destAet);
      if (pv?.status === 409) return refuse(PREVIEW_ERRORS.has(pv.json?.error) ? pv.json.error : "backend-rejected", recipe.destAet);
      if (pv?.status === 502) return refuse("query-failed", recipe.destAet);
      if (!ok2xx(pv) || !Array.isArray(pv.json.studies) || pv.json.studies.length === 0) return refuse("backend-rejected", recipe.destAet);
      studies = pv.json.studies.filter((s) => s && typeof s.studyUid === "string" && s.studyUid !== "");
      if (studies.length !== pv.json.studies.length) return refuse("backend-rejected", recipe.destAet);
      ends = await endpoints(recipe);
    } catch {
      return refuse("backend-unreachable", recipe?.destAet);
    }
    // 確認を省くときは、利用者の操作待ちを経ない（返す状態を実際と合わせる）
    if (recipe.skipMcpConfirm === true) job.state = "running";
    job.finished = Promise.resolve()
      .then(() => runJob(job, client, recipe, ends, studies))
      .catch(() => finish(job, "failed", "internal"))
      .then(() => {
        const lost = job.error === "job-lost" || job.error === "backend-unreachable";
        const outcome = job.error ? `${job.state}-${job.error}`.slice(0, 40) : job.state;
        deps.audit({
          event: "recipe-run",
          client,
          outcome,
          recipe: recipe.name,
          source: recipe.sourceAet,
          destination: recipe.destAet,
          confirmed: job.confirmed ?? "no",
          // 追えなくなったときは分からないので書かない
          count: lost ? undefined : job.sent ?? 0,
          retrieved: lost ? undefined : job.retrieved ?? 0,
          includePhi: false,
        });
      });
    return { ok: true, data: view(job), auditDestination: recipe.destAet };
  }

  const find = (runId) => (RUN_ID_RE.test(String(runId)) ? jobs.get(runId) : undefined);

  function status(runId) {
    const job = find(runId);
    return job ? { ok: true, data: view(job) } : { ok: false, error: "run-not-found" };
  }

  /** 中止を求める。状態は、実際に止まってから cancelled になる（利用者の操作待ちの間は、画面が閉じた後）。 */
  async function cancel(runId) {
    const job = find(runId);
    if (!job) return { ok: false, error: "run-not-found" };
    if (ACTIVE.has(job.state)) {
      job.cancelRequested = true;
      if (job.backend && !(await sendCancel(job))) return { ok: false, error: "cancel-failed" };
    }
    return { ok: true, data: view(job) };
  }

  /** mcpBridge の口。 */
  async function run(kind, { client }, desc) {
    try {
      if (kind === "recipeList") return await list();
      if (kind === "recipeRun") return await submit(client, desc.recipe);
      if (kind === "recipeStatus") return status(desc.runId);
      if (kind === "recipeCancel") return await cancel(desc.runId);
    } catch {
      return { ok: false, error: "internal" };
    }
    return { ok: false, error: "unknown-tool" };
  }

  return { run, busy, whenFinished: (runId) => jobs.get(runId)?.finished };
}

module.exports = { createMcpRecipe, recipeConfirmText, conditionText, RECIPE_RE, RUN_ID_RE, MAX_LISTED: LISTED_STUDIES, POLL_FAILURES };
