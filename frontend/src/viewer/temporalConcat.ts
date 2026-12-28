/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 複数のシリーズを**時間方向（T 軸）に**つなぐ（開くときだけ。DB・ファイルは変えない）ための純関数。
 *
 * <p>時相ごとに別のシリーズで保存された画像（各シリーズが 1 時相で、同じ格子・同じ位置）を、1 本の
 * {@link SeriesLayout} の T 軸に並べる。Z 方向の連結（`virtualLayout.ts` の `concatLayouts`）とは別の判定で、
 * 「同じ場所を撮った複数の時刻」であることを確かめる（患者・FoR・向き・格子・各 Z の位置・C 軸の意味）。
 *
 * <p>C 軸（エコー・b 値）を持つシリーズは、C を各シリーズの中でそのまま持ち越す。C が時相をまたいで同じ意味か
 * （本数・種類・値）を確かめ、**取れない値は一致したことにせず断る**。
 */
import type { SeriesLayoutDto, TagDumpRow } from "../api";
import { gridMismatch, type GridMismatch } from "./filterLayers";
import { ALIGN_LIMITS } from "./stitchAutoAlign";
import { DEFAULT_AXES, type SeriesLayout } from "./seriesLayout";
import { checkStitchBasis, type StitchViolation } from "./volumeStitch";
import { positionsMm, type ConcatCell, type ConcatOpened, type ConcatPart } from "./virtualLayout";

export type TemporalViolation =
  | StitchViolation
  | "frameOfReference"
  | "gridMismatch"
  | "zMismatch"
  | "multiTime"
  | "noIpp"
  | "cCount"
  | "cKind"
  | "cValue"
  | "cUnknown";

const ORDER: TemporalViolation[] = [
  "tooFew", "patient", "frameOfReference", "orientation", "modality", "petReference", "multiTime", "noIpp",
  "gridMismatch", "zMismatch", "cCount", "cKind", "cValue", "cUnknown",
];

/** C ごとの値。取れなかった値は null（0 や補間で埋めない）。 */
export interface CAxisValue {
  /** Echo のとき EchoNumbers（0018,0086）。 */
  echoNumber: number | null;
  /** Echo のとき EchoTime（0018,0081）ms。無いことがある（無いものどうしは一致とみなす）。 */
  echoTime: number | null;
  /** Bvalue のとき DiffusionBValue（0018,9087）。 */
  bValue: number | null;
}

/** 時間連結に渡す 1 本。レイアウトの DTO は格子と各 Z の位置の突き合わせに使う。 */
export interface TemporalPart {
  part: ConcatPart;
  dto: SeriesLayoutDto;
  /** C ごとの値（長さ nC。nC=1 のときは省略可）。取得に失敗した C は要素が無い／null の項目。 */
  cValues?: Array<CAxisValue | null>;
}

const normTag = (t: string) => t.replace(/[\s(),]/g, "").toLowerCase();

/** タグ一覧（トップレベル）から、タグ番号（`00180086` 形式）の値の文字列を引く。無ければ null。 */
export function tagValue(rows: readonly TagDumpRow[], tag: string): string | null {
  const r = rows.find((x) => x.depth === 0 && normTag(x.tag) === tag);
  return r ? String(r.value).split("\\")[0].trim() : null;
}

const num = (s: string | null): number | null => {
  if (s === null || s === "") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};

/**
 * 心位相（%RR、Nominal Percentage of Cardiac Phase (0020,9241)）。Enhanced の画像では機能グループの中にあるので深さを問わない。
 * 値が 1 通りに決まらないもの（1 ファイルに複数の位相が入る）は null。装置独自の属性や記述の文字列からは読まない。
 */
export function cardiacPercent(rows: readonly TagDumpRow[]): number | null {
  const values = new Set(
    rows.filter((x) => normTag(x.tag) === "00209241").map((x) => num(String(x.value).split("\\")[0].trim())),
  );
  const [only] = values;
  return values.size === 1 ? only : null;
}

/** 先頭スライスのタグ一覧から C の値を読む。 */
export function cAxisValueFromTags(rows: readonly TagDumpRow[]): CAxisValue {
  return {
    echoNumber: num(tagValue(rows, "00180086")),
    echoTime: num(tagValue(rows, "00180081")),
    bValue: num(tagValue(rows, "00189087")),
  };
}

const sameValue = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(Math.abs(a), Math.abs(b)) + 1e-9;

function gridViolation(kind: GridMismatch["kind"]): TemporalViolation {
  if (kind === "missing") return "noIpp";
  if (kind === "orientation") return "orientation";
  return kind === "count" || kind === "position" ? "zMismatch" : "gridMismatch";
}

/** 2 本の IOP（行方向・列方向）の傾きの大きい方 [度]。IOP が無ければ null。 */
export function iopTiltDeg(a: readonly number[] | null | undefined, b: readonly number[] | null | undefined): number | null {
  if (!a || !b || a.length < 6 || b.length < 6) return null;
  const ang = (i: number) => {
    const u = [a[i], a[i + 1], a[i + 2]], w = [b[i], b[i + 1], b[i + 2]];
    const cx = u[1] * w[2] - u[2] * w[1], cy = u[2] * w[0] - u[0] * w[2], cz = u[0] * w[1] - u[1] * w[0];
    return Math.atan2(Math.hypot(cx, cy, cz), u[0] * w[0] + u[1] * w[1] + u[2] * w[2]);
  };
  return (Math.max(ang(0), ang(3)) * 180) / Math.PI;
}

/**
 * 時間方向に連結できるかの判定。違反した条件をすべて返す（黙って通さない）。
 * `parts` は選んだ順でよい（並びは判定に影響しない）。
 */
export function checkTemporal(
  items: readonly TemporalPart[],
  opts: { allowRegister?: boolean } = {},
): { ok: boolean; violations: TemporalViolation[]; needsRegistration: boolean } {
  const v = new Set<TemporalViolation>();
  const parts = items.map((x) => x.part);
  if (parts.length < 2) v.add("tooFew");
  const frames = parts.map((x) => x.frameOfReferenceUid);
  if (frames.some((f) => !f || f !== frames[0])) v.add("frameOfReference");

  const basis = checkStitchBasis(parts.map((x) => ({
    iop: x.iop,
    modality: x.modality,
    patientId: x.patientId,
    pet: x.pet,
    inplaneLongestMm: Math.hypot((x.columns - 1) * x.pixelSpacing[1], (x.rows - 1) * x.pixelSpacing[0]),
    inplaneFinestMm: Math.min(x.pixelSpacing[0], x.pixelSpacing[1]),
  })), opts.allowRegister ? { orientation: "resample" } : {});
  for (const k of basis.violations) if (k !== "tooFew") v.add(k);

  // 時相が 1 つのシリーズだけ（時相が複数のものを混ぜる連結は未対応）。
  if (parts.some((x) => x.layout.nT !== 1 || x.layout.stackAxis === "t")) v.add("multiTime");
  if (parts.some((x) => !positionsMm(x.layout))) v.add("noIpp");

  // 格子・各 Z の位置は、先頭を基準に突き合わせる（0.001 mm）。
  let tilted = false;
  if (items.length > 0) {
    for (let i = 1; i < items.length; i++) {
      const m = gridMismatch(items[0].dto, items[i].dto, { ignoreOrientation: opts.allowRegister });
      if (m) v.add(gridViolation(m.kind));
      if (opts.allowRegister) {
        // 向きの違いは、位置合わせの探索範囲（回転）以内なら許す（再サンプルして合わせる）。超えたら断る。
        const tilt = iopTiltDeg(items[0].dto.imageOrientationPatient, items[i].dto.imageOrientationPatient);
        if (tilt !== null && tilt > ALIGN_LIMITS.sameFrame.rotationDeg) v.add("orientation");
        else if (tilt !== null && tilt > 1e-4 * (180 / Math.PI)) tilted = true;
      }
    }
  }

  // C 軸
  if (parts.length > 0) {
    const n0 = parts[0].layout.nC;
    if (parts.some((x) => x.layout.nC !== n0)) {
      v.add("cCount");
    } else if (n0 > 1) {
      const kind = parts[0].layout.cDimension ?? null;
      if (parts.some((x) => (x.layout.cDimension ?? null) !== kind)) {
        v.add("cKind");
      } else if (kind !== "Echo" && kind !== "Bvalue") {
        v.add("cUnknown");
      } else {
        for (let c = 0; c < n0; c++) {
          const vals = items.map((x) => x.cValues?.[c] ?? null);
          const key = (x: CAxisValue | null) => (kind === "Echo" ? x?.echoNumber : x?.bValue) ?? null;
          if (vals.some((x) => key(x) === null)) {
            v.add("cUnknown");
            continue;
          }
          const k0 = key(vals[0]) as number;
          if (vals.some((x) => !sameValue(key(x) as number, k0))) v.add("cValue");
          if (kind === "Echo") {
            const t0 = vals[0]?.echoTime ?? null;
            // 片方にしか無い、または値が違う EchoTime は不一致（どちらにも無いものは一致）
            if (vals.some((x) => (x?.echoTime ?? null) === null !== (t0 === null) || (t0 !== null && !sameValue(x?.echoTime as number, t0)))) {
              v.add("cValue");
            }
          }
        }
      }
    }
  }
  // 3D で時相として開くときだけ、位置の情報（スライス枚数・位置・画像の大きさ・間隔）の違いを許し、
  // 先頭の時相の格子へ再サンプルして位置合わせする。患者・Frame of Reference・向き・チャンネルの違いは許さない。
  let needsRegistration = tilted && opts.allowRegister === true;
  if (opts.allowRegister && !v.has("frameOfReference") && !v.has("orientation") && !v.has("noIpp")) {
    for (const k of ["zMismatch", "gridMismatch"] as const) {
      if (v.delete(k)) needsRegistration = true;
    }
  }
  const violations = ORDER.filter((k) => v.has(k));
  return { ok: violations.length === 0, violations, needsRegistration: violations.length === 0 && needsRegistration };
}

/**
 * 判定を通った複数のシリーズを、`parts` の並びのまま T 軸に並べる（`parts[t]` が t 番目の時相）。
 * `zStack(c, t)` は t 番目のシリーズの c 番目の Z スタック。画素は読み替えない。
 */
export function concatTemporal(
  parts: readonly ConcatPart[],
  labels: readonly string[],
): { layout: SeriesLayout; cells: ConcatCell[] } {
  const p0 = parts[0].layout;
  const layout: SeriesLayout = {
    nZ: p0.nZ,
    nC: p0.nC,
    nT: parts.length,
    cDimension: p0.cDimension ?? null,
    tDimension: "Series",
    cLabels: p0.cLabels,
    tLabels: [...labels],
    zStack: (c, t) => parts[t]?.layout.zStack(c, 0) ?? [],
    hasImage: (c, t, z) => parts[t]?.layout.hasImage?.(c, 0, z) ?? true,
    axes: { z: p0.axes?.z ?? DEFAULT_AXES.z, c: p0.axes?.c ?? DEFAULT_AXES.c, t: { label: "T", kind: "temporal", dim: "Series" } },
    ippAt: p0.ippAt,
    normal: p0.normal ?? null,
    frameOfReferenceUid: p0.frameOfReferenceUid ?? null,
  };
  const cells: ConcatCell[] = parts.map((x, t) => ({ partIndex: t, study: x.study, series: x.series, z: 0 }));
  return { layout, cells };
}

// ---- 並び順（取得時刻 → シリーズ時刻 → シリーズ番号 → 選んだ順） ----

/** 並び順の判断に使う 1 本ぶんの値。取れなかったものは null / undefined。 */
export interface PhaseKey {
  cardiacPercent?: number | null;
  acquisitionDate?: string | null;
  acquisitionTime?: string | null;
  seriesDate?: string | null;
  seriesTime?: string | null;
  seriesNumber?: number | null;
}

export type PhaseOrderSource = "cardiac" | "acquisition" | "series" | "seriesNumber" | "picked";

/** DICOM の DA（YYYYMMDD）と TM（HHMMSS[.ffffff]、一部省略可）を秒にする。どちらかが取れなければ null。 */
export function dicomDateTimeSec(date: string | null | undefined, time: string | null | undefined): number | null {
  const d = (date ?? "").replace(/[^0-9]/g, "");
  const m = /^(\d{2})(\d{2})?(\d{2})?(\.\d+)?$/.exec((time ?? "").trim().replace(/:/g, ""));
  if (d.length !== 8 || !m) return null;
  const days = Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8))) / 86_400_000;
  if (!Number.isFinite(days)) return null;
  const sec = Number(m[1]) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + (m[4] ? Number(m[4]) : 0);
  return days * 86_400 + sec;
}

/**
 * 時相の並び順。次の出所のうち、**全シリーズで取れ、かつ全員が異なる値**の最初のものを使う:
 * 心位相（%RR）→ AcquisitionDate+Time → SeriesDate+Time → SeriesNumber → 選んだ順。
 * 日付の無い時刻は採らない（0 時をまたぐと順序を決められないため、日跨ぎを推測しない）。
 * 戻りの `order` は、時相の順に並べた入力の添字。
 */
export function orderPhases(keys: readonly PhaseKey[]): { order: number[]; source: PhaseOrderSource } {
  const picked = keys.map((_, i) => i);
  const sorted = (vals: Array<number | null>): number[] | null => {
    if (vals.some((x) => x === null)) return null;
    const v = vals as number[];
    if (new Set(v).size !== v.length) return null;
    return picked.slice().sort((a, b) => v[a] - v[b]);
  };
  const rr = sorted(keys.map((k) => k.cardiacPercent ?? null));
  if (rr) return { order: rr, source: "cardiac" };
  const acq = sorted(keys.map((k) => dicomDateTimeSec(k.acquisitionDate, k.acquisitionTime)));
  if (acq) return { order: acq, source: "acquisition" };
  const ser = sorted(keys.map((k) => dicomDateTimeSec(k.seriesDate, k.seriesTime)));
  if (ser) return { order: ser, source: "series" };
  const num = sorted(keys.map((k) => (typeof k.seriesNumber === "number" && Number.isFinite(k.seriesNumber) ? k.seriesNumber : null)));
  if (num) return { order: num, source: "seriesNumber" };
  return { order: picked, source: "picked" };
}

// ---- MPR・3D・Slicer は「表示中の時相の元シリーズ」をふつうのシリーズとして開く ----

/** 起動する窓に渡す時相の情報（見出しの表示と、開いたままの窓を読み直すかの判定に使う）。 */
export interface PhaseInfo {
  /** 0 始まり。 */
  index: number;
  total: number;
  /** 時相の名前（連結したシリーズ名）。 */
  label: string;
}

/** 時間連結の t 番目の時相の、元のスタディ・シリーズ。範囲外は null（黙って別の時相を開かない）。 */
export function phaseLaunchContext(
  opened: Pick<ConcatOpened, "parts" | "labels">,
  t: number,
): { study: ConcatOpened["parts"][number]["study"]; series: ConcatOpened["parts"][number]["series"]; phase: PhaseInfo } | null {
  const part = Number.isInteger(t) ? opened.parts[t] : undefined;
  if (!part) return null;
  return { study: part.study, series: part.series, phase: { index: t, total: opened.parts.length, label: opened.labels[t] ?? "" } };
}
