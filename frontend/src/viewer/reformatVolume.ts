/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 断面の向き切替が使うボリュームのキャッシュ（`reformat.ts` の供給元）。
 *
 * <p>構築は MPR・3D と同じ `buildMprVolume`（CT のガントリチルト補正・不等間隔／欠損の補間・重複検出が入っている）→
 * `resliceVolumeFromCache`。ここは**鍵（シリーズ・C・T）ごとの共有・参照カウント・取り消し・遅延破棄**だけを持つ。
 *
 * <p>🔴 構築は途中で止められない。呼び出し側は `isCancelled` を渡し、構築が終わったあとで取り消されていたら
 * 参照を手放す（古い結果が新しい表示を上書きしない）。構築自体は走り切ってキャッシュに残り、参照が 0 のまま
 * {@link IDLE_EVICT_MS} 経つと破棄される。
 */
import { cache } from "@cornerstonejs/core";
import type { SeriesLayoutDto } from "../api";
import { SliceDuplicatesError } from "./depthVolume";
import { buildMprVolume } from "./mpr";
import type { ResliceVolume } from "./reslice";
import { resliceVolumeFromCache } from "./slicer";
import { confirmVolumeMemory } from "./volumeMemoryGuard";
import {
  VolumeMemoryExceededError,
  getAppliedVolumeMaxMb,
  isCacheSizeExceeded,
  projectVolumeBytes,
} from "./volumeMemory";
import { nextVolumeSerial } from "./reformat";
import { VolumeRefusedError } from "./volumeSpacingGate";

/** 参照が無くなったボリュームを手放すまでの待ち。設計上の選択（向きを戻してすぐ戻す操作で作り直さない余裕）。 */
export const IDLE_EVICT_MS = 60_000;

export type ReformatBuildFailure = "memory" | "declined" | "duplicates" | "failed" | "cancelled" | "spacing";

export type ReformatVolumeResult =
  | { ok: true; vol: ResliceVolume; serial: number; metaSourceId: string }
  | { ok: false; reason: ReformatBuildFailure };

export interface ReformatVolumeRequest {
  /** キャッシュの鍵（シリーズ・C・T）。 */
  key: string;
  /** 空間順に並べる前の、実画像のある native imageId（ブランクを含めない）。 */
  imageIds: string[];
  modality: string | null;
  /** メモリ予測用。無ければ予測せず、読み込み後の二段目だけで守る。 */
  layoutDto: SeriesLayoutDto | null;
  /**
   * 利用者が操作した経路か。true なら予算超過で確認を出す。false（MCP など）は確認を出せないので、
   * **予算を超えるなら拒否**する。
   */
  interactive: boolean;
  t18n: (key: string, params?: Record<string, string>) => string;
}

/** テストで差し替える依存。 */
export interface ReformatVolumeDeps {
  build: typeof buildMprVolume;
  toReslice: (volumeId: string) => ResliceVolume | null;
  removeVolume: (volumeId: string) => void;
  confirm: typeof confirmVolumeMemory;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
}

const realDeps: ReformatVolumeDeps = {
  build: buildMprVolume,
  toReslice: resliceVolumeFromCache,
  removeVolume: (id) => {
    try {
      if (cache.getVolume(id)) cache.removeVolumeLoadObject(id);
    } catch {
      /* 既に無い */
    }
  },
  confirm: confirmVolumeMemory,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};
let deps: ReformatVolumeDeps = realDeps;

/** テスト用: 依存を差し替える（引数なしで戻す）。キャッシュも空にする。 */
export function __setReformatVolumeDeps(d?: Partial<ReformatVolumeDeps>): void {
  resetReformatVolumes();
  deps = d ? { ...realDeps, ...d } : realDeps;
}

interface Entry {
  vol: ResliceVolume;
  serial: number;
  volumeId: string;
  metaSourceId: string;
  refs: number;
  timer: unknown | null;
}

const entries = new Map<string, Entry>();
/** reset のたびに進める世代。構築の途中で reset されたら、遅れて終わった結果は登録せず捨てる。 */
let epoch = 0;
const inflight = new Map<string, Promise<ReformatVolumeResult>>();

const volumeIdOf = (key: string): string => `graphy-reformat-vol:${key}`;

function evict(key: string): void {
  const e = entries.get(key);
  if (!e) return;
  if (e.timer != null) deps.clearTimer(e.timer);
  entries.delete(key);
  deps.removeVolume(e.volumeId);
}

/** すべて破棄する（シリーズを閉じる・テスト）。参照中のものも捨てる。 */
export function resetReformatVolumes(): void {
  epoch++;
  for (const key of [...entries.keys()]) evict(key);
  inflight.clear();
}

/** キャッシュにあるボリュームの数（検査用）。 */
export const reformatVolumeCount = (): number => entries.size;

async function build(req: ReformatVolumeRequest): Promise<ReformatVolumeResult> {
  const sliceCount = req.imageIds.length;
  const myEpoch = epoch;
  // メモリの予測。利用者の操作なら超過で確認、そうでなければ超過は拒否（確認を出せない）。
  let enforceMaxBytes: number | undefined;
  if (req.interactive) {
    const d = await deps.confirm({
      layout: req.layoutDto,
      sliceCount,
      modality: req.modality,
      target: "mpr",
      t18n: req.t18n,
    });
    if (!d.proceed) return { ok: false, reason: "declined" };
    if (myEpoch !== epoch) return { ok: false, reason: "cancelled" };
    enforceMaxBytes = d.enforceMaxBytes;
  } else {
    const budgetMb = getAppliedVolumeMaxMb();
    const proj = req.layoutDto
      ? projectVolumeBytes({
          imageWidth: req.layoutDto.imageWidth,
          imageHeight: req.layoutDto.imageHeight,
          sliceCount,
          pixelFormat: req.layoutDto.pixelFormat,
          target: "mpr",
          modality: req.modality,
        })
      : null;
    if (proj && proj.mb > budgetMb) return { ok: false, reason: "memory" };
    // 予測できなかったときだけ、読み込み後に寸法が確定してから二段目で見る。
    enforceMaxBytes = proj ? undefined : budgetMb * 1024 * 1024;
  }

  const volumeId = volumeIdOf(req.key);
  try {
    const built = await deps.build(req.imageIds, req.modality, volumeId, { maxBytes: enforceMaxBytes, askSpacing: false });
    if (myEpoch !== epoch) {
      deps.removeVolume(volumeId);
      return { ok: false, reason: "cancelled" };
    }
    const vol = deps.toReslice(volumeId);
    if (!vol) {
      deps.removeVolume(volumeId);
      return { ok: false, reason: "failed" };
    }
    // メタデータの委譲元は、体積の並び（空間順）の先頭。チルト補正では元の入力の先頭。
    const metaSourceId = built.sortedImageIds?.[0] ?? req.imageIds[0];
    const e: Entry = { vol, serial: nextVolumeSerial(), volumeId, metaSourceId, refs: 0, timer: null };
    entries.set(req.key, e);
    return { ok: true, vol, serial: e.serial, metaSourceId };
  } catch (err) {
    deps.removeVolume(volumeId);
    if (err instanceof VolumeRefusedError && err.reason === "noSpacing") return { ok: false, reason: "spacing" };
    if (err instanceof SliceDuplicatesError) return { ok: false, reason: "duplicates" };
    if (err instanceof VolumeMemoryExceededError || isCacheSizeExceeded(err)) return { ok: false, reason: "memory" };
    // 原因の分からない失敗は、利用者には「作れませんでした」としか出ないので、診断のためコンソールに残す。
    console.warn("[reformat] volume build failed:", err instanceof Error ? `${err.message} @ ${(err.stack ?? "").split("\n").slice(1, 5).join(" / ")}` : String(err));
    return { ok: false, reason: "failed" };
  }
}

/**
 * ボリュームを借りる（無ければ作る。同じ鍵の構築は 1 本にまとめる）。成功したら参照を 1 つ持つので、
 * 使い終えたら必ず {@link releaseReformatVolume} を呼ぶ。`isCancelled()` が真なら参照を持たずに `cancelled` を返す。
 */
export async function acquireReformatVolume(
  req: ReformatVolumeRequest,
  isCancelled: () => boolean = () => false,
): Promise<ReformatVolumeResult> {
  const take = (e: Entry): ReformatVolumeResult => {
    if (isCancelled()) {
      scheduleEvict(req.key); // 作ったが誰も使わない
      return { ok: false, reason: "cancelled" };
    }
    e.refs++;
    if (e.timer != null) {
      deps.clearTimer(e.timer);
      e.timer = null;
    }
    return { ok: true, vol: e.vol, serial: e.serial, metaSourceId: e.metaSourceId };
  };

  const hit = entries.get(req.key);
  if (hit) return take(hit);

  let p = inflight.get(req.key);
  if (!p) {
    p = build(req).finally(() => {
      inflight.delete(req.key);
    });
    inflight.set(req.key, p);
  }
  const r = await p;
  if (!r.ok) return r;
  const e = entries.get(req.key);
  // 構築中に reset された（シリーズを閉じた）場合は無かったことにする。
  if (!e) return { ok: false, reason: "cancelled" };
  return take(e);
}

function scheduleEvict(key: string): void {
  const e = entries.get(key);
  if (!e || e.refs > 0 || e.timer != null) return;
  e.timer = deps.setTimer(() => {
    const cur = entries.get(key);
    if (cur && cur.refs === 0) evict(key);
  }, IDLE_EVICT_MS);
}

/** 借りたボリュームを返す。参照が 0 になったら {@link IDLE_EVICT_MS} 後に破棄する。 */
export function releaseReformatVolume(key: string): void {
  const e = entries.get(key);
  if (!e) return;
  if (e.refs > 0) e.refs--;
  scheduleEvict(key);
}

/** 鍵の組み立て（シリーズ・C・T）。 */
export const reformatVolumeKey = (seriesUid: string, c: number, t: number): string => `${seriesUid}|${c}|${t}`;
