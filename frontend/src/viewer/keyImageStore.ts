/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * キー画像（レポートの Key Object）の、2D ビューア側の窓口。
 *
 * <p>保存先は**スタディの下書きレポートの `keyImages`**（別の保存先は作らない）。ビューアの操作は
 * 「下書きを読む → 1 件足す／外す → `PUT` で全置換」。下書きが無く、確定済みも無いスタディでは
 * 下書きを作る。**確定済みしか無いスタディでは書かない**（レポート編集画面は下書き優先で開くので、
 * 勝手に下書きを作ると確定済みの代わりに下書きが開いてしまう）。
 *
 * <p>フレーム番号は DICOM 流の **1 始まり**で保存し、単一フレームは null（`frameOfImageId` は 0 始まり）。
 * ⚠ 確定時の `KeyObjectWriter` はフレームを書き出さない（SOP 単位）ので、マルチフレームの KO は SOP 1 件になる。
 */
import {
  getReport,
  listReportsByStudy,
  updateReport,
  type ReportKeyImageInput,
} from "../api";
import { createReportWithAuthor, resolveDefaultReportType } from "../report/reportDefaults";
import { tOutsideReact } from "../i18n/i18n";

export interface KeyImageEntry {
  sopInstanceUid: string;
  seriesInstanceUid: string;
  /** 1 始まり。null は単一フレーム（または SOP 全体）。 */
  frameNumber: number | null;
  label?: string | null;
  annotation?: string | null;
}

/** 表示中の画像の参照。`frame0` は `frameOfImageId` の値（0 始まり・単一は null）。 */
export interface KeyImageRef {
  sopInstanceUid: string;
  seriesInstanceUid: string;
  frame0: number | null;
  /** 通知用。インスタンスが引けないときは null。 */
  instanceNumber: number | null;
  label: string;
}

/** 登録済みの 1 件が、この画像（SOP＋0 始まりフレーム）を指すか。フレームを持たない側は SOP だけで一致する。 */
export function entryMatches(e: KeyImageEntry, sop: string, frame0: number | null): boolean {
  if (e.sopInstanceUid !== sop) return false;
  if (e.frameNumber == null || frame0 == null) return true;
  return e.frameNumber === frame0 + 1;
}

export function isKey(list: readonly KeyImageEntry[], sop: string, frame0: number | null): boolean {
  return list.some((e) => entryMatches(e, sop, frame0));
}

/** 登録（冪等）。すでに登録済みなら同じ並びを返す。 */
export function addKey(list: readonly KeyImageEntry[], ref: KeyImageRef): KeyImageEntry[] {
  if (isKey(list, ref.sopInstanceUid, ref.frame0)) return [...list];
  return [
    ...list,
    {
      sopInstanceUid: ref.sopInstanceUid,
      seriesInstanceUid: ref.seriesInstanceUid,
      frameNumber: ref.frame0 == null ? null : ref.frame0 + 1,
      label: ref.label,
      annotation: "",
    },
  ];
}

/** 解除（冪等）。 */
export function removeKey(list: readonly KeyImageEntry[], sop: string, frame0: number | null): KeyImageEntry[] {
  return list.filter((e) => !entryMatches(e, sop, frame0));
}

/**
 * 表示スタックの中でキー画像に当たる位置（昇順）。
 * `sopFrameOf` は imageId から (SOP, 0 始まりフレーム) を引く関数（画面側が渡す＝この層は cornerstone を知らない）。
 */
export function keyIndices(
  list: readonly KeyImageEntry[],
  stack: readonly string[],
  sopFrameOf: (imageId: string) => { sop: string; frame0: number | null } | null,
): number[] {
  const out: number[] = [];
  stack.forEach((id, i) => {
    const sf = sopFrameOf(id);
    if (sf && isKey(list, sf.sop, sf.frame0)) out.push(i);
  });
  return out;
}

/** 現在位置の前（-1）・次（+1）のキー画像の位置。端・0 件は null（折り返さない）。 */
export function neighborIndex(indices: readonly number[], current: number, dir: 1 | -1): number | null {
  if (dir === 1) {
    const hit = indices.find((i) => i > current);
    return hit === undefined ? null : hit;
  }
  for (let k = indices.length - 1; k >= 0; k--) if (indices[k] < current) return indices[k];
  return null;
}

/** スタディのシリーズを `seriesNumber` の順に並べた UID（番号の無いものは最後。同順位は元の並びを保つ）。 */
export function orderSeriesUids(series: ReadonlyArray<{ seriesInstanceUid: string; seriesNumber: number | null }>): string[] {
  return series
    .map((s, i) => ({ uid: s.seriesInstanceUid, n: s.seriesNumber ?? Number.POSITIVE_INFINITY, i }))
    .sort((a, b) => (a.n === b.n ? a.i - b.i : a.n < b.n ? -1 : 1))
    .map((x) => x.uid);
}

/**
 * 現在のシリーズの次（1）・前（-1）で、キー画像を持つ最初のシリーズ。キー画像の無いシリーズは飛ばす。
 * 端・現在のシリーズが一覧に無いときは null（折り返さない）。`entries` は 1 スタディの分だけ渡す。
 */
export function nextKeySeries(
  entries: readonly KeyImageEntry[],
  seriesOrder: readonly string[],
  currentSeriesUid: string,
  dir: 1 | -1,
): string | null {
  const at = seriesOrder.indexOf(currentSeriesUid);
  if (at < 0) return null;
  const has = new Set(entries.map((e) => e.seriesInstanceUid));
  for (let i = at + dir; i >= 0 && i < seriesOrder.length; i += dir) {
    if (has.has(seriesOrder[i])) return seriesOrder[i];
  }
  return null;
}

/**
 * シリーズの中のキー画像のうち、進む向きの入口（次なら先頭・前なら末尾）。
 * 順は `instanceNumber`（無いものは最後）→ フレーム。そのシリーズに無ければ null。
 */
export function pickKeyInSeries(
  entries: readonly KeyImageEntry[],
  seriesUid: string,
  instanceNumberBySop: ReadonlyMap<string, number | null>,
  dir: 1 | -1,
): KeyImageEntry | null {
  const own = entries
    .filter((e) => e.seriesInstanceUid === seriesUid)
    .map((e, i) => ({ e, n: instanceNumberBySop.get(e.sopInstanceUid) ?? Number.POSITIVE_INFINITY, f: e.frameNumber ?? 0, i }))
    .sort((a, b) => (a.n !== b.n ? (a.n < b.n ? -1 : 1) : a.f !== b.f ? a.f - b.f : a.i - b.i));
  if (own.length === 0) return null;
  return (dir === 1 ? own[0] : own[own.length - 1]).e;
}

// ── スタディ単位の写しと通知 ─────────────────────────────────────

const cache = new Map<string, KeyImageEntry[]>();
const listeners = new Map<string, Set<() => void>>();

export function getCachedKeyImages(studyUid: string): KeyImageEntry[] {
  return cache.get(studyUid) ?? [];
}

function setCache(studyUid: string, list: KeyImageEntry[]): void {
  cache.set(studyUid, list);
  for (const l of [...(listeners.get(studyUid) ?? [])]) {
    try {
      l();
    } catch {
      /* 1 つの購読が失敗しても他へ配る */
    }
  }
}

export function subscribeKeyImages(studyUid: string, l: () => void): () => void {
  let set = listeners.get(studyUid);
  if (!set) listeners.set(studyUid, (set = new Set()));
  set.add(l);
  return () => {
    set?.delete(l);
  };
}

const toEntry = (k: {
  sopInstanceUid: string;
  seriesInstanceUid: string;
  frameNumber: number | null;
  label: string | null;
  annotation: string | null;
}): KeyImageEntry => ({
  sopInstanceUid: k.sopInstanceUid,
  seriesInstanceUid: k.seriesInstanceUid,
  frameNumber: k.frameNumber,
  label: k.label,
  annotation: k.annotation,
});

/**
 * サーバーから読み直して写しを更新する。下書きがあればその `keyImages`、無ければ確定済みレポートの
 * `keyImages`（★ と移動のためだけ。読み取り専用）。失敗しても写しは変えない（黙って空にしない）。
 */
export async function loadKeyImages(studyUid: string): Promise<KeyImageEntry[]> {
  const summaries = await listReportsByStudy(studyUid);
  const draft = summaries.find((s) => s.status === "DRAFT");
  let list: KeyImageEntry[];
  if (draft) {
    list = (await getReport(draft.id)).keyImages.map(toEntry);
  } else {
    list = [];
    for (const s of summaries) {
      for (const k of (await getReport(s.id)).keyImages.map(toEntry)) {
        if (!list.some((e) => e.sopInstanceUid === k.sopInstanceUid && e.frameNumber === k.frameNumber)) list.push(k);
      }
    }
  }
  setCache(studyUid, list);
  return list;
}

/** 読み直しを予約するだけの入口（失敗は無視。レポート編集画面を閉じたあとなどに使う）。 */
export function refreshKeyImages(studyUid: string): void {
  void loadKeyImages(studyUid).catch(() => undefined);
}

export type ToggleResult =
  | { kind: "added"; count: number }
  | { kind: "removed"; count: number }
  | { kind: "final-only" }
  | { kind: "error"; message: string };

const EDITOR_NAME_KEY = "graphy.report.editorName";

function editorName(): string | undefined {
  try {
    return localStorage.getItem(EDITOR_NAME_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * 表示中の画像のキー画像登録を切り替える（登録済みなら解除）。
 * 確定済みレポートしか無いスタディでは何も書かず `final-only` を返す。
 */
export async function toggleKeyImage(
  study: { studyInstanceUid: string; patientId: string },
  ref: KeyImageRef,
): Promise<ToggleResult> {
  try {
    const summaries = await listReportsByStudy(study.studyInstanceUid);
    const draft = summaries.find((s) => s.status === "DRAFT");
    if (!draft && summaries.length > 0) return { kind: "final-only" };
    const detail = draft
      ? await getReport(draft.id)
      : await createReportWithAuthor({
          patientId: study.patientId,
          studyInstanceUid: study.studyInstanceUid,
          bodyMarkdown: tOutsideReact("report.body.placeholder"),
          reportType: await resolveDefaultReportType(),
        });
    const current = detail.keyImages.map(toEntry);
    const had = isKey(current, ref.sopInstanceUid, ref.frame0);
    const next = had ? removeKey(current, ref.sopInstanceUid, ref.frame0) : addKey(current, ref);
    const input: ReportKeyImageInput[] = next.map((e, i) => ({
      sopInstanceUid: e.sopInstanceUid,
      seriesInstanceUid: e.seriesInstanceUid,
      frameNumber: e.frameNumber,
      label: e.label ?? null,
      annotation: e.annotation ?? "",
      sortOrder: i,
    }));
    const updated = await updateReport(detail.id, { keyImages: input, editedBy: editorName() });
    setCache(study.studyInstanceUid, updated.keyImages.map(toEntry));
    return { kind: had ? "removed" : "added", count: updated.keyImages.length };
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
