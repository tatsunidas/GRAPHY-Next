/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 前回検査を並べるための処理（通信・画素の読み込み・位置合わせ）。画面は `viewer2d/PriorCompare.tsx`。
 *
 * 位置合わせは既存の剛体の処理（{@link ./regWorkerClient}）。今回を固定側（fixed）、前回を動く側（moving）にする。
 * 保存済みの使える記録があれば計算せずにそれを使い、利用者の記録は上書きしない。
 */
import { fetchSeries, fetchSeriesLayout, type Instance, type Series, type SeriesLayoutDto, type Study } from "../api";
import type { ViewerMode } from "./imageId";
import { seriesCenterFromDto } from "./crossPointRegistrySource";
import { rigidFromMatrix, type PriorEnd } from "./priorLink";
import { judgeAlignment, type AlignFailure } from "./priorQuality";
import { choosePriorSeries, type SeriesShape } from "./priorStudies";
import {
  findRecord,
  fingerprintFromLayout,
  removeRecord,
  upsertRecord,
  REGISTRATION_RECORD_VERSION,
  type RegistrationRecord,
  type SeriesRef,
} from "./registrationRecord";
import { loadRegistrations, saveRegistrations } from "./registrationPersistence";
import { registrationToTransform, type RegistrationResult } from "./regResult";
import { estimateRegVolume, loadRegVolume, NonUniformSliceSpacingError, REG_CONFIRM_BYTES } from "./regVolumeLoader";
import { composeTransforms, manualAdjustToTransform, ZERO_ADJUST, type LinearTransform, type Vec3 } from "./regTransform";
import { runRigidInWorker, toPayload } from "./regWorkerClient";
import { STANDARD_PARAMS } from "./regParams";

/** 探索範囲。位置合わせの処理が、座標系の違う組に使う既定と同じ値。判定のためにここで明示して渡す。 */
export const PRIOR_LIMITS = { translationMm: 200, rotationDeg: 45 };

function shapeOf(series: Series, dto: SeriesLayoutDto): SeriesShape {
  const o = dto.imageOrientationPatient;
  const z = dto.zSpatial ?? [];
  const normal: [number, number, number] | null = o
    ? [o[1] * o[5] - o[2] * o[4], o[2] * o[3] - o[0] * o[5], o[0] * o[4] - o[1] * o[3]]
    : null;
  let spacingMm: number | null = null;
  if (normal && z.length > 1) {
    const at = (i: number) => z[i].imagePositionPatient.reduce((s, v, k) => s + v * normal[k], 0);
    spacingMm = Math.abs(at(z.length - 1) - at(0)) / (z.length - 1);
  }
  return { series, normal, spacingMm, slices: z.length };
}

/** 前回検査の中から、今回のシリーズに対応するシリーズを選ぶ。無ければ null。 */
export async function pickPriorSeries(currentStudyUid: string, current: Series, prior: Study): Promise<Series | null> {
  const currentShape = shapeOf(current, await fetchSeriesLayout(currentStudyUid, current.seriesInstanceUid));
  const list = (await fetchSeries(prior.studyInstanceUid)).filter((s) => s.modality === current.modality);
  const shapes = await Promise.all(
    list.map(async (s) => {
      try {
        return shapeOf(s, await fetchSeriesLayout(prior.studyInstanceUid, s.seriesInstanceUid));
      } catch {
        return null; // 幾何を読めないシリーズは候補にしない
      }
    }),
  );
  return choosePriorSeries(currentShape, shapes.filter((s): s is SeriesShape => s !== null))?.series ?? null;
}

export interface AlignInput {
  readonly studyUid: string;
  readonly seriesUid: string;
  readonly instances: Instance[];
}

export type AlignFailureReason = AlignFailure | "notSpatial" | "spacing" | "error" | "declined";

export type AlignResult =
  | {
      readonly kind: "ok";
      readonly current: PriorEnd;
      readonly prior: PriorEnd;
      readonly transform: LinearTransform;
      readonly anchor: Vec3;
      /** 保存してあった記録を使った。 */
      readonly fromRecord: boolean;
      /** 今回、記録を足した（「位置合わせを外す」で消してよい）。 */
      readonly saved: { patientKey: string; fixed: SeriesRef; moving: SeriesRef } | null;
    }
  | { readonly kind: "failed"; readonly reason: AlignFailureReason; readonly detail?: string }
  | { readonly kind: "cancelled" };

export interface AlignHandle {
  readonly promise: Promise<AlignResult>;
  cancel(): void;
}

export function alignPrior(opts: {
  mode: ViewerMode;
  patientKey: string;
  current: AlignInput;
  prior: AlignInput;
  onProgress: (fraction: number) => void;
  /** 読み込みに使うメモリが大きいときの確認。 */
  confirmMemory: (megabytes: number) => boolean;
}): AlignHandle {
  const { mode, patientKey, current, prior, onProgress } = opts;
  let cancelled = false;
  let abortWorker: (() => void) | null = null;
  let stop: (() => void) | null = null;
  const aborted = new Promise<AlignResult>((resolve) => {
    stop = () => resolve({ kind: "cancelled" });
  });

  const work = async (): Promise<AlignResult> => {
    const [curDto, priDto] = await Promise.all([
      fetchSeriesLayout(current.studyUid, current.seriesUid),
      fetchSeriesLayout(prior.studyUid, prior.seriesUid),
    ]);
    const end = (x: AlignInput, dto: SeriesLayoutDto): PriorEnd => ({
      studyUid: x.studyUid,
      seriesUid: x.seriesUid,
      forUid: dto.frameOfReferenceUID ?? "",
    });
    const ref = (x: AlignInput, dto: SeriesLayoutDto): SeriesRef => ({
      studyInstanceUid: x.studyUid,
      seriesInstanceUid: x.seriesUid,
      c: 0,
      t: 0,
      fingerprint: fingerprintFromLayout(x.seriesUid, dto),
    });
    const fixedRef = ref(current, curDto);
    const movingRef = ref(prior, priDto);

    const stored = (await loadRegistrations(patientKey)).doc;
    const found = findRecord(stored, fixedRef, movingRef);
    if (found.status === "ok" && !found.record.registration?.dvf) {
      const curCenter = seriesCenterFromDto(curDto);
      const priCenter = seriesCenterFromDto(priDto);
      if (curCenter && priCenter) {
        const t = composeTransforms(
          registrationToTransform(found.record.registration),
          manualAdjustToTransform(found.record.adjust, priCenter),
        );
        if (t.kind === "linear") {
          return {
            kind: "ok",
            current: end(current, curDto),
            prior: end(prior, priDto),
            transform: t as LinearTransform,
            anchor: curCenter,
            fromRecord: true,
            saved: null,
          };
        }
      }
    }

    const [ec, ep] = await Promise.all(
      [current, prior].map((x) => estimateRegVolume(mode, x.studyUid, x.seriesUid, x.instances)),
    );
    if (!ec.spatial || !ep.spatial) return { kind: "failed", reason: "notSpatial" };
    // ピラミッドの分を上乗せする（手動の位置合わせと同じ見積り）。
    const total = (ec.bytes + ep.bytes) * 1.15;
    if (total > REG_CONFIRM_BYTES && !opts.confirmMemory(Math.round(total / 1024 / 1024))) {
      return { kind: "failed", reason: "declined" };
    }
    if (cancelled) return { kind: "cancelled" };

    const f = await loadRegVolume(mode, current.studyUid, current.seriesUid, current.instances, 0, 0, (n, all) =>
      onProgress((n / all) * 0.3),
    );
    if (cancelled) return { kind: "cancelled" };
    const m = await loadRegVolume(mode, prior.studyUid, prior.seriesUid, prior.instances, 0, 0, (n, all) =>
      onProgress(0.3 + (n / all) * 0.3),
    );
    if (cancelled) return { kind: "cancelled" };
    if (!f || !m) return { kind: "failed", reason: "notSpatial" };

    const p = STANDARD_PARAMS;
    // 画素の配列は Worker へ渡すと手元で使えなくなるので、判定に使う分は写しを渡す。
    const handle = runRigidInWorker(
      {
        fixed: toPayload({ ...f.volume, data: f.volume.data.slice() }, f.iop, f.sliceStep),
        moving: toPayload({ ...m.volume, data: m.volume.data.slice() }, m.iop, m.sliceStep),
        mode: "rigid",
        sameModality: true,
        // 別の日の撮影なので、座標系の UID が同じでも位置がそろっている前提は置かない。
        sameFrameOfReference: false,
        samplesPerIteration: p.samplesPerIteration,
        maxIterationsPerLevel: p.maxIterationsPerLevel,
        seed: p.seed,
        limits: PRIOR_LIMITS,
      },
      (msg) => onProgress(0.6 + msg.fraction * 0.4),
    );
    abortWorker = handle.abort;
    const done = await handle.promise;
    abortWorker = null;
    const quality = judgeAlignment(f.volume, m.volume, done, PRIOR_LIMITS);
    if (quality.failure) {
      return {
        kind: "failed",
        reason: quality.failure,
        detail: `overlap ${quality.overlap.toFixed(2)}, r ${quality.correlation.toFixed(2)}`,
      };
    }
    if (cancelled) return { kind: "cancelled" };

    const registration: RegistrationResult = {
      matrix: done.matrix,
      center: done.center,
      translationMm: done.translationMm,
      eulerDeg: done.eulerDeg,
      metric: done.metric,
      metricValue: done.metricValue,
      elapsedMs: done.elapsedMs,
      sameFrameOfReference: false,
      initialization: done.initialization,
      dvf: null,
      mode: "rigid",
      params: p,
    };
    // 使えなかった記録（指紋違い・非剛体）がある組は、利用者の記録を残すために足さない。
    let saved: { patientKey: string; fixed: SeriesRef; moving: SeriesRef } | null = null;
    if (found.status === "none") {
      const record: RegistrationRecord = {
        version: REGISTRATION_RECORD_VERSION,
        savedAt: new Date().toISOString(),
        fixed: fixedRef,
        moving: movingRef,
        registration,
        adjust: ZERO_ADJUST,
      };
      try {
        const latest = await loadRegistrations(patientKey);
        const version = await saveRegistrations(patientKey, upsertRecord(latest.doc, record), latest.version);
        if (version !== null) saved = { patientKey, fixed: fixedRef, moving: movingRef };
      } catch {
        /* 保存できなくても、この画面では同期できる */
      }
    }
    return {
      kind: "ok",
      current: end(current, curDto),
      prior: end(prior, priDto),
      transform: rigidFromMatrix(done.matrix, done.center),
      anchor: done.center,
      fromRecord: false,
      saved,
    };
  };

  const promise = Promise.race([
    work().catch((e: unknown): AlignResult => {
      if (cancelled) return { kind: "cancelled" };
      if (e instanceof NonUniformSliceSpacingError) return { kind: "failed", reason: "spacing" };
      return { kind: "failed", reason: "error", detail: e instanceof Error ? e.message : String(e) };
    }),
    aborted,
  ]);
  return {
    promise,
    cancel() {
      cancelled = true;
      abortWorker?.();
      stop?.();
    },
  };
}

/** この画面で足した記録を消す。 */
export async function forgetRecord(saved: { patientKey: string; fixed: SeriesRef; moving: SeriesRef }): Promise<void> {
  const latest = await loadRegistrations(saved.patientKey);
  await saveRegistrations(saved.patientKey, removeRecord(latest.doc, saved.fixed, saved.moving), latest.version);
}
