/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 院内の推論サーバー（`host.inference`）。設計: `fw/inference-server-design.md`。
 *
 * <p>プラグインが渡せるのは登録済みサーバーの ID とシリーズの参照だけ。画像は本体が匿名化して、main の窓の同意のあとに
 * 1 回だけ送る。結果は本体が検査し、外れたら返さない。保存は既存の口（SEG・Parametric Map・派生・GSPS）を使う。
 */
import { useSyncExternalStore, type ReactNode } from "react";
import { apiBase } from "../apiBase";
import { desktop } from "../desktopBridge";
import { HttpError, httpSend } from "../http";
import { tOutsideReact as t } from "../i18n/i18n";
import { InferenceReportDialog } from "../inference/InferenceReportDialog";
import { checkReport, shapesToAnnotations, type CheckedReport } from "../inference/inferenceResults";
import { openProbability } from "../inference/probabilityStore";
import { REMOTE_COMPUTE_PERMISSION } from "./pluginComputeApi";
import { showIfBlocked } from "./pluginModelCheck";
import type {
  PluginExportGrid,
  PluginInferenceApi,
  PluginInferenceFailure,
  PluginInferenceOutcome,
  PluginInferenceReport,
  PluginInferenceResult,
  PluginManifest,
} from "./pluginTypes";

interface Created {
  requestId: string;
}

interface Opened extends Omit<Extract<Awaited<ReturnType<PluginInferenceApi["open"]>>, { ok: true }>, "ok"> {
  sliceSopUids: Array<string | null>;
}

interface RawOutcome {
  changed: boolean;
  foreground: number;
  results: Array<{ id: string; kind: PluginInferenceResult["kind"]; dtype: string; labels: PluginInferenceResult["labels"] }>;
  serverJson: string;
  model: string;
  version: string;
}

/** セッションごとの格子と元画像の対応（点・箱を図形にするために使う）。閉じたら消す。 */
const sessions = new Map<string, { pluginId: string; seriesUid: string; grid: PluginExportGrid; sops: Array<string | null> }>();

export function describeInferenceError(code: string): string {
  const key = `inference.err.${code}`;
  const msg = t(key);
  return msg === key ? t("inference.err.other", { code }) : msg;
}

function failure(code: string): PluginInferenceFailure {
  return { ok: false, error: code, message: describeInferenceError(code) };
}

function errorCode(e: unknown): string {
  if (e instanceof HttpError) {
    const code = e.detail?.error;
    return typeof code === "string" ? code : `http-${e.status}`;
  }
  return "request-failed";
}

const base = (m: PluginManifest) => `/api/plugins/${encodeURIComponent(m.id)}/inference/sessions`;
const at = (m: PluginManifest, sessionId: string) => `${base(m)}/${encodeURIComponent(sessionId)}`;

async function fetchData(m: PluginManifest, sessionId: string, r: RawOutcome["results"][number]): Promise<PluginInferenceResult> {
  const res = await fetch(`${apiBase()}${at(m, sessionId)}/results/${encodeURIComponent(r.id)}`);
  if (!res.ok) throw new HttpError("result", res.status);
  const buf = await res.arrayBuffer();
  const data = r.dtype === "float32" ? new Float32Array(buf) : new Uint8Array(buf);
  return { kind: r.kind, data, labels: r.labels };
}

async function outcome(m: PluginManifest, sessionId: string, path: string, body: unknown): Promise<PluginInferenceOutcome> {
  const s = sessions.get(sessionId);
  if (!s || s.pluginId !== m.id) return failure("unknown-session");
  try {
    const r = await httpSend<RawOutcome>(`${at(m, sessionId)}/${path}`, "POST", body);
    const results = await Promise.all(r.results.map((x) => fetchData(m, sessionId, x)));
    const n = s.grid.dims[0] * s.grid.dims[1] * s.grid.dims[2];
    if (results.some((x) => x.data.length !== n)) return failure("bad-grid");
    return { ok: true, changed: r.changed, foreground: r.foreground, results, serverJson: r.serverJson, model: r.model, version: r.version };
  } catch (e) {
    return failure(errorCode(e));
  }
}

export function pluginInferenceApi(m: PluginManifest): PluginInferenceApi {
  const permitted = () => (m.permissions ?? []).includes(REMOTE_COMPUTE_PERMISSION);
  return {
    async servers() {
      if (!permitted()) return failure("permission-denied");
      try {
        return { ok: true, servers: await httpSend<Array<{ id: string; label: string; kind: string }>>("/api/inference/servers", "GET") };
      } catch (e) {
        return failure(errorCode(e));
      }
    },

    async open(opts) {
      if (!permitted()) return failure("permission-denied");
      const d = desktop();
      if (!d?.computeConfirm) return failure("desktop-only");
      try {
        const created = await httpSend<Created>(base(m), "POST", {
          serverId: opts?.serverId,
          studyUid: opts?.series?.studyUid,
          seriesUid: opts?.series?.seriesUid,
          ...(opts?.model ? { model: opts.model } : {}),
        });
        const consent = await d.computeConfirm(created.requestId);
        if (!consent.ok) return failure(consent.error);
        if (!consent.approved) return { ...failure("canceled"), cancelled: true };
        const o = await httpSend<Opened>(`${at(m, created.requestId)}/open`, "POST", {});
        const { sliceSopUids, ...rest } = o;
        sessions.set(o.sessionId, { pluginId: m.id, seriesUid: opts.series.seriesUid, grid: o.grid, sops: sliceSopUids });
        return { ok: true, ...rest };
      } catch (e) {
        showIfBlocked(m, e);
        return failure(errorCode(e));
      }
    },

    addPoint: (sessionId, p) => outcome(m, sessionId, "point", { lps: p?.lps, include: p?.include !== false }),
    addBox: (sessionId, b) => outcome(m, sessionId, "box", { fromLps: b?.fromLps, toLps: b?.toLps, include: b?.include !== false }),
    async infer(sessionId, r) {
      const o = await outcome(m, sessionId, "infer", { model: r?.model, params: r?.params, output: r?.output, labels: r?.labels });
      // 確率の結果は、本体のしきい値の画面にも出す（受け取った値の写しを持つので、プラグインが書き換えても変わらない）
      const s = sessions.get(sessionId);
      const prob = o.ok ? o.results.find((x) => x.kind === "probability") : undefined;
      if (o.ok && s && prob && prob.data instanceof Float32Array) {
        openProbability({
          seriesUid: s.seriesUid, grid: s.grid, data: prob.data.slice(), model: o.model, version: o.version,
          name: typeof r.resultName === "string" ? r.resultName.slice(0, 40) : undefined,
          initial: r.threshold,
        });
      }
      return o;
    },

    toAnnotations(sessionId, shapes) {
      const s = sessions.get(sessionId);
      if (!s || s.pluginId !== m.id) return failure("unknown-session");
      const r = shapesToAnnotations(s.grid, s.sops, shapes);
      return r.ok ? { ok: true, items: r.value } : failure(r.error);
    },

    async close(sessionId) {
      const s = sessions.get(sessionId);
      if (!s || s.pluginId !== m.id) return;
      sessions.delete(sessionId);
      try {
        await httpSend(at(m, sessionId), "DELETE");
      } catch {
        /* backend 側は期限でも閉じる */
      }
    },

    showReport(report: PluginInferenceReport) {
      const r = checkReport(report);
      if (!r.ok) return failure(r.error);
      openReport({ report: r.value, pluginName: m.name, model: String(report.model ?? "").slice(0, 256) });
      return { ok: true };
    },
  };
}

// ── 数値・分類・文章を見せる窓の置き場（pluginSaveGridConfirm と同じ流儀）──

export interface PendingReport {
  report: CheckedReport;
  pluginName: string;
  model: string;
}

let current: PendingReport | null = null;
const waiting: PendingReport[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const peek = () => current;

function openReport(p: PendingReport): void {
  if (current) {
    waiting.push(p);
    return;
  }
  current = p;
  emit();
}

function closeReport(): void {
  current = waiting.shift() ?? null;
  emit();
}

export function InferenceReportHost(): ReactNode {
  const p = useSyncExternalStore(subscribe, peek, peek);
  return p ? <InferenceReportDialog {...p} onClose={closeReport} /> : null;
}
