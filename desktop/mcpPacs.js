// 外部 AI クライアント（MCP）からの、登録済み PACS の照会（C-FIND）と、自局への取り寄せ（C-MOVE）。
//
// 🔴 照会の結果の患者の値・検査日・説明・受付番号・UID は、includePhi がオンでも返さない（射影は mcpTools が項目を 1 つずつ組み直す）。
//    検査・シリーズは起動ごとの鍵の札（`qs_…`・`qe_…`）で指し、札は宛先（AE 名）に結びつく。この起動の照会で得た札だけが使える。
// 🔴 絞り込みの無い照会はしない。宛先は登録済みの AE だけ。取り寄せの行き先は自局だけ（backend の QrRetrieveService が決める。引数は無い）。
// 🔴 取り寄せは実行のたびに利用者が許可する。実行中の C-MOVE は確実には止められないので、中止は「まだ始めていない件を取りやめる」。
// 🔴 取り寄せの成否は、backend のジョブの成否だけでなく手元の枚数で決める（C-MOVE の部分的な失敗は成功で終わることがある）。
//    相手が枚数を返さないときは「不明」（null）とし、0 にしない。相手・backend のエラー文は持ち出さない。
// electron に依存しない（ダイアログ・backend は呼ぶ側が渡す）。
const crypto = require("node:crypto");
const { oneLine } = require("./mcpAudit");
const { CONFIRM_TIMEOUT_MS } = require("./mcpConfirm");
const { LISTED_STUDIES } = require("./mcpDbTransfer");

const PACS_STUDY_RE = /^qs_[0-9a-f]{16}$/;
const PACS_SERIES_RE = /^qe_[0-9a-f]{16}$/;
const PACS_JOB_ID_RE = /^prj_[0-9a-f]{32}$/;
const MAX_STUDIES = 50;
const MAX_SERIES = 200;
const MAX_ITEMS = 20;
/** 照会の回数の上限（クライアントごと）。C-ECHO と同じ値。 */
const QUERY_RATE = { max: 20, windowMs: 10_000 };
/** 照会の応答を待つ時間。backend が findscu を打ち切る 120 秒より少し長くして、backend の判定を受け取る。 */
const FIND_TIMEOUT_MS = 130_000;
const POLL_MS = 1000;
/** 状況の問い合わせが続けて失敗したら、追跡を諦める回数。 */
const POLL_FAILURES = 5;
/**
 * backend のジョブが終わった後、手元の枚数がこの回数続けて変わらなければ確定する。
 * movescu は 120 秒で打ち切られ、その後も相手が送り続けることがあるので、増えている間は待つ。
 */
const SETTLE_POLLS = 5;
const SETTLE_MAX_POLLS = 600;

/**
 * 照会の条件に入れてはいけない文字。`\` は複数値の区切り。残りは Windows の dcm4che の起動ファイル（.bat）で
 * cmd.exe が解釈し得る文字（値は AI や DICOM の属性から来る）。
 */
const UNSAFE_KEY_RE = /[\u0000-\u001f\u007f\\"%&|<>!]/;
/** ワイルドカードと区切りだけの指定（全員に一致する）。 */
const onlyWildcards = (v) => String(v).replace(/[*?^=\s]/g, "") === "";

const ACTIVE = new Set(["awaiting-user", "running"]);

class OpError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const ok2xx = (r) => !!r && r.status >= 200 && r.status < 300 && !!r.json;
/** 相手が返した枚数・数。0 は「返さなかった」と区別できない（backend が 0 で埋める）ので不明にする。 */
const remoteCount = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const text = (v) => (typeof v === "string" ? v.trim() : "");
const isUid = (v) => typeof v === "string" && v.length <= 64 && /^[0-9]+(\.[0-9]+)+$/.test(v);

/** frontend/src/qr/qrUtil.ts の filtersToMatchKeys と同じ作り方。 */
function matchKeysOf({ patientId, patientName, modality, studyDateFrom, studyDateTo }, wildcard = "contains") {
  const wrap = (v) => (wildcard === "exact" ? v : wildcard === "prefix" ? `${v}*` : `*${v}*`);
  const m = {};
  if (patientId) m.PatientID = wrap(patientId);
  if (patientName) m.PatientName = wrap(patientName);
  if (modality) m.ModalitiesInStudy = modality;
  if (studyDateFrom || studyDateTo) {
    m.StudyDate = studyDateFrom && studyDateFrom === studyDateTo ? studyDateFrom : `${studyDateFrom ?? ""}-${studyDateTo ?? ""}`;
  }
  return m;
}

/** 確認の画面の 1 行。患者の情報を出すのは、利用者が読むこのダイアログだけ。相手から来た値は 1 行にして切る。 */
function itemLine(i) {
  const f = (v, n) => oneLine(v, n) || "—";
  const count = i.remote === null ? "枚数不明" : `${i.remote} 枚`;
  const series = i.seriesUid ? ` シリーズ ${i.seriesNumber ?? "—"}` : "";
  return `・${f(i.patientId, 40)} ${f(i.patientName, 40)} ／ ${f(i.studyDate, 10)}${series} ${f(i.modality, 8)}（${count}）`;
}

function retrieveConfirmText(client, aeTitle, items, { receiveAnonymize }) {
  const patients = new Set(items.map((i) => `${i.patientId}\u0000${i.patientName}`)).size;
  const seriesCount = items.filter((i) => i.seriesUid).length;
  const known = items.reduce((n, i) => n + (i.remote ?? 0), 0);
  const unknown = items.filter((i) => i.remote === null).length;
  const total = unknown === 0 ? `${known} 枚` : unknown === items.length ? "不明（相手が枚数を返しません）" : `${known} 枚以上（枚数が分からないもの ${unknown} 件）`;
  const lines = items.slice(0, LISTED_STUDIES).map(itemLine);
  if (items.length > LISTED_STUDIES) lines.push(`ほか ${items.length - LISTED_STUDIES} 件`);
  const notes = ["手元に同じ画像（SOP Instance UID）があれば、取り寄せた画像で上書きされます。"];
  if (receiveAnonymize) {
    notes.push("⚠ 受信時の匿名化が有効です。届いた画像は匿名化して保存し、原本は残りません。UID が変わるため、進み具合は数えられないことがあります。焼き込み文字の恐れがある画像は受け取りません。");
  }
  notes.push("取り寄せを始めた 1 件は中止できません（中止すると、まだ始めていない件を取りやめます）。");
  return {
    message: `外部 AI クライアント「${oneLine(client, 64)}」が、DICOM の宛先「${oneLine(aeTitle, 16)}」から ${items.length} 件（検査 ${items.length - seriesCount}・シリーズ ${seriesCount}、患者 ${patients} 人）を、この PC に取り寄せるよう求めています。`,
    detail: `${lines.join("\n")}\n合計: ${total}\n\n${notes.join("\n")}\n心当たりがなければ［取り消す］を選んでください（答えなければ取り消し）。\nクライアント名は相手の自己申告で、確認できません。`,
  };
}

/**
 * 取り寄せ 1 件の判定。before・now は手元の枚数（now は数えられなければ null）、remote は相手の枚数（不明は null）。
 * complete は「手元にその UID の画像が、相手の枚数以上ある」。
 */
function verdict({ success, remote, before, now, receiveAnonymize }) {
  if (now === null || before === null) return success ? { state: "unverified", reason: "count-unavailable" } : { state: "failed", reason: "retrieve-failed" };
  const grew = now > before;
  // 受信時の匿名化は UID を変えることがあり、そのときは手元の枚数が動かない
  if (receiveAnonymize && !grew && success) return { state: "unverified", reason: "receive-anonymize" };
  if (!success && !grew) return { state: "failed", reason: "retrieve-failed" };
  if (remote === null) {
    if (!success) return { state: "incomplete", reason: "retrieve-failed" };
    return now > 0 ? { state: "unverified", reason: "count-unknown" } : { state: "failed", reason: "nothing-arrived" };
  }
  return now >= remote ? { state: "complete" } : { state: "incomplete", reason: "fewer-than-remote" };
}

/**
 * @param deps {
 *   backend(method, path, {body, query, timeoutMs}?): Promise<{status:number, json:any}>,
 *   destination(handle): Promise<object|null>,              // mcpDicomOps の札 → 登録済みの宛先
 *   destinationByTitle(aeTitle): Promise<object|null>,
 *   ask(options, {timeoutMs}): Promise<{response:number}>,  // 確認ダイアログ（mcpConfirm の待ち行列）
 *   otherBusy?(): boolean,                                   // 検査のコピー・DICOM の書き出し／取り込みが進行中か
 *   audit(record): void,
 *   sleep?(ms), newId?(), now?(), key?, rate?
 * }
 */
function createMcpPacs(deps) {
  const key = deps.key || crypto.randomBytes(32);
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const newId = deps.newId || (() => `prj_${crypto.randomBytes(16).toString("hex")}`);
  const now = deps.now || Date.now;
  const rate = deps.rate || QUERY_RATE;
  const found = new Map(); // 札 → この起動の照会で得た検査・シリーズ
  const jobs = new Map();
  const hits = new Map(); // クライアント名 → 直近の照会の時刻

  const handle = (prefix, ...parts) => `${prefix}_${crypto.createHmac("sha256", key).update([prefix, ...parts].join("\u0000")).digest("hex").slice(0, 16)}`;
  const busy = () => [...jobs.values()].some((j) => ACTIVE.has(j.state));

  function limited(client) {
    const t = now();
    const recent = (hits.get(client) ?? []).filter((x) => t - x < rate.windowMs);
    const over = recent.length >= rate.max;
    if (!over) recent.push(t);
    hits.set(client, recent);
    return over;
  }

  const node = (ae) => ({ host: ae.host, port: ae.port, calledAet: ae.aeTitle, tls: ae.tls === true });

  /** C-FIND。相手の失敗は query-failed だけにする（backend の文面は読まない）。 */
  async function find(path, body) {
    let r;
    try {
      r = await deps.backend("POST", path, { body, timeoutMs: FIND_TIMEOUT_MS });
    } catch (e) {
      throw new OpError(e && e.name === "AbortError" ? "query-failed" : "backend-unreachable");
    }
    if (!ok2xx(r) || !Array.isArray(r.json)) throw new OpError("query-failed");
    return r.json;
  }

  /** 手元の検査の患者 ID。空・ワイルドカードを含む ID は、ほかの患者に一致するので照会に使わない。 */
  async function patientIdOf(studyUid) {
    const r = await deps.backend("GET", "/api/studies", { query: { studyInstanceUid: studyUid } });
    if (!ok2xx(r) || !Array.isArray(r.json)) throw new OpError("backend-failed");
    const s = r.json.find((x) => x && x.studyInstanceUid === studyUid);
    if (!s) throw new OpError("study-not-found");
    const id = text(s.patientId);
    if (id === "") throw new OpError("no-patient-id");
    if (/[*?]/.test(id) || UNSAFE_KEY_RE.test(id)) throw new OpError("patient-id-not-searchable");
    return id;
  }

  async function findStudies(client, q) {
    if (!q.studyUid && !q.patientId && !q.patientName && !q.studyDateFrom) return { ok: false, error: "filter-required" };
    if (limited(client)) return { ok: false, error: "rate-limited" };
    const ae = await deps.destination(q.destination);
    if (!ae) return { ok: false, error: "unknown-destination" };
    try {
      let samePatient = null;
      let matchKeys;
      if (q.studyUid) {
        samePatient = await patientIdOf(q.studyUid);
        // 「この検査の患者」は完全一致（部分一致では、ID が含まれる別の患者が混ざる）
        matchKeys = matchKeysOf({ ...q, patientId: samePatient, patientName: undefined }, "exact");
      } else {
        matchKeys = matchKeysOf(q, ae.find?.wildcard ?? "contains");
      }
      const rows = await find("/api/dicom/qr/find-studies", { ...node(ae), matchKeys });
      const unique = new Map();
      for (const r of rows) {
        if (!r || !isUid(r.studyInstanceUid)) continue;
        if (samePatient !== null && text(r.patientId) !== "" && text(r.patientId) !== samePatient) continue;
        unique.set(r.studyInstanceUid, r);
      }
      // 新しい順（検査日の無いものは最後）
      const sorted = [...unique.values()].sort((a, b) => text(b.studyDate).localeCompare(text(a.studyDate)));
      const studies = sorted.slice(0, MAX_STUDIES).map((r) => {
        const id = handle("qs", ae.aeTitle, r.studyInstanceUid);
        const patientId = text(r.patientId) || (samePatient ?? "");
        const entry = {
          aeTitle: ae.aeTitle,
          studyUid: r.studyInstanceUid,
          patientId,
          patientName: text(r.patientName),
          studyDate: text(r.studyDate),
          modality: text(r.modality),
          remote: remoteCount(r.numberOfStudyRelatedInstances),
        };
        found.set(id, entry);
        return {
          pacsStudy: id,
          patientId,
          patientName: entry.patientName,
          patientBirthDate: text(r.patientBirthDate),
          accessionNumber: text(r.accessionNumber),
          modality: entry.modality,
          numberOfSeries: remoteCount(r.numberOfStudyRelatedSeries),
          numberOfInstances: entry.remote,
        };
      });
      return { ok: true, data: { studies, truncated: sorted.length > MAX_STUDIES }, auditDestination: ae.aeTitle };
    } catch (e) {
      if (e instanceof OpError) return { ok: false, error: e.code, auditDestination: ae.aeTitle };
      throw e;
    }
  }

  async function findSeries(client, pacsStudy) {
    const study = PACS_STUDY_RE.test(String(pacsStudy)) ? found.get(pacsStudy) : undefined;
    if (!study) return { ok: false, error: "unknown-handle:pacsStudy" };
    if (limited(client)) return { ok: false, error: "rate-limited" };
    const ae = await deps.destinationByTitle(study.aeTitle);
    if (!ae) return { ok: false, error: "unknown-destination" };
    try {
      const rows = (await find("/api/dicom/qr/find-series", { ...node(ae), studyUid: study.studyUid, matchKeys: {} })).filter((r) => r && isUid(r.seriesInstanceUid));
      const series = rows.slice(0, MAX_SERIES).map((r) => {
        const id = handle("qe", ae.aeTitle, study.studyUid, r.seriesInstanceUid);
        const entry = {
          ...study,
          seriesUid: r.seriesInstanceUid,
          seriesNumber: Number.isInteger(r.seriesNumber) && r.seriesNumber >= 0 ? r.seriesNumber : null,
          modality: text(r.modality),
          remote: remoteCount(r.numberOfSeriesRelatedInstances),
        };
        found.set(id, entry);
        return { pacsSeries: id, modality: entry.modality, seriesNumber: entry.seriesNumber, numberOfInstances: entry.remote };
      });
      return { ok: true, data: { pacsStudy, series, truncated: rows.length > MAX_SERIES }, auditDestination: ae.aeTitle };
    } catch (e) {
      if (e instanceof OpError) return { ok: false, error: e.code, auditDestination: ae.aeTitle };
      throw e;
    }
  }

  /** 手元の枚数。数えられなければ null（0 にしない）。 */
  async function stored(item) {
    try {
      const r = await deps.backend("POST", "/api/dicom/qr/stored", { body: [{ studyUid: item.studyUid, seriesUid: item.seriesUid ?? null }] });
      const n = ok2xx(r) && Array.isArray(r.json) ? r.json[0]?.storedCount : null;
      return Number.isInteger(n) && n >= 0 ? n : null;
    } catch {
      return null;
    }
  }

  async function get(path) {
    const r = await deps.backend("GET", path);
    if (!ok2xx(r)) throw new OpError("backend-failed");
    return r.json;
  }

  async function receiving() {
    return (await get("/api/dicom/scp")).running === true;
  }

  const view = (job) => ({
    jobId: job.jobId,
    state: job.state,
    ...(job.error ? { error: job.error } : {}),
    items: job.items.map((i) => ({
      item: i.item,
      state: i.state,
      reason: i.reason,
      instancesBefore: i.before,
      instancesNow: i.now,
      remoteInstances: i.remote,
      studyUid: i.now > 0 ? i.studyUid : null,
    })),
  });

  function finish(job, state, error) {
    job.state = state;
    if (error) job.error = error;
  }

  /** 1 件を取り寄せて追う。backend を見失ったら OpError（残りの件は始めない）。 */
  async function retrieve(job, ae, item) {
    item.state = "retrieving";
    item.before = await stored(item);
    item.now = item.before;
    let r;
    try {
      r = await deps.backend("POST", "/api/dicom/qr/retrieve", {
        body: { ...node(ae), studyUid: item.studyUid, seriesUid: item.seriesUid ?? null, expected: item.remote ?? 0 },
      });
    } catch {
      throw new OpError("backend-unreachable");
    }
    if (!ok2xx(r) || !/^[A-Za-z0-9-]{1,64}$/.test(String(r.json.jobId))) {
      Object.assign(item, { state: "failed", reason: "retrieve-failed" });
      return;
    }
    let success;
    for (let failures = 0; ; ) {
      await sleep(POLL_MS);
      let s = null;
      try {
        s = await deps.backend("GET", `/api/dicom/qr/retrieve/${r.json.jobId}`);
      } catch {
        /* 下で数える */
      }
      if (s?.status === 404) throw new OpError("job-lost");
      if (ok2xx(s)) {
        failures = 0;
        item.now = (await stored(item)) ?? item.now;
        if (s.json.done === true) {
          success = s.json.success === true;
          break;
        }
      } else if (++failures >= POLL_FAILURES) {
        throw new OpError("backend-unreachable");
      }
    }
    let counted = await stored(item);
    if (!(success && item.remote !== null && counted !== null && counted >= item.remote)) {
      for (let same = 0, polls = 0; same < SETTLE_POLLS && polls < SETTLE_MAX_POLLS; polls++) {
        await sleep(POLL_MS);
        const next = await stored(item);
        same = next === counted ? same + 1 : 0;
        counted = next;
        item.now = next ?? item.now;
      }
    }
    item.now = counted;
    Object.assign(item, verdict({ success, remote: item.remote, before: item.before, now: counted, receiveAnonymize: job.receiveAnonymize }));
  }

  function outcomeOf(items) {
    if (items.every((i) => i.state === "complete")) return "done";
    if (items.every((i) => i.state === "failed")) return "failed";
    if (items.some((i) => i.state === "failed" || i.state === "incomplete")) return "incomplete";
    return "unverified";
  }

  const notStarted = (job) => job.items.forEach((i) => i.state === "waiting" && (i.state = "not-started"));

  async function run1(job, client, ae) {
    const t = retrieveConfirmText(client, ae.aeTitle, job.items, job);
    const answer = await deps.ask(
      { type: "warning", buttons: ["取り寄せる", "取り消す"], defaultId: 1, cancelId: 1, title: "外部 AI クライアントの操作の確認", message: t.message, detail: t.detail },
      { timeoutMs: CONFIRM_TIMEOUT_MS },
    );
    if (job.cancelRequested) return notStarted(job), finish(job, "cancelled");
    if (answer.response !== 0) return notStarted(job), finish(job, "declined");
    if (!(await receiving())) return notStarted(job), finish(job, "failed", "not-receiving");
    job.state = "running";
    for (const item of job.items) {
      if (job.cancelRequested) break;
      await retrieve(job, ae, item);
    }
    if (job.items.some((i) => i.state === "waiting")) return notStarted(job), finish(job, "cancelled");
    const state = outcomeOf(job.items);
    finish(job, state, state === "failed" ? "retrieve-failed" : undefined);
  }

  async function submit(client, handles) {
    const items = [];
    for (const h of [...new Set(handles)]) {
      const e = PACS_STUDY_RE.test(h) || PACS_SERIES_RE.test(h) ? found.get(h) : undefined;
      if (!e) return { ok: false, error: "unknown-handle:items" };
      items.push({ ...e, item: h, state: "waiting", before: null, now: null });
    }
    if (items.length === 0 || items.length > MAX_ITEMS) return { ok: false, error: "bad-arg:items" };
    if (new Set(items.map((i) => i.aeTitle)).size !== 1) return { ok: false, error: "mixed-destinations" };
    if (busy() || deps.otherBusy?.()) return { ok: false, error: "busy" };
    // 先に枠を取る（下の await の間に、別の依頼が通らないように）
    const job = { jobId: newId(), state: "awaiting-user", items };
    jobs.set(job.jobId, job);
    const refuse = (error, aeTitle) => {
      jobs.delete(job.jobId);
      return { ok: false, error, auditDestination: aeTitle };
    };
    let ae;
    try {
      ae = await deps.destinationByTitle(items[0].aeTitle);
      if (!ae) return refuse("unknown-destination");
      if (!(await receiving())) return refuse("not-receiving", ae.aeTitle);
      const anon = await get("/api/dicom/receive-anonymize");
      if (typeof anon.enabled !== "boolean") return refuse("backend-failed", ae.aeTitle);
      job.receiveAnonymize = anon.enabled;
      for (const i of items) {
        i.before = await stored(i);
        i.now = i.before;
      }
    } catch (e) {
      return refuse(e instanceof OpError ? e.code : "backend-unreachable", ae?.aeTitle);
    }
    job.finished = Promise.resolve()
      .then(() => run1(job, client, ae))
      .catch((e) => {
        const code = e instanceof OpError ? e.code : "internal";
        for (const i of job.items) if (i.state === "retrieving") Object.assign(i, { state: "unverified", reason: "count-unavailable" });
        notStarted(job);
        finish(job, "failed", code);
      })
      .then(() => {
        const outcome = job.error ? `${job.state}-${job.error}`.slice(0, 40) : job.state;
        // 増えた枚数。受信時の匿名化・追えなくなった件があるときは、分からないので書かない
        const unknown = job.receiveAnonymize || job.items.some((i) => i.reason === "count-unavailable");
        const count = unknown ? undefined : job.items.reduce((n, i) => n + Math.max(0, (i.now ?? 0) - (i.before ?? 0)), 0);
        deps.audit({ event: "pacs-retrieve", client, outcome, destination: ae.aeTitle, count, includePhi: false });
      });
    return { ok: true, data: view(job), auditDestination: ae.aeTitle };
  }

  const jobOf = (jobId) => (PACS_JOB_ID_RE.test(String(jobId)) ? jobs.get(jobId) : undefined);

  function status(jobId) {
    const job = jobOf(jobId);
    return job ? { ok: true, data: view(job) } : { ok: false, error: "job-not-found" };
  }

  /** まだ始めていない件を取りやめる。取り寄せ中の 1 件は最後まで進む。 */
  function cancel(jobId) {
    const job = jobOf(jobId);
    if (!job) return { ok: false, error: "job-not-found" };
    if (ACTIVE.has(job.state)) job.cancelRequested = true;
    return { ok: true, data: view(job) };
  }

  /** mcpBridge の口。 */
  async function run(kind, { client }, desc) {
    try {
      if (kind === "pacsFindStudies") return await findStudies(client, desc);
      if (kind === "pacsFindSeries") return await findSeries(client, desc.pacsStudy);
      if (kind === "pacsRetrieve") return await submit(client, desc.items);
      if (kind === "pacsStatus") return status(desc.jobId);
      if (kind === "pacsCancel") return cancel(desc.jobId);
      return { ok: false, error: "unknown-tool" };
    } catch (e) {
      return { ok: false, error: e instanceof OpError ? e.code : "backend-unreachable" };
    }
  }

  return { run, busy, whenFinished: (jobId) => jobs.get(jobId)?.finished };
}

module.exports = {
  createMcpPacs,
  matchKeysOf,
  verdict,
  retrieveConfirmText,
  onlyWildcards,
  UNSAFE_KEY_RE,
  PACS_STUDY_RE,
  PACS_SERIES_RE,
  PACS_JOB_ID_RE,
  MAX_STUDIES,
  MAX_ITEMS,
  QUERY_RATE,
  FIND_TIMEOUT_MS,
};
