// 外部 AI クライアント（MCP）からの、登録済みの DICOM の宛先への検査の送信（C-STORE）。
//
// 🔴 これは画像を PC の外へ出す経路。送った画像は取り戻せない。実行は毎回、利用者が main のダイアログで許可する（既定は［取り消す］）。
//    AI ができるのは「依頼」「状況の確認」「中止」だけ。宛先は一覧の札（`ae_…`）だけで、AE 名・host・port・TLS の有無は AI に渡さず、返さない。
//    確認の文面は本体が持つ情報だけで作る（AI が書いた文は載せない）。接続先は利用者にだけ見せる。
// 🔴 結果は固定の符号と整数（total・sent・failed）だけ。相手・backend のエラー文や messages は持ち出さない。
//    「送れた」は相手が受け付けた（C-STORE の応答が成功）という意味で、相手の保存の確認ではない。
// 🔴 backend の送信ジョブ API を main が呼ぶ（AI が組める要求の拒否リストは緩めない）。中止は次の 1 枚の前で止まり、送り終えた分は戻せない。
// ジョブは同時に 1 件（検査のコピー・DICOM の書き出し／取り込み・PACS の取り寄せとも重ねない）。electron に依存しない。
const crypto = require("node:crypto");
const { oneLine } = require("./mcpAudit");
const { CONFIRM_TIMEOUT_MS } = require("./mcpConfirm");
const { studyLine, LISTED_STUDIES } = require("./mcpDbTransfer");
const { DESTINATION_RE } = require("./mcpDicomOps");

const SEND_JOB_ID_RE = /^dsj_[0-9a-f]{32}$/;
const MAX_STUDIES = 20;
/** 状況を backend に聞く間隔。 */
const POLL_MS = 1000;
/** 状況の問い合わせが続けて失敗したら、追跡を諦める回数。 */
const POLL_FAILURES = 5;

const ACTIVE = new Set(["awaiting-user", "running"]);
const TERMINAL = new Set(["DONE", "FAILED", "CANCELLED"]);
/** backend が返す失敗の符号。これ以外の文字列は持ち出さない。 */
const BACKEND_ERRORS = new Set(["connect-failed", "nothing-sent", "internal"]);

const natural = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const ok2xx = (r) => !!r && r.status >= 200 && r.status < 300 && !!r.json;

function sendConfirmText(client, aeTitle, target, studies) {
  const patients = new Set(studies.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`)).size;
  const images = studies.reduce((n, s) => n + (Number(s.numberOfInstances) || 0), 0);
  const lines = studies.slice(0, LISTED_STUDIES).map(studyLine);
  if (studies.length > LISTED_STUDIES) lines.push(`ほか ${studies.length - LISTED_STUDIES} 件`);
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、検査 ${studies.length} 件（患者 ${patients} 人・${images} 枚）を、DICOM の宛先「${oneLine(aeTitle, 16)}」へ送信するよう求めています。`,
    detail:
      `接続先: ${oneLine(target.host, 64)}:${target.port}（TLS ${target.tls ? "あり" : "なし"}）\n\n${lines.join("\n")}\n\n` +
      "元のまま送ります（匿名化しません）。患者情報が含まれます。\n" +
      "送った画像は取り戻せません。宛先が保存する・ほかへ転送するかは、このアプリでは分かりません。\n" +
      "心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\nクライアント名は相手の自己申告で、確認できません。",
  };
}

/**
 * @param deps {
 *   describeStudies(uids): Promise<object[]|null>,           // 利用者に見せる検査の情報（見つからないものがあれば null）
 *   destination(handle): Promise<object|null>,                // mcpDicomOps の札 → 登録済みの宛先（host・port・tls を含む。main の中だけ）
 *   backend(method, path, {body, timeoutMs}?): Promise<{status:number, json:any}>,
 *   ask(options, {timeoutMs}): Promise<{response:number}>,    // 確認ダイアログ（mcpConfirm の待ち行列）
 *   otherBusy?(): boolean,                                    // 検査のコピー・DICOM の書き出し／取り込み・PACS の取り寄せが進行中か
 *   audit(record): void,
 *   sleep?(ms), newId?()
 * }
 */
function createMcpDicomSend(deps) {
  const jobs = new Map();
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const newId = deps.newId || (() => `dsj_${crypto.randomBytes(16).toString("hex")}`);

  const busy = () => [...jobs.values()].some((j) => ACTIVE.has(j.state));

  function finish(job, state, error) {
    job.state = state;
    if (error) job.error = error;
  }

  /** AI に返す形（backend の場所・宛先・完了の待ち口は出さない）。 */
  function view(job) {
    return {
      jobId: job.jobId,
      state: job.state,
      ...(job.error ? { error: job.error } : {}),
      ...(job.total !== undefined ? { total: job.total } : {}),
      ...(job.sent !== undefined ? { sent: job.sent } : {}),
      ...(job.failed !== undefined ? { failed: job.failed } : {}),
    };
  }

  function take(job, s) {
    const total = natural(s.total); // 数え終わるまで −1
    if (total !== null) job.total = total;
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

  /** 終わった backend の状態 → 結果の状態。「done」は全件が相手に受け付けられたときだけ。 */
  function conclude(job, backendState) {
    const partial = (job.sent ?? 0) > 0 && !((job.failed ?? 0) === 0 && job.sent === job.total);
    if (backendState === "CANCELLED") return finish(job, "cancelled");
    if (backendState === "DONE") return partial || job.total === undefined ? finish(job, "incomplete") : finish(job, "done");
    // FAILED: 1 枚でも受け付けられていれば、失敗ではなく一部だけ
    return (job.sent ?? 0) > 0 ? finish(job, "incomplete", job.backendError) : finish(job, "failed", job.backendError ?? "internal");
  }

  async function follow(job, body) {
    job.state = "running";
    let r;
    try {
      r = await deps.backend("POST", "/api/dicom/send/jobs", { body, timeoutMs: CONFIRM_TIMEOUT_MS });
    } catch {
      return finish(job, "failed", "backend-unreachable");
    }
    if (!ok2xx(r) || typeof r.json.jobId !== "string" || !/^[0-9a-f-]{36}$/.test(r.json.jobId)) return finish(job, "failed", "backend-rejected");
    job.backend = `/api/dicom/send/jobs/${r.json.jobId}`;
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

  async function runJob(job, client, ae, studies, studyUids) {
    const text = sendConfirmText(client, ae.aeTitle, { host: ae.host, port: ae.port, tls: ae.tls === true }, studies);
    const answer = await deps.ask(
      { type: "warning", buttons: ["送信する", "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの操作の確認", message: text.message, detail: text.detail },
      { timeoutMs: CONFIRM_TIMEOUT_MS },
    );
    if (job.cancelRequested) return finish(job, "cancelled");
    if (answer.response !== 0) return finish(job, "declined");
    // seriesUids が空なら、backend は検査の全シリーズを送る
    const selections = studyUids.map((studyUid) => ({ studyUid, seriesUids: [] }));
    return follow(job, { selections, host: ae.host, port: ae.port, calledAet: ae.aeTitle, tls: ae.tls === true });
  }

  async function submit(client, destination, studyUids) {
    if (!DESTINATION_RE.test(String(destination))) return { ok: false, error: "unknown-destination" };
    const uids = [...new Set(studyUids)];
    if (uids.length === 0 || uids.length > MAX_STUDIES) return { ok: false, error: "bad-arg:studies" };
    if (busy() || deps.otherBusy?.()) return { ok: false, error: "busy" };
    // 先に枠を取る（下の await の間に、別の依頼が通らないように）
    const job = { jobId: newId(), state: "awaiting-user" };
    jobs.set(job.jobId, job);
    const refuse = (error, auditDestination) => {
      jobs.delete(job.jobId);
      return { ok: false, error, auditDestination };
    };
    let ae;
    let studies;
    try {
      ae = await deps.destination(destination);
      if (!ae) return refuse("unknown-destination");
      if (typeof ae.host !== "string" || ae.host.trim() === "" || !Number.isInteger(ae.port) || ae.port < 1 || ae.port > 65535) return refuse("unknown-destination", ae.aeTitle);
      studies = await deps.describeStudies(uids);
      if (!studies) return refuse("study-not-found", ae.aeTitle);
    } catch {
      return refuse("backend-unreachable", ae?.aeTitle);
    }
    job.finished = Promise.resolve()
      .then(() => runJob(job, client, ae, studies, uids))
      .catch(() => finish(job, "failed", "internal"))
      .then(() => {
        const lost = job.error === "job-lost" || job.error === "backend-unreachable";
        const outcome = job.error ? `${job.state}-${job.error}`.slice(0, 40) : job.state;
        // 送れた枚数。追えなくなったときは分からないので書かない
        deps.audit({ event: "dicom-send", client, outcome, destination: ae.aeTitle, count: lost ? undefined : job.sent ?? 0, includePhi: false });
      });
    return { ok: true, data: view(job), auditDestination: ae.aeTitle };
  }

  const find = (jobId) => (SEND_JOB_ID_RE.test(String(jobId)) ? jobs.get(jobId) : undefined);

  function status(jobId) {
    const job = find(jobId);
    return job ? { ok: true, data: view(job) } : { ok: false, error: "job-not-found" };
  }

  /** 中止を求める。状態は、実際に止まってから cancelled になる（利用者の操作待ちの間は、画面が閉じた後）。 */
  async function cancel(jobId) {
    const job = find(jobId);
    if (!job) return { ok: false, error: "job-not-found" };
    if (ACTIVE.has(job.state)) {
      job.cancelRequested = true;
      if (job.backend && !(await sendCancel(job))) return { ok: false, error: "cancel-failed" };
    }
    return { ok: true, data: view(job) };
  }

  /** mcpBridge の口。 */
  async function run(kind, { client }, desc) {
    try {
      if (kind === "sendStudies") return await submit(client, desc.destination, desc.studyUids);
      if (kind === "sendStatus") return status(desc.jobId);
      if (kind === "sendCancel") return await cancel(desc.jobId);
    } catch {
      return { ok: false, error: "internal" };
    }
    return { ok: false, error: "unknown-tool" };
  }

  return { run, busy, whenFinished: (jobId) => jobs.get(jobId)?.finished };
}

module.exports = { createMcpDicomSend, sendConfirmText, SEND_JOB_ID_RE, MAX_STUDIES, POLL_FAILURES };
