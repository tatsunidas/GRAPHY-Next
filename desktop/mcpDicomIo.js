// 外部 AI クライアント（MCP）からの、DICOM のフォルダ（ZIP）への書き出しと、フォルダからの取り込み。
//
// 🔴 AI ができるのは「依頼」「状況の確認」「中止」だけ。実行の許可とフォルダの選択は、利用者が main のダイアログで行う。
//    出力先・取り込み元の場所、出力の名前（患者 ID が入る）、backend のエラー文（場所が入りうる）は、持ち出さない。
//    失敗は固定の符号、結果は件数と検査の UID（射影で札になる）だけ。
// 🔴 backend の既存のジョブ API（画面の書き出し・取り込みと同じ）を main が呼ぶ。AI が組める要求の拒否リストは緩めない。
// 依頼はすぐ jobId を返し、裏で進める。ジョブは同時に 1 件（検査のコピー・荷物の取り込みとも重ねない。フォルダ選択の画面が重なるため）。
// electron に依存しない（ダイアログ・backend は呼ぶ側が渡す）。
const crypto = require("node:crypto");
const { oneLine } = require("./mcpAudit");
const { CONFIRM_TIMEOUT_MS } = require("./mcpConfirm");
const { studyLine, LISTED_STUDIES } = require("./mcpDbTransfer");

const IO_JOB_ID_RE = /^dio_[0-9a-f]{32}$/;
/** 状況を backend に聞く間隔（画面の進捗の更新より粗くてよい）。 */
const POLL_MS = 1000;
/** 状況の問い合わせが続けて失敗したら、追跡を諦める回数（1 回の失敗は大きな処理中に起こり得る）。 */
const POLL_FAILURES = 5;

const EVENTS = { export: "dicom-export", anonExport: "dicom-anon-export", import: "dicom-import" };
const ACTIVE = new Set(["awaiting-user", "running"]);
const TERMINAL = new Set(["DONE", "FAILED", "CANCELLED"]);

const SELF_REPORTED = "クライアント名は相手の自己申告で、確認できません。";

function exportConfirmText(client, studies, { zip, includeViewer }) {
  const patients = new Set(studies.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`)).size;
  const lines = studies.slice(0, LISTED_STUDIES).map(studyLine);
  if (studies.length > LISTED_STUDIES) lines.push(`ほか ${studies.length - LISTED_STUDIES} 件`);
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、検査 ${studies.length} 件（患者 ${patients} 人）を、DICOM のままこの PC のフォルダ（外付けドライブなど）へ書き出すよう求めています。`,
    detail: `${lines.join("\n")}\n\n形式: ${zip ? "ZIP ファイル 1 つ" : "フォルダ"}${includeViewer ? "（2D Viewer を同梱）" : ""}。選んだ場所に、新しい名前で作ります（名前には患者 ID が使われます）。\n` +
      "書き出す DICOM には患者情報が含まれ、暗号化されません。元のデータは消しません。続けると、書き出し先のフォルダを選ぶ画面が出ます。" +
      `心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\n${SELF_REPORTED}`,
  };
}

function importFolderConfirmText(client) {
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、この PC のフォルダにある DICOM を、今の DB に取り込むよう求めています。`,
    detail: "⚠ 今の DB に同じ UID（SOP Instance UID）の画像があると、取り込むファイルで上書きされます。元には戻せません。\n" +
      "選んだフォルダの下をすべて（中の ZIP も）調べて、DICOM を取り込みます。途中で中止しても、取り込み済みの分は残ります。\n" +
      `続けると、フォルダを選ぶ画面が出ます。心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\n${SELF_REPORTED}`,
  };
}

/** MCP から選べる匿名化プロファイル。中身（オプション）は backend の `/api/anonymizer/profiles` が正本で、ここには複製しない。 */
const ANON_PROFILES = ["basic", "retainUIDs", "research"];
const ANON_REPLACEMENT = "ANON";

function anonExportConfirmText(client, studies, { zip, profile, options }) {
  const patients = new Set(studies.map((s) => `${s.patientId ?? ""}\u0000${s.patientName ?? ""}`)).size;
  const lines = studies.slice(0, LISTED_STUDIES).map(studyLine);
  if (studies.length > LISTED_STUDIES) lines.push(`ほか ${studies.length - LISTED_STUDIES} 件`);
  const keepsUids = options.includes("RetainUIDs");
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、検査 ${studies.length} 件（患者 ${patients} 人）を、匿名化してこの PC のフォルダ（外付けドライブなど）へ書き出すよう求めています。`,
    detail: `${lines.join("\n")}\n\n匿名化の設定: ${profile}（オプション: ${options.length ? options.join("・") : "なし"}）。患者名・患者 ID は「${ANON_REPLACEMENT}」に置き換えます（複数の患者は連番）。形式: ${zip ? "ZIP ファイル 1 つ" : "フォルダ"}。選んだ場所に、新しい名前で作ります。\n` +
      (keepsUids ? "⚠ UID は元のままです。書き出した画像を、同じ DB へ取り込むと、元の画像を上書きします。\n" : "") +
      "【匿名化の限界】画素に焼き込まれた文字（氏名など）は消えません。PDF などの文書は含めません。完全な匿名化は保証できません。渡す前に、中身を確かめてください。\n" +
      "元のデータは消しません。続けると、書き出し先のフォルダを選ぶ画面が出ます。" +
      `心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\n${SELF_REPORTED}`,
  };
}

const natural = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/**
 * @param deps {
 *   describeStudies(uids): Promise<object[]|null>,         // 利用者に見せる検査の情報（見つからないものがあれば null）
 *   backend(method, path, {body, timeoutMs}?): Promise<{status:number, json:any}>,
 *   ask(options, {timeoutMs}): Promise<{response:number}>, // 確認ダイアログ（mcpConfirm の待ち行列）
 *   pickExportDirectory(): Promise<string|null>,
 *   pickImportDirectory(): Promise<string|null>,
 *   otherBusy?(): boolean,                                  // 検査のコピー・荷物の取り込みが進行中か
 *   audit(record): void,
 *   sleep?(ms), newId?()
 * }
 */
function createMcpDicomIo(deps) {
  const jobs = new Map();
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const newId = deps.newId || (() => `dio_${crypto.randomBytes(16).toString("hex")}`);

  const busy = () => [...jobs.values()].some((j) => ACTIVE.has(j.state));

  function submit(kind, client, run) {
    if (busy() || deps.otherBusy?.()) return { ok: false, error: "busy" };
    const job = { jobId: newId(), kind, state: "awaiting-user" };
    jobs.set(job.jobId, job);
    job.finished = Promise.resolve()
      .then(() => run(job))
      .catch(() => finish(job, "failed", "internal"))
      .then(() => {
        const outcome = job.state === "failed" ? `failed-${job.error}`.slice(0, 40) : job.state;
        // 件数は残ったものの数（書き出しは完了したときだけ。中止・失敗の出力は消える）。追えなくなったときは分からないので書かない
        const lost = job.error === "job-lost" || job.error === "backend-unreachable";
        const count = lost ? undefined : kind !== "import" ? (job.state === "done" ? job.processed - (job.skipped ?? 0) : 0) : (job.imported ?? 0);
        deps.audit({ event: EVENTS[kind], client, outcome, count, includePhi: false });
      });
    return { ok: true, data: view(job) };
  }

  function finish(job, state, error) {
    job.state = state;
    if (error) job.error = error;
  }

  async function agreed(text, label) {
    const r = await deps.ask(
      { type: "warning", buttons: [label, "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの操作の確認", message: text.message, detail: text.detail },
      { timeoutMs: CONFIRM_TIMEOUT_MS },
    );
    return r.response === 0;
  }

  /** 利用者の許可とフォルダ選択。進めないときは job を終わらせて null を返す。 */
  async function allowed(job, text, label, pick) {
    const ok = await agreed(text, label);
    if (job.cancelRequested) return finish(job, "cancelled"), null;
    if (!ok) return finish(job, "declined"), null;
    const folder = await pick();
    if (job.cancelRequested) return finish(job, "cancelled"), null;
    if (!folder) return finish(job, "declined"), null;
    return folder;
  }

  const ok2xx = (r) => !!r && r.status >= 200 && r.status < 300 && !!r.json;

  /** backend のジョブを投入して、終わるまで追う。backend の error・outputPath・result.errors は読まない。 */
  async function follow(job, base, body, failure) {
    job.state = "running";
    let r;
    try {
      // 書き出しは、応答の前に backend が件数を数える（大きな選択では時間がかかる）
      r = await deps.backend("POST", base, { body, timeoutMs: CONFIRM_TIMEOUT_MS });
    } catch {
      return finish(job, "failed", "backend-unreachable");
    }
    const writes = job.kind !== "import";
    if (writes && r?.status === 409) return finish(job, "failed", "no-instances");
    if (r?.status === 400 && r.json?.error === "inside-db-folder") {
      return finish(job, "failed", writes ? "target-inside-db" : "source-overlaps-db");
    }
    if (!ok2xx(r) || typeof r.json.jobId !== "string" || !/^[0-9a-f-]{36}$/.test(r.json.jobId)) return finish(job, "failed", "backend-rejected");
    job.backend = `${base}/${r.json.jobId}`;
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
    if (status.state === "DONE") return finish(job, "done");
    if (status.state === "CANCELLED") return finish(job, "cancelled");
    return finish(job, "failed", failure);
  }

  function take(job, s) {
    const total = natural(s.total); // 数え終わるまで -1
    if (total !== null) job.total = total;
    job.processed = natural(s.processed) ?? job.processed;
    job.skipped = natural(s.skipped) ?? job.skipped;
    if (job.kind !== "import") return;
    for (const k of ["imported", "failed"]) job[k] = natural(s[k]) ?? job[k];
    if (Array.isArray(s.result?.studyInstanceUids)) job.studyUids = s.result.studyInstanceUids;
  }

  async function sendCancel(job) {
    try {
      const r = await deps.backend("POST", `${job.backend}/cancel`);
      return ok2xx(r);
    } catch {
      return false;
    }
  }

  function submitExport(client, { studyUids, zip, includeViewer }) {
    return submit("export", client, async (job) => {
      const studies = await deps.describeStudies(studyUids);
      if (!studies) return finish(job, "failed", "study-not-found");
      const destination = await allowed(job, exportConfirmText(client, studies, { zip, includeViewer }), "書き出し先を選ぶ", deps.pickExportDirectory);
      if (!destination) return;
      const selections = [];
      for (const studyUid of studyUids) {
        const r = await deps.backend("GET", `/api/studies/${studyUid}/series`);
        const seriesUids = ok2xx(r) && Array.isArray(r.json) ? r.json.map((s) => s.seriesInstanceUid).filter((u) => typeof u === "string") : [];
        if (seriesUids.length === 0) return finish(job, "failed", "study-not-found"); // 一部だけを黙って書き出さない
        selections.push({ studyUid, seriesUids });
      }
      if (job.cancelRequested) return finish(job, "cancelled");
      return follow(job, "/api/export/jobs", { selections, includePortableViewer: includeViewer, zip, destination }, "export-failed");
    });
  }

  /** profile は名前だけを受ける。オプションは backend の一覧から引き（AI は渡せない）、焼き込みの消去（マスクが要る）は出さない。 */
  async function anonOptions(profile) {
    if (!ANON_PROFILES.includes(profile)) return null;
    let r;
    try {
      r = await deps.backend("GET", "/api/anonymizer/profiles");
    } catch {
      return null;
    }
    const entry = ok2xx(r) && Array.isArray(r.json) ? r.json.find((p) => p && p.name === profile) : undefined;
    const options = entry?.options;
    if (!Array.isArray(options) || !options.every((o) => typeof o === "string" && /^[A-Za-z]{1,64}$/.test(o)) || options.includes("CleanPixelData")) return null;
    return options;
  }

  function submitAnonExport(client, { studyUids, profile, zip }) {
    return submit("anonExport", client, async (job) => {
      const options = await anonOptions(profile);
      if (!options) return finish(job, "failed", "unknown-profile");
      const studies = await deps.describeStudies(studyUids);
      if (!studies) return finish(job, "failed", "study-not-found");
      const destination = await allowed(job, anonExportConfirmText(client, studies, { zip, profile, options }), "書き出し先を選ぶ", deps.pickExportDirectory);
      if (!destination) return;
      if (job.cancelRequested) return finish(job, "cancelled");
      return follow(
        job,
        "/api/anonymizer/folder-jobs",
        { studyUids, options, replacePatientName: ANON_REPLACEMENT, replacePatientId: ANON_REPLACEMENT, zip, destination },
        "anon-export-failed",
      );
    });
  }

  function submitImport(client) {
    return submit("import", client, async (job) => {
      const folder = await allowed(job, importFolderConfirmText(client), "取り込み元を選ぶ", deps.pickImportDirectory);
      if (!folder) return;
      return follow(job, "/api/import/paths/jobs", { paths: [folder] }, "import-failed");
    });
  }

  /** AI に返す形に組み立てる前の内部の値（完了の待ち口と backend の場所は出さない）。 */
  function view(job) {
    const { finished, backend, cancelRequested, ...rest } = job;
    return { ...rest };
  }

  const find = (jobId) => (IO_JOB_ID_RE.test(String(jobId)) ? jobs.get(jobId) : undefined);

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
    if (kind === "ioExport") return submitExport(client, desc);
    if (kind === "ioAnonExport") return submitAnonExport(client, desc);
    if (kind === "ioImport") return submitImport(client);
    if (kind === "ioStatus") return status(desc.jobId);
    if (kind === "ioCancel") return cancel(desc.jobId);
    return { ok: false, error: "unknown-tool" };
  }

  return { run, status, busy, whenFinished: (jobId) => jobs.get(jobId)?.finished };
}

module.exports = { createMcpDicomIo, exportConfirmText, anonExportConfirmText, ANON_PROFILES, importFolderConfirmText, IO_JOB_ID_RE, POLL_FAILURES };
