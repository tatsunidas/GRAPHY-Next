/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// プラグインの読み込み（両モード共通）。
// 起動時に GET /api/plugins でマニフェストを取得し、クリック時に UI バンドルを
// 動的 import して activate(host) を呼ぶ。設計: fw/plugin-architecture.md。
import { fetchLedger } from "../aireview/api";
import { EffectViolation, guardHost, type ToolEffect } from "./hostEffects";
import { importMicroscopyVolume } from "./pluginMicroscopyApi";
import { exportNiftiSeries, importNiftiVolume, releaseNifti } from "./pluginNiftiApi";
import { runComputeJob, computeStatus, releaseComputeRuntime } from "./pluginComputeApi";
import { pluginInferenceApi } from "./pluginInferenceApi";
import { pluginFindingsApi } from "./pluginFindingsApi";
import { checkPluginModel } from "./pluginModelCheck";
import { pickSeries } from "./pluginSeriesPickApi";
import { computePluginGamma, listPluginRtDoses, loadPluginRtDose } from "./pluginRtDoseApi";
import { measurePluginRoiTable } from "./pluginRoiTableApi";
import { appMode, savePluginAnnotationState, savePluginVolumeSeries } from "./pluginSaveGridApi";
import type { ResliceDeps } from "./pluginResliceApi";
import { getPluginGeometry, measurePluginGeometry, proposePluginGeometry, subscribePluginGeometry, withdrawPluginGeometry, type GeometryDeps } from "./pluginGeometryApi";
import { compareRoiValues } from "../viewer/roiCompare";
import { runComputeBatch, listComputeJobs, attachComputeBatch } from "./pluginComputeBatchApi";
import { callPluginService, listPluginServices, type PluginCallDeps } from "./pluginCallCore";
import { confirmPluginCall } from "./pluginCallConfirm";
import { getPluginToolHostSeed } from "./pluginToolHost";
import { tOutsideReact } from "../i18n/i18n";
import { useEffect, useState } from "react";
import { httpGet, httpSend } from "../http";
import { apiBase } from "../apiBase";
import { log } from "../log";
import type { PluginHost, PluginHostSeed, PluginManifest, PluginCategory, PluginModule, PluginSurface, Viewer2DPluginHost } from "./pluginTypes";
import { DEMO_MODULES, MOCK_ENABLED, MOCK_MANIFESTS } from "./mockPlugins";
import { requestAiGeneration, type AiGenerationOptions } from "./pluginAiApi";
import { renderPdf } from "./pluginPdfApi";
import { pickDirectory, saveFileAs, saveJobArtifact, saveJobArtifactTo, writeToDirectory } from "./pluginFileApi";
import { createPluginCache } from "./pluginCacheApi";
import { countPluginUsage } from "../settings/usageFeatures";
import { ensureLocal, storageStatus } from "./pluginStorageApi";
import {
  deletePluginSecret, findSeries, findStudies, getPluginSettings, netDiscardDownload, netDownload, netImportDownload, netRequest,
  pluginSecretStatus, setPluginSecret, setPluginSettings,
} from "./pluginNetApi";
import { readTags } from "./pluginTagsApi";
import { listVideos, notifyDbChanged, pickFiles, runBackendJob, searchPatients } from "./pluginCommonApi";
import {
  importDicomFiles,
  importVideoAsDicom,
  probeVideo,
  readVideoFrameValues,
  requestBatchConsent,
  requestVideoImportConsent,
  saveDerivedVideo,
} from "./pluginVideoApi";

let manifestsCache: Promise<PluginManifest[]> | null = null;

/** 起動時に一度だけ /api/plugins を取得し以後キャッシュ（両モード共通）。 */
export function loadPluginManifests(): Promise<PluginManifest[]> {
  if (!manifestsCache) manifestsCache = fetchManifests();
  return manifestsCache;
}

async function fetchManifests(): Promise<PluginManifest[]> {
  try {
    const list = await httpGet<PluginManifest[]>("/api/plugins");
    return Array.isArray(list) ? list : [];
  } catch (e) {
    // backend 未実装 or 到達不可。デモが有効ならフォールバック表示。
    log.warn("plugins: /api/plugins unavailable", e);
    return MOCK_ENABLED ? MOCK_MANIFESTS : [];
  }
}

const moduleCache = new Map<string, Promise<PluginModule>>();

function resolveModule(m: PluginManifest): Promise<PluginModule> {
  const cached = moduleCache.get(m.id);
  if (cached) return cached;
  // 🔴 失敗した promise をキャッシュに残さない。残すと、原因が解消したあとも
  // 同じ拒否済み promise を返し続け、**画面を再読込するまで永久に起動できない**
  // （CSP で import が落ちた 2026-08-24 の調査で、症状が居座る理由がこれだった）。
  const p = importModule(m).catch((e) => {
    moduleCache.delete(m.id);
    throw e;
  });
  moduleCache.set(m.id, p);
  return p;
}

async function importModule(m: PluginManifest): Promise<PluginModule> {
  const url = m.frontend?.bundleUrl ?? "";
  if (!url) {
    // bundleUrl 未指定 = デモ用インラインモジュール。
    const demo = DEMO_MODULES[m.id];
    if (demo) return demo;
    throw new Error(`plugin '${m.id}': frontend.bundleUrl が未指定です`);
  }
  const abs = /^https?:\/\//.test(url) ? url : `${apiBase()}${url}`;
  // 🔴 ここが落ちるとブラウザは "Failed to fetch dynamically imported module" としか言わず、
  // HTTP ステータスもサーバ側の理由も出ない。実際に 2 度（CSP の script-src / backend の CORS が
  // Origin: file:// を 403）ここで詰まっているので、次に同じ画面を見る人向けに手掛かりを足す。
  // 切り分けの型は fw/security.md §CORS。
  const mod = await import(/* @vite-ignore */ abs).catch((e) => {
    const why =
      "UI バンドルを読み込めませんでした。CSP(script-src) か backend の CORS(Origin) で" +
      "止められている可能性があります。詳細: fw/security.md §CORS";
    throw new Error(`plugin '${m.id}': ${why} [${abs}] ${e instanceof Error ? e.message : String(e)}`);
  });
  const resolved = (mod.default ?? mod) as PluginModule;
  if (typeof resolved.activate !== "function") {
    throw new Error(`plugin '${m.id}': activate() を公開していません`);
  }
  return resolved;
}

/** H80: プラグイン間の呼び出しの依存。相手の実装は `services` を取り出し、effect を強制し、更なる呼び出しは連鎖つきで渡す。 */
const callDeps: PluginCallDeps = {
  manifests: loadPluginManifests,
  async load(target, spec, chain) {
    const mod = await resolveModule(target);
    const fns = mod.services;
    if (!fns || typeof fns !== "object" || !Object.prototype.hasOwnProperty.call(fns, spec.name) || typeof fns[spec.name] !== "function") return null;
    const fn = fns[spec.name];
    // ホストの素は 2D 窓が登録したもの（AI ツールと同じ）。無ければ読み込まない
    const makeSeed = getPluginToolHostSeed();
    if (!makeSeed) return null;
    const seed = makeSeed(target);
    const guard = guardHost(withHostApis(target, seed, chain), spec.effect);
    return async (args) => {
      let out: unknown;
      let err: unknown;
      try {
        out = await fn(args, guard.host);
      } catch (e) {
        err = e;
      }
      const v = guard.violated();
      if (v) {
        log.warn("plugin service exceeded its declared effect", target.id, spec.name, spec.effect, v);
        throw new EffectViolation(v, spec.effect);
      }
      if (err) throw err;
      return out;
    };
  },
  confirm: confirmPluginCall,
  modelLedger: fetchLedger,
  audit: (e) => {
    void httpSend("/api/plugins/call-audit", "POST", e).catch((err) => log.warn("plugin call audit failed", err));
  },
  message: (code, vars) => tOutsideReact(`pluginCall.err.${code}`, vars),
};

function resliceApi(m: PluginManifest, host: Pick<Viewer2DPluginHost, "loadVolume" | "getTargets">): Pick<Viewer2DPluginHost, "reslice" | "saveReslice" | "openReslice"> {
  const deps: ResliceDeps = {
    load: (ref, onProgress) => host.loadVolume(ref, onProgress),
    isOpen: (seriesUid) => host.getTargets().some((t) => t.seriesUid === seriesUid),
    mode: appMode,
  };
  return {
    // 計算の本体（画像の読み込みの部品を引き込む）は、使うときに読み込む
    reslice: async (spec, onProgress) => (await import("./pluginResliceApi")).reslicePluginVolume(deps, spec, onProgress),
    saveReslice: async (request) => (await import("./pluginResliceApi")).savePluginReslice(
      deps, (body) => savePluginVolumeSeries(m, body, ["DERIVED", "SECONDARY", "RESLICE"]), request),
    openReslice: async (spec) => (await import("./pluginOpenResliceApi")).openResliceFromPlugin(m.name, host.getTargets, spec),
  };
}

type GeometryMembers = "getGeometryObjects" | "proposeGeometryObjects" | "withdrawGeometryProposals" | "subscribeGeometryObjects" | "measureGeometry";

function geometryApi(m: PluginManifest, host: Pick<Viewer2DPluginHost, "estimateVolume" | "getTargets">): Pick<Viewer2DPluginHost, GeometryMembers> {
  // 保存と画像の部品は、使うときに読み込む
  const deps = async (): Promise<GeometryDeps> => {
    const store = await import("../viewer/roiSaveStore");
    const { metaData } = await import("@cornerstonejs/core");
    return {
      openSeries: () => host.getTargets(),
      hasPatientSpace: async (seriesUid) => {
        try {
          return (await host.estimateVolume({ seriesUid }))?.spatial === true;
        } catch {
          return false;
        }
      },
      frameOfReference: (imageId) =>
        (metaData.get("imagePlaneModule", imageId) as { frameOfReferenceUID?: string } | undefined)?.frameOfReferenceUID || null,
      load: store.loadRoisCached,
      read: store.getGeometryForSeries,
      write: store.setGeometryForSeries,
      newId: () => crypto.randomUUID(),
      now: () => new Date().toISOString(),
    };
  };
  return {
    getGeometryObjects: async (filter) => getPluginGeometry(await deps(), filter),
    proposeGeometryObjects: async (reference, objects) => proposePluginGeometry(m, await deps(), reference, objects),
    withdrawGeometryProposals: async (ids) => withdrawPluginGeometry(m, await deps(), ids),
    subscribeGeometryObjects: (listener) => {
      let off: (() => void) | undefined;
      let stopped = false;
      const local = subscribePluginGeometry(listener);
      void import("../viewer/roiSaveStore").then((s) => {
        if (!stopped) off = s.subscribeRoiSave(() => listener());
      });
      return () => {
        stopped = true;
        local();
        off?.();
      };
    },
    measureGeometry: measurePluginGeometry,
  };
}

/**
 * マニフェストに紐づくホスト API を注入する。
 *
 * <p>`ai` / `file` を各画面の `makeHost` に書かせない理由: **どちらもマニフェスト
 * （＝権限宣言）と結び付いていなければ意味が無い**。呼び出し側に組み立てさせると、
 * マニフェストの渡し忘れが権限チェックの素通りになる。ここで一度だけ束ねる。
 */
function withHostApis(m: PluginManifest, host: PluginHostSeed, chain: string[] = [m.id]): PluginHost {
  // seed はユニオンなので、展開結果を TS が 1 つの枝へ絞れない。足しているのは
  // 欠けている 2 プロパティだけなので、ここだけ明示的に据える。
  return {
    ...host,
    // H50: 本体の REST の基点（ViewerTarget.apiBase と同じ）
    apiBase: apiBase(),
    ai: {
      generate: (req: Omit<AiGenerationOptions, "manifest">) =>
        requestAiGeneration({ ...req, manifest: m }),
    },
    renderPdf,
    listRtDoses: listPluginRtDoses,
    loadRtDose: loadPluginRtDose,
    computeGamma: computePluginGamma,
    compareRoiValues,
    // 読み込みは画面ごとの loadVolume をそのまま使う
    measureRoisAcrossSeries: (request, onProgress) => measurePluginRoiTable((ref) => host.loadVolume(ref), request, onProgress),
    // 保存の出所（id・名前・版）はマニフェストから本体が入れる
    saveVolumeSeries: (request) => savePluginVolumeSeries(m, request),
    saveAnnotationState: (request) => savePluginAnnotationState(m, request),
    // 断面の計算と保存は、体積を読める画面（2D ビューア）だけ
    ...("loadVolume" in host && "getTargets" in host ? resliceApi(m, host) : {}),
    ...("estimateVolume" in host && "getTargets" in host ? geometryApi(m, host) : {}),
    // H80: 他のプラグインのサービス。呼び出し元の id と連鎖はここで固定する（プラグインに名乗らせない）
    plugins: {
      listServices: (filter) => listPluginServices(callDeps, m, filter),
      callService: (pluginId, service, args, opts) => callPluginService(callDeps, m, chain, pluginId, service, args, opts),
    },
    file: { saveAs: saveFileAs, pickFiles, saveJobArtifact, pickDirectory, saveJobArtifactTo, writeToDirectory },
    inference: pluginInferenceApi(m),
    models: { check: (model) => checkPluginModel(m, model) },
    findings: pluginFindingsApi(m),
    // H59: 外部の計算機。要求・同意・ジョブはマニフェストの id に固定する（権限もそこで見る）
    compute: {
      runJob: (opts, jobOpts) => runComputeJob(m, opts, jobOpts),
      // H61: 状態と解放（解放の確認は本体が出す）
      status: () => computeStatus(m),
      releaseRuntime: (endpointId, opts) => releaseComputeRuntime(m, endpointId, opts),
      // 一括（同意は全組で 1 回）。見守りは本体の台帳が持つので、画面を閉じても計算は続く
      runBatch: (opts, bopts) => runComputeBatch(m, opts, bopts),
      listJobs: (opts) => listComputeJobs(m, opts),
      attach: (batchId, bopts) => attachComputeBatch(m, batchId, bopts),
    },
    // H45: ジョブの投入先はマニフェストの id に固定する（他のプラグインの JAR は走らせられない）
    runBackendJob: (payload, opts) => runBackendJob(m.id, payload, opts),
    // H62: 手元への確保。呼び出しはマニフェストの id に固定する
    storage: {
      ensureLocal: (req, opts) => ensureLocal(m.id, req, opts),
      status: () => storageStatus(m.id),
    },
    // H69: 消えてもよい派生データの置き場。呼び出しはマニフェストの id に固定する
    cache: createPluginCache(m.id),
    db: {
      searchPatients,
      listVideos,
      importDicomFiles: (req) => importDicomFiles(m.id, req),
      notifyChanged: (detail) => notifyDbChanged(m.id, detail),
      // H72: 本体が描くシリーズ選択の窓。返すのは UID だけ（権限は要らない）
      pickSeries: (opts) => pickSeries(opts),
    },
    findStudies: (req) => findStudies(m.id, req),
    findSeries: (req) => findSeries(m.id, req),
    readTags: (query) => readTags(query),
    // 外部の公開データの検索と取得。通信先はマニフェストの宣言（backend が検査した network）に固定する
    net: {
      request: (req) => netRequest(m, req),
      download: (req, opts) => netDownload(m, req, opts),
      importDownload: (downloadId, req, opts) => netImportDownload(m, downloadId, req, opts),
      discardDownload: (downloadId) => netDiscardDownload(m, downloadId),
    },
    loadSettings: () => getPluginSettings(m.id),
    saveSettings: (value) => setPluginSettings(m.id, value),
    // 秘密の値は Electron main の外へ出ない（読み戻す口は無い）
    secrets: {
      set: (name, value) => setPluginSecret(m.id, name, value),
      has: (name) => pluginSecretStatus(m.id, name),
      delete: (name) => deletePluginSecret(m.id, name),
    },
    // H68: 出所（id・名前）はマニフェストから本体が入れる。一時フォルダもその id のものだけ
    microscopy: {
      importVolume: (req, opts) => importMicroscopyVolume({ id: m.id, name: m.name }, req, opts),
    },
    // H78・H79（仮）: 出所（id・名前）はマニフェストから本体が入れる。一時フォルダもその id のものだけ
    nifti: {
      exportSeries: (req) => exportNiftiSeries(m.id, req),
      release: (path) => releaseNifti(m.id, path),
      importVolume: (req, opts) => importNiftiVolume({ id: m.id, name: m.name }, req, opts),
    },
    // H47〜H49: 出所（id・名前）はマニフェストから本体が入れる。プラグインに名乗らせない
    video: {
      probe: (path) => probeVideo(m.id, path),
      requestImportConsent: (req) => requestVideoImportConsent({ id: m.id, name: m.name }, req),
      importAsDicom: (req, opts) => importVideoAsDicom(m.id, req, opts),
      readFrameValues: (sop) => readVideoFrameValues(m.id, sop),
      saveDerivedVideo: (req, opts) => saveDerivedVideo({ id: m.id, name: m.name }, req, opts),
      requestBatchConsent: (req) => requestBatchConsent({ id: m.id, name: m.name }, req),
    },
  } as PluginHost;
}

/** メニュー項目クリック時: UI バンドルを動的 import して activate(host) を呼ぶ。 */
export async function launchPlugin(m: PluginManifest, host: PluginHostSeed): Promise<void> {
  countPluginUsage(m.id);
  const mod = await resolveModule(m);
  await mod.activate(withHostApis(m, host));
}

/**
 * AI ツールの実装を取り出して、ホスト API を束ねた形で返す。無ければ null。`activate` は呼ばない。
 * ホストの素（surface など）は 2D 窓の `setPluginToolHostSeed` で登録されたものを使う。
 */
export async function loadPluginAiTool(
  m: PluginManifest,
  tool: string,
  makeSeed: (m: PluginManifest) => PluginHostSeed,
  effect: ToolEffect,
): Promise<((args: Record<string, unknown>) => unknown) | null> {
  const mod = await resolveModule(m);
  const fns = mod.aiTools;
  if (!fns || typeof fns !== "object" || !Object.prototype.hasOwnProperty.call(fns, tool) || typeof fns[tool] !== "function") return null;
  const fn = fns[tool];
  // 🔴 宣言した effect を超える host 呼び出しは止める。プラグインが例外を握りつぶしても、触れた記録で失敗にする。
  const guard = guardHost(withHostApis(m, makeSeed(m)), effect);
  return async (args) => {
    let out: unknown;
    let err: unknown;
    try {
      out = await fn(args, guard.host);
    } catch (e) {
      err = e;
    }
    const v = guard.violated();
    if (v) {
      log.warn("plugin ai-tool exceeded its declared effect", m.id, tool, effect, v);
      throw new EffectViolation(v, effect);
    }
    if (err) throw err;
    return out;
  };
}

/** backend 面の実行: POST /api/plugins/{id}/run。 */
export const runPluginBackend = (id: string, payload?: unknown): Promise<unknown> =>
  httpSend<unknown>(`/api/plugins/${encodeURIComponent(id)}/run`, "POST", payload);

/** 指定サーフェスに寄与するマニフェスト一覧（起動時取得をキャッシュ）。 */
export function usePluginManifests(surface: PluginSurface): PluginManifest[] {
  const [list, setList] = useState<PluginManifest[]>([]);
  useEffect(() => {
    let alive = true;
    loadPluginManifests().then((all) => {
      if (!alive) return;
      setList(all.filter((m) => m.frontend?.contributes?.includes(surface)));
    });
    return () => {
      alive = false;
    };
  }, [surface]);
  return list;
}

/** メニューへ流し込むための中立な項目形（両メニューバーが label/onClick を利用）。 */
export interface PluginMenuItem {
  id: string;
  label: string;
  onClick: () => void;
  category?: PluginCategory;
}

/**
 * サーフェスのプラグインをメニュー項目に変換する。
 * makeHost はクリック対象マニフェストからその画面のホスト（コンテキスト）を組み立てる。
 */
export function usePluginMenu(
  surface: PluginSurface,
  makeHost: (m: PluginManifest) => PluginHostSeed,
): PluginMenuItem[] {
  const manifests = usePluginManifests(surface);
  return manifests.map((m) => ({
    id: m.id,
    label: m.name,
    category: m.category,
    onClick: () => {
      launchPlugin(m, makeHost(m)).catch((e) => log.error("plugin launch failed", m.id, e));
    },
  }));
}
