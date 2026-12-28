/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインの外部通信（`host.net`）・取り込み済みの照会（`host.findStudies`）・プラグイン全体の設定
 * （`host.loadSettings` / `host.saveSettings`）・秘密（`host.secrets`）。
 *
 * <p>プラグインの画面は CSP で外部に出られない。公開データを探して取るプラグインは、通信先を `plugin.json` の
 * `network.hosts` に宣言し（`permissions` に `"network"`）、本体に通信を代行させる。守りは backend と Electron main に
 * ある（ここは窓口）:
 * <ul>
 *   <li>宣言に無い通信先・https 以外・公開でないアドレスへは出ない（リダイレクト先も）。</li>
 *   <li>利用者が Electron main の確認ダイアログで通信先を許すまで通らない。</li>
 *   <li>秘密（API キー）は main が OS の保護領域に置き、値は返らない。宣言した相手にだけ本体が付ける。</li>
 *   <li>取得したものは、大きさとチェックサムを照合してから取り込む。取り込む前に本体が確認を出す。</li>
 * </ul>
 * デスクトップ版だけ。例外は投げず値で返す（`runBackendJob` と同じ流儀）。
 */
import { desktop } from "../desktopBridge";
import { HttpError, httpGet, httpSend } from "../http";
import { tOutsideReact as t } from "../i18n/i18n";
import { notifyDbChanged } from "./pluginCommonApi";
import type { PluginManifest } from "./pluginTypes";

/** 失敗。`error` は理由コード、`message` は利用者に見せてよい文（本体が断った理由など）。 */
export interface PluginNetFailure {
  ok: false;
  /** 利用者の取り消し（エラーとして表示しないこと）。 */
  cancelled?: boolean;
  /**
   * `desktop-only`・`network-not-declared`・`consent-denied`・`secret-not-set`・`invalid-request`・
   * `refused`（本体が断った。理由は `message`）・`not-found`・`failed`（取得・取り込みの失敗。理由は `message`）・`network`。
   */
  error: string;
  message?: string;
}

export interface PluginNetRequest {
  url: string;
  /** `Accept` 見出し（例 `application/json`）。 */
  accept?: string;
  /** `plugin.json` の `network.secrets` の名前。宣言した相手のホストへの要求にだけ、本体が値を付ける。 */
  secret?: string;
}

/** 検索・メタデータの応答。4xx・5xx も `ok: true` で返る（`status` を見ること）。本文は 4 MB まで。 */
export type PluginNetResponse =
  | { ok: true; status: number; contentType: string | null; body: string }
  | PluginNetFailure;

export interface PluginNetDownloadRequest {
  url: string;
  secret?: string;
  /** 期待する大きさ・チェックサム（16 進）。合わなければ失敗にして、取得したものを消す。 */
  expect?: { size?: number; sha256?: string; md5?: string };
}

export interface PluginNetProgress {
  receivedBytes: number;
  /** 分からなければ −1。 */
  totalBytes: number;
}

export interface PluginNetJobOptions {
  onProgress?: (p: PluginNetProgress) => void;
  /** 中止の合図。中止すると取得したものは消える。 */
  signal?: AbortSignal;
}

export type PluginNetDownloadOutcome =
  | {
      ok: true;
      /** 取り込み（`importDownload`）・破棄（`discardDownload`）に渡す札。端末のパスは返らない。 */
      downloadId: string;
      filename: string;
      /** 取得したものの種類。取り込めるのは `dicom` と `zip`。 */
      kind: "dicom" | "zip" | "other";
      bytes: number;
      sha256: string;
      md5: string;
    }
  | PluginNetFailure;

export type PluginNetImportOutcome =
  | {
      ok: true;
      imported: number;
      skipped: number;
      failed: number;
      errors: string[];
      /** 取り込んだ画像の検査（重複なし）。`host.findStudies` で後から有無を確かめられる。 */
      studyInstanceUIDs: string[];
      /** 取り込んだ画像のシリーズ（重複なし）。`host.findSeries` で後から有無と枚数を確かめられる。 */
      seriesInstanceUIDs: string[];
    }
  | PluginNetFailure;

/** `host.findStudies` の 1 件。患者情報は含まない。 */
export interface PluginStudyPresence {
  studyInstanceUID: string;
  present: boolean;
  series: number;
  instances: number;
}

/** `host.findSeries` の 1 件。患者情報は含まない。 */
export interface PluginSeriesPresence {
  seriesInstanceUID: string;
  present: boolean;
  instances: number;
}

export interface PluginSecretStatus {
  hasValue: boolean;
  /** false は「この起動中だけ保持」（OS の保護領域が使えない環境）。 */
  persisted: boolean;
}

interface JobStatus {
  jobId: string;
  state: "QUEUED" | "DOWNLOADING" | "DOWNLOADED" | "IMPORTING" | "DONE" | "FAILED" | "CANCELLED";
  receivedBytes: number;
  totalBytes: number;
  filename: string | null;
  kind: "dicom" | "zip" | "other" | null;
  sha256: string | null;
  md5: string | null;
  importResult: { imported: number; skipped: number; failed: number; errors: string[]; studyInstanceUids: string[]; seriesInstanceUids?: string[] } | null;
  error: string | null;
}

export const NETWORK_PERMISSION = "network";
const POLL_MS = 500;
/** 札は backend で 10 分有効。余裕を見て短めに使い回す。 */
const GRANT_REUSE_MS = 5 * 60 * 1000;
const grants = new Map<string, { grantId: string; until: number }>();

const base = (pluginId: string) => `/api/plugins/${encodeURIComponent(pluginId)}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function declared(m: PluginManifest): boolean {
  return (m.permissions ?? []).includes(NETWORK_PERMISSION) && (m.network?.hosts?.length ?? 0) > 0;
}

function failure(e: unknown): PluginNetFailure {
  if (e instanceof HttpError) {
    const code = typeof e.detail?.error === "string" ? e.detail.error : null;
    if (e.status === 501) return { ok: false, error: "desktop-only" };
    if (e.status === 404) return { ok: false, error: "not-found" };
    if (e.status === 403) return { ok: false, error: code ?? "refused" };
    if (e.status === 400) return { ok: false, error: "refused", message: code ?? e.message };
    return { ok: false, error: "network", message: e.message };
  }
  return { ok: false, error: "network", message: e instanceof Error ? e.message : String(e) };
}

/**
 * 通信先の同意がまだなら、Electron main の確認ダイアログを出してから 1 回だけやり直す。
 * 同意を書けるのは main だけ（ここから backend へ直接は書けない）。
 */
async function withConsent<T>(m: PluginManifest, fn: () => Promise<T>): Promise<T | PluginNetFailure> {
  if (!declared(m)) return { ok: false, error: "network-not-declared" };
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 403 || e.detail?.error !== "network-consent-required") return failure(e);
  }
  const d = desktop();
  if (!d?.pluginNetConsent) return { ok: false, error: "desktop-only" };
  const c = await d.pluginNetConsent(m.id);
  if (!c.ok) return c.canceled ? { ok: false, cancelled: true, error: "consent-denied" } : { ok: false, error: c.reason ?? "consent-denied" };
  try {
    return await fn();
  } catch (e) {
    return failure(e);
  }
}

/** 秘密を使う要求のための札。秘密を指定していなければ null。 */
async function grantFor(m: PluginManifest, secret: string | undefined): Promise<{ grantId: string | null } | PluginNetFailure> {
  if (secret === undefined) return { grantId: null };
  const key = `${m.id}\n${secret}`;
  const cached = grants.get(key);
  if (cached && cached.until > Date.now()) return { grantId: cached.grantId };
  const d = desktop();
  if (!d?.pluginNetGrant) return { ok: false, error: "desktop-only" };
  const g = await d.pluginNetGrant(m.id, secret);
  if (!g.ok || !g.grantId) return { ok: false, error: g.reason ?? "secret-not-set" };
  grants.set(key, { grantId: g.grantId, until: Date.now() + GRANT_REUSE_MS });
  return { grantId: g.grantId };
}

export async function netRequest(m: PluginManifest, req: PluginNetRequest): Promise<PluginNetResponse> {
  if (!req || typeof req.url !== "string") return { ok: false, error: "invalid-request" };
  if (!declared(m)) return { ok: false, error: "network-not-declared" };
  const g = await grantFor(m, req.secret);
  if ("ok" in g) return g;
  return withConsent(m, async () => {
    const r = await httpSend<{ status: number; contentType: string | null; body: string }>(`${base(m.id)}/net/request`, "POST", {
      url: req.url,
      ...(req.accept ? { accept: req.accept } : {}),
      ...(g.grantId ? { grantId: g.grantId } : {}),
    });
    return { ok: true as const, status: r.status, contentType: r.contentType ?? null, body: r.body ?? "" };
  });
}

async function cancelJob(pluginId: string, jobId: string): Promise<void> {
  try {
    await httpSend(`${base(pluginId)}/net/downloads/${encodeURIComponent(jobId)}`, "DELETE");
  } catch {
    // 済んでいる・もう無い
  }
}

/** ジョブが `until` のどれかになるまで待つ。中止の合図が来たら backend に中止を頼む。 */
async function pollJob(pluginId: string, jobId: string, until: JobStatus["state"][], opts: PluginNetJobOptions): Promise<JobStatus | PluginNetFailure> {
  let asked = false;
  for (;;) {
    if (opts.signal?.aborted && !asked) {
      asked = true;
      await cancelJob(pluginId, jobId);
    }
    let st: JobStatus;
    try {
      st = await httpGet<JobStatus>(`${base(pluginId)}/net/downloads/${encodeURIComponent(jobId)}`);
    } catch (e) {
      return failure(e);
    }
    opts.onProgress?.({ receivedBytes: st.receivedBytes, totalBytes: st.totalBytes });
    if (st.state === "CANCELLED") return { ok: false, cancelled: true, error: "cancelled" };
    if (st.state === "FAILED") return { ok: false, error: "failed", message: st.error ?? undefined };
    if (until.includes(st.state)) return st;
    await sleep(POLL_MS);
  }
}

export async function netDownload(m: PluginManifest, req: PluginNetDownloadRequest, opts: PluginNetJobOptions = {}): Promise<PluginNetDownloadOutcome> {
  if (!req || typeof req.url !== "string") return { ok: false, error: "invalid-request" };
  if (!declared(m)) return { ok: false, error: "network-not-declared" };
  const g = await grantFor(m, req.secret);
  if ("ok" in g) return g;
  const started = await withConsent(m, () =>
    httpSend<JobStatus>(`${base(m.id)}/net/downloads`, "POST", {
      url: req.url,
      ...(g.grantId ? { grantId: g.grantId } : {}),
      ...(req.expect ? { expect: req.expect } : {}),
    }),
  );
  if ("ok" in started) return started;
  const st = await pollJob(m.id, started.jobId, ["DOWNLOADED"], opts);
  if ("ok" in st) return st;
  return {
    ok: true,
    downloadId: st.jobId,
    filename: st.filename ?? "download",
    kind: st.kind ?? "other",
    bytes: st.receivedBytes,
    sha256: st.sha256 ?? "",
    md5: st.md5 ?? "",
  };
}

export interface NetImportConfirmLines {
  pluginName: string;
  filename: string;
  bytes: number;
  /** プラグインが付けた名前（データセット名など）。本体は「プラグインによる表示」と断って出す。 */
  label: string | null;
}
export type NetImportConfirmFn = (lines: NetImportConfirmLines) => Promise<boolean>;
let importConfirmImpl: NetImportConfirmFn = showImportDialog;

/** テスト用: 取り込みの確認ダイアログの代わりを入れる。 */
export function __setNetImportConfirm(fn: NetImportConfirmFn | null): void {
  importConfirmImpl = fn ?? showImportDialog;
}

/** テスト用: 使い回している札を捨てる。 */
export function __resetNetGrants(): void {
  grants.clear();
}

/**
 * 取得したもの（DICOM・ZIP）を保管庫へ取り込む。**取り込む前に本体が確認を出す**（プラグインからは消せない）。
 * 済んだら（成功・失敗・取り消しのどれでも）取得したものは消える。
 */
export async function netImportDownload(
  m: PluginManifest,
  downloadId: string,
  req: { label?: string } = {},
  opts: PluginNetJobOptions = {},
): Promise<PluginNetImportOutcome> {
  if (typeof downloadId !== "string" || downloadId === "") return { ok: false, error: "invalid-request" };
  if (!declared(m)) return { ok: false, error: "network-not-declared" };
  let st: JobStatus;
  try {
    st = await httpGet<JobStatus>(`${base(m.id)}/net/downloads/${encodeURIComponent(downloadId)}`);
  } catch (e) {
    return failure(e);
  }
  if (st.state !== "DOWNLOADED" || (st.kind !== "dicom" && st.kind !== "zip")) {
    return { ok: false, error: "refused", message: t("pluginNet.import.notImportable") };
  }
  const label = typeof req.label === "string" && req.label.trim() !== "" ? req.label.trim().slice(0, 120) : null;
  const agreed = await importConfirmImpl({ pluginName: m.name, filename: st.filename ?? "download", bytes: st.receivedBytes, label });
  if (!agreed) {
    await cancelJob(m.id, downloadId);
    return { ok: false, cancelled: true, error: "cancelled" };
  }
  try {
    await httpSend(`${base(m.id)}/net/downloads/${encodeURIComponent(downloadId)}/import`, "POST", {});
  } catch (e) {
    return failure(e);
  }
  const done = await pollJob(m.id, downloadId, ["DONE"], { signal: opts.signal });
  if ("ok" in done) return done;
  const r = done.importResult;
  if (!r) return { ok: false, error: "failed" };
  const uids = r.studyInstanceUids ?? [];
  if (r.imported > 0) notifyDbChanged(m.id, { studyUids: uids });
  return { ok: true, imported: r.imported, skipped: r.skipped, failed: r.failed, errors: r.errors ?? [], studyInstanceUIDs: uids, seriesInstanceUIDs: r.seriesInstanceUids ?? [] };
}

/** 取得したものを、取り込まずに消す。 */
export async function netDiscardDownload(m: PluginManifest, downloadId: string): Promise<void> {
  if (typeof downloadId !== "string" || downloadId === "") return;
  await cancelJob(m.id, downloadId);
}

const UID_RE = /^[0-9.]{1,64}$/;
export const MAX_FIND_STUDIES = 500;

/**
 * 検査が保管庫に取り込み済みかを、Study Instance UID で照会する。返すのは有無と件数だけ（患者情報は返さない）。
 * 形の正しくない UID・多すぎる要求・デスクトップ版以外では空配列。
 */
export async function findStudies(pluginId: string, req: { studyInstanceUIDs: string[] }): Promise<PluginStudyPresence[]> {
  const uids = req?.studyInstanceUIDs;
  if (!Array.isArray(uids) || uids.length === 0 || uids.length > MAX_FIND_STUDIES) return [];
  if (!uids.every((u) => typeof u === "string" && UID_RE.test(u))) return [];
  try {
    const r = await httpSend<{ studies: PluginStudyPresence[] }>(`${base(pluginId)}/studies/lookup`, "POST", { studyInstanceUIDs: uids });
    return r.studies ?? [];
  } catch {
    return [];
  }
}

/**
 * シリーズが保管庫に取り込み済みかを、Series Instance UID で照会する。返すのは有無と枚数だけ（患者情報は返さない）。
 * 形の正しくない UID・多すぎる要求・デスクトップ版以外では空配列。
 */
export async function findSeries(pluginId: string, req: { seriesInstanceUIDs: string[] }): Promise<PluginSeriesPresence[]> {
  const uids = req?.seriesInstanceUIDs;
  if (!Array.isArray(uids) || uids.length === 0 || uids.length > MAX_FIND_STUDIES) return [];
  if (!uids.every((u) => typeof u === "string" && UID_RE.test(u))) return [];
  try {
    const r = await httpSend<{ series: PluginSeriesPresence[] }>(`${base(pluginId)}/series/lookup`, "POST", { seriesInstanceUIDs: uids });
    return r.series ?? [];
  } catch {
    return [];
  }
}

/** プラグイン全体の設定（患者に紐づかない JSON オブジェクト 1 つ。64 KB まで）。秘密は入れないこと。 */
export async function getPluginSettings(pluginId: string): Promise<Record<string, unknown>> {
  try {
    return (await httpGet<Record<string, unknown>>(`${base(pluginId)}/settings`)) ?? {};
  } catch {
    return {};
  }
}

export async function setPluginSettings(pluginId: string, value: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "settings-must-be-object" };
  try {
    await httpSend(`${base(pluginId)}/settings`, "PUT", value);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof HttpError && typeof e.detail?.error === "string" ? e.detail.error : "write-failed" };
  }
}

export async function setPluginSecret(pluginId: string, name: string, value: string): Promise<{ ok: boolean; persisted: boolean; error?: string }> {
  const d = desktop();
  if (!d?.pluginSecretSet) return { ok: false, persisted: false, error: "desktop-only" };
  const r = await d.pluginSecretSet(pluginId, name, value);
  grants.delete(`${pluginId}\n${name}`);
  return { ok: r.ok, persisted: r.persisted === true, ...(r.ok ? {} : { error: r.reason ?? "failed" }) };
}

export async function pluginSecretStatus(pluginId: string, name: string): Promise<PluginSecretStatus> {
  const d = desktop();
  if (!d?.pluginSecretStatus) return { hasValue: false, persisted: false };
  const r = await d.pluginSecretStatus(pluginId, name);
  return { hasValue: r.hasValue === true, persisted: r.persisted === true };
}

export async function deletePluginSecret(pluginId: string, name: string): Promise<boolean> {
  const d = desktop();
  if (!d?.pluginSecretClear) return false;
  grants.delete(`${pluginId}\n${name}`);
  return (await d.pluginSecretClear(pluginId, name)) === true;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 取り込みの前の本体の確認ダイアログ（DOM。メイン画面・2D ビューアのどちらでも出せるよう React に載せない）。 */
function showImportDialog(lines: NetImportConfirmLines): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.setAttribute("data-testid", "plugin-net-import-consent");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    Object.assign(overlay.style, {
      position: "fixed", inset: "0", zIndex: "100000", background: "rgba(10,20,30,0.45)",
      display: "flex", alignItems: "center", justifyContent: "center",
    } as Partial<CSSStyleDeclaration>);
    const box = document.createElement("div");
    Object.assign(box.style, {
      background: "#fff", color: "#223", borderRadius: "10px", padding: "18px 20px", width: "min(520px, 92vw)",
      boxShadow: "0 10px 40px rgba(0,0,0,0.3)", fontSize: "13px", lineHeight: "1.6",
    } as Partial<CSSStyleDeclaration>);
    const h = document.createElement("div");
    h.textContent = t("pluginNet.import.title");
    Object.assign(h.style, { fontSize: "15px", fontWeight: "700", marginBottom: "10px" });
    box.appendChild(h);
    const row = (label: string, value: string) => {
      const d = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = `${label}: `;
      d.append(b, document.createTextNode(value));
      Object.assign(d.style, { overflowWrap: "anywhere" });
      box.appendChild(d);
    };
    row(t("pluginNet.import.plugin"), lines.pluginName);
    if (lines.label) row(t("pluginNet.import.label"), lines.label);
    row(t("pluginNet.import.file"), `${lines.filename}（${formatBytes(lines.bytes)}）`);
    const note = document.createElement("div");
    note.textContent = t("pluginNet.import.note");
    Object.assign(note.style, { color: "#667", fontSize: "12px", margin: "10px 0 12px" });
    box.appendChild(note);
    const bar = document.createElement("div");
    Object.assign(bar.style, { display: "flex", justifyContent: "flex-end", gap: "8px" });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = t("common.cancel");
    cancel.setAttribute("data-testid", "plugin-net-import-consent-cancel");
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = t("pluginNet.import.ok");
    ok.setAttribute("data-testid", "plugin-net-import-consent-ok");
    for (const [btn, primary] of [[cancel, false], [ok, true]] as const) {
      Object.assign(btn.style, {
        padding: "6px 14px", borderRadius: "6px", cursor: "pointer", fontSize: "13px",
        border: primary ? "1px solid #0b5cad" : "1px solid #cdd5de",
        background: primary ? "#0b5cad" : "#f4f7fa", color: primary ? "#fff" : "#334",
      } as Partial<CSSStyleDeclaration>);
    }
    bar.append(cancel, ok);
    box.appendChild(bar);
    overlay.appendChild(box);
    const done = (v: boolean) => {
      overlay.remove();
      window.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        done(false);
      }
    };
    cancel.addEventListener("click", () => done(false));
    ok.addEventListener("click", () => done(true));
    window.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    cancel.focus();
  });
}
