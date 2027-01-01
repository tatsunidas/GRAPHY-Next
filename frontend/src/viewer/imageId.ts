/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { metaData } from "@cornerstonejs/core";
import { apiBase } from "../apiBase";

export type ViewerMode = "standalone" | "web";

/**
 * SOP インスタンスから Cornerstone3D の imageId を組み立てる。
 * - standalone: backend の Part-10 配信を wadouri で読む（`/api/instances/{sop}/file`）。
 * - web: backend(BFF) が PACS の WADO-RS から取得した Part-10 を wadouri で読む
 *   （`/api/studies/{study}/series/{series}/instances/{sop}/file`）。ピクセル経路も BFF 一本
 *   （fw/dicom-data-layer.md §5）＝同一オリジンで CORS 不要。WADO-RS は study/series/sop を要するため
 *   web は study/series が必須。
 */
export function imageIdForInstance(
  mode: ViewerMode,
  sopUid: string,
  studyUid?: string,
  seriesUid?: string,
): string {
  if (mode === "standalone") {
    return `wadouri:${apiBase()}/api/instances/${encodeURIComponent(sopUid)}/file`;
  }
  // web
  if (!studyUid || !seriesUid) {
    throw new Error("web mode の imageId には studyUid/seriesUid が必要です");
  }
  return `wadouri:${apiBase()}/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(
    seriesUid,
  )}/instances/${encodeURIComponent(sopUid)}/file`;
}

/**
 * マルチフレーム（Siemens モザイクの 1 タイル、または DICOM SEG/Enhanced の 1 フレーム）の imageId。
 * backend が {@code .../frames/{frame}/file} でフレームを単一フレーム DICOM として返す。
 * - standalone: {@code /api/instances/{sop}/frames/{frame}/file}。
 * - web: {@code /api/studies/{study}/series/{series}/instances/{sop}/frames/{frame}/file}
 *   （{@link WebDicomDataService#retrieveInstance} で取得した Part-10 からフレーム抽出、BFF 一本）。
 * <p>モザイクは standalone のみ（web の {@link SeriesLayoutAssembler} はモザイクをデモザイクしない）。
 * DICOM SEG は両モードとも frame>=0 を返す。
 */
export function imageIdForFrame(
  mode: ViewerMode,
  sopUid: string,
  frame: number,
  studyUid?: string,
  seriesUid?: string,
): string {
  if (frame < 0) {
    return imageIdForInstance(mode, sopUid, studyUid, seriesUid);
  }
  if (mode === "standalone") {
    return `wadouri:${apiBase()}/api/instances/${encodeURIComponent(sopUid)}/frames/${frame}/file`;
  }
  // web
  if (!studyUid || !seriesUid) {
    throw new Error("web mode の imageId には studyUid/seriesUid が必要です");
  }
  return `wadouri:${apiBase()}/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(
    seriesUid,
  )}/instances/${encodeURIComponent(sopUid)}/frames/${frame}/file`;
}

/**
 * XA/XRF シネの 1 フレームの imageId（**ローダ内フレーム指定**）。
 *
 * <p>{@link imageIdForFrame}（backend がフレームを単一フレーム DICOM に切り出す `/frames/{n}/file`）とは
 * **別物**。XA では後者を使ってはいけない — 1 ラン数十〜数百フレームに対して**フレーム数ぶん HTTP が飛び**、
 * サーバ側で毎回 Part-10 を再構成することになり 30fps に届かない。
 * こちらは **Part-10 を 1 回だけ取得**し、dicom-image-loader がファイル内のフレームを切り出す
 * （dataSet は URL 単位でキャッシュされ、フレーム間で共有される）。
 *
 * <p>🚨 **フレーム番号は 1 origin**（DICOM のフレーム番号と同じ）。ここが唯一の +1 地点。
 * 呼び出し側は 0 origin の t をそのまま渡すこと。
 *
 * <p>🚨 **`&frame=` 区切りにすること**。loader の `parseImageId` は `frame=` の**直前 1 文字を
 * 無条件に落として** URL を得る（`url.substring(0, frameIndex - 1)`）ので、区切り文字は 1 文字必要。
 * `&` はライブラリ自身の慣行（`generateMultiframeWADOURIs`）に合わせてある。URL 自体は
 * クエリを持たないので、剥がされた後は `.../file` になる。
 *
 * @param frame 0 origin のフレーム番号（内部で +1 する）
 */
export function imageIdForXaFrame(
  mode: ViewerMode,
  sopUid: string,
  frame: number,
  studyUid?: string,
  seriesUid?: string,
): string {
  const base = imageIdForInstance(mode, sopUid, studyUid, seriesUid);
  return `${base}&frame=${Math.max(0, Math.floor(frame)) + 1}`;
}

/**
 * レポートのキー画像（保存されたフレーム番号は **1 始まり**、単一フレーム・番号なしは null）の imageId。
 * フレームはファイル内のフレーム指定で読む。backend の切り出し（`/frames/{0 始まり}/file`）は圧縮した XA・US を返せない。
 */
export function imageIdForKeyImage(
  mode: ViewerMode,
  sopUid: string,
  frameNumber: number | null | undefined,
  studyUid?: string,
  seriesUid?: string,
): string {
  return frameNumber == null
    ? imageIdForInstance(mode, sopUid, studyUid, seriesUid)
    : imageIdForXaFrame(mode, sopUid, frameNumber - 1, studyUid, seriesUid);
}

/** backend が切り出して配る形（`/instances/{sop}/frames/{n}/file`）の n。その形でなければ null。 */
export function extractedFrameOfImageId(imageId: string): number | null {
  const m = /\/instances\/[^/]+\/frames\/(\d+)\/file/.exec(imageId);
  return m ? Number(m[1]) : null;
}

/** タイル切り出し（モザイク）と分かったファイルの SOP。画像がキャッシュから外れても判定を保つ。 */
const mosaicSops = new Set<string>();

/**
 * 画像の元になったファイルと、その中のフレーム。SOP は URL から取る（切り出したフレームや合成した画像の
 * メタデータは、元のファイルを指さないことがある）。URL から分からなければ sop は null。
 */
export function sourceOfImageId(imageId: string): { sop: string | null; frame: number; tile: boolean; tileIndex?: number } {
  const extracted = extractedFrameOfImageId(imageId);
  const tile = extracted !== null && isMosaicTile(imageId);
  return {
    sop: sopFromImageId(imageId),
    frame: frameOfImageId(imageId) ?? 0,
    tile,
    ...(tile ? { tileIndex: extracted } : {}),
  };
}

/**
 * `/frames/{n}/file` の n がモザイクのタイル番号（ファイルのフレーム番号ではない）か。
 * backend は、モザイクのタイルには元の SOP をそのまま付け、フレームの切り出しには別の SOP を付ける。
 * 画像を読み込む前は分からないので false。
 */
function isMosaicTile(imageId: string): boolean {
  const sop = sopFromImageId(imageId);
  if (!sop) return false;
  if (mosaicSops.has(sop)) return true;
  let loaded: string | undefined;
  try {
    loaded = (metaData.get("sopCommonModule", imageId) as { sopInstanceUID?: string } | undefined)?.sopInstanceUID;
  } catch {
    loaded = undefined;
  }
  if (loaded !== sop) return false;
  mosaicSops.add(sop);
  return true;
}

/**
 * imageId から**フレーム番号（0 origin）**を取り出す。フレーム指定が無ければ null。
 *
 * <p>🚨 **マルチフレームは「1 SOP = 1 画像」ではない。** XA の 1 ラン数十〜数百フレームは
 * すべて**同じ SOP Instance UID** を持ち、`&frame=N` だけが違う。SOP だけを鍵にする処理は
 * ここで必ず取り違える（実際 ROI の永続化が**必ず 1 フレーム目に復元する**不具合になっていた）。
 *
 * <p>URL 中の番号は **1 origin**（DICOM のフレーム番号）なので −1 して返す。
 * `?frame=` / `&frame=` のどちらの区切りでも読む。backend が切り出す形（`/frames/{0 始まり}/file`）も読む。
 * モザイクのタイルは 1 フレームのファイルの一部なので null。
 */
export function frameOfImageId(imageId: string): number | null {
  const m = /[?&]frame=(\d+)/.exec(imageId);
  if (!m) {
    const extracted = extractedFrameOfImageId(imageId);
    return extracted === null || isMosaicTile(imageId) ? null : extracted;
  }
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 1) return null;
  return n - 1;
}

/**
 * imageId が積みの中で指す番号（**1 始まり**）。フレーム指定の 2 つの形（`&frame=N` と
 * `/frames/{0 始まり}/file`）の両方を読む。指定が無ければ null。モザイクの `/frames/` はタイルの番号。
 */
export function frameNumberOfImageId(imageId: string): number | null {
  const inLoader = frameOfImageId(imageId);
  if (inLoader !== null) return inLoader + 1;
  const tile = extractedFrameOfImageId(imageId);
  return tile === null ? null : tile + 1;
}

/**
 * imageId から SOPInstanceUID を取り出す（`/instances/{sop}/file` 形式の URL 前提）。
 * 取れなければ null。GSPS/SR の参照を組むときに使う。
 */
export function sopUidFromImageId(imageId: string): string | null {
  const m = /\/instances\/([^/?&]+)\//.exec(imageId);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * XA フレーム imageId から、元インスタンスの取得 URL（＝loader の dataSet キャッシュキー）を取り出す。
 * プリウォーム（{@code viewer/xaCine.ts}）で使う。`wadouri:` スキームは剥がす。
 */
export function xaSourceUrlOf(imageId: string): string {
  const colon = imageId.indexOf(":");
  const withoutScheme = colon >= 0 ? imageId.slice(colon + 1) : imageId;
  const at = withoutScheme.indexOf("frame=");
  return at > 0 ? withoutScheme.slice(0, at - 1) : withoutScheme;
}

/** セル（モザイクなら frame>=0）から imageId を組み立てる。web は study/series が必須。 */
export function imageIdForCell(
  mode: ViewerMode,
  sopUid: string,
  frame: number | undefined,
  studyUid?: string,
  seriesUid?: string,
): string {
  return frame !== undefined && frame >= 0
    ? imageIdForFrame(mode, sopUid, frame, studyUid, seriesUid)
    : imageIdForInstance(mode, sopUid, studyUid, seriesUid);
}

/**
 * imageId から SOP Instance UID を取り出す（純関数・このファイルが組み立てた形の逆変換）。
 *
 * <p><b>なぜ要るか</b>: 通常は `metaData.get("sopCommonModule", imageId)` で引くが、これは
 * **その画像を実際に読み込んだ後**にしか答えない。ROI の復元はスタックが確定した時点で走るため、
 * 表示中の 1 枚以外はメタデータが無く、SOP → imageId の対応表が作れない
 * （＝表示中スライス以外の保存 ROI が永久に復元されなかった。2026-08-11 に実データで発覚）。
 * imageId は必ずここで組み立てているので、URL から確実に取り出せる。
 *
 * <p>他のローダ（`graphy-thickslab:` 等）や blank は対象外＝`null` を返す。
 */
export function sopFromImageId(imageId: string): string | null {
  if (!imageId.startsWith("wadouri:")) return null;
  // クエリ（blank の ?ipp=…）を落としてから照合する。
  const path = imageId.slice("wadouri:".length).split("?")[0];
  const m = /\/api\/instances\/([^/]+)\/(?:file|frames\/)/.exec(path) ?? /\/instances\/([^/]+)\/(?:file|frames\/)/.exec(path);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]) || null;
  } catch {
    return m[1] || null;
  }
}

/**
 * 範囲外パディング用ブランク画像の imageId。backend がシリーズ幾何を引き継いだ
 * 単一フレーム DICOM（最小値で塗りつぶし・Image 属性/UID 付き）を生成して返す。
 * ipp（[x,y,z]）で穴の物理位置を指定すると、その ImagePositionPatient を持つ。
 */
export function imageIdForBlank(
  studyUid: string,
  seriesUid: string,
  ipp?: [number, number, number],
): string {
  const base = `${apiBase()}/api/studies/${encodeURIComponent(studyUid)}/series/${encodeURIComponent(seriesUid)}/blank/file`;
  const q = ipp ? `?ipp=${ipp[0]},${ipp[1]},${ipp[2]}` : "";
  return `wadouri:${base}${q}`;
}

/**
 * レイアウトのセルから (c,t) 固定の単一 Z スタックの imageId を z 昇順で返す。
 * インスタンスから組むと、1 インスタンスにフレームが入ったシリーズ（Parametric Map・モザイク）や
 * 複数の時相・チャネルを持つシリーズで正しいボリュームにならない。
 */
export function imageIdsForLayoutStack(
  cells: readonly { c: number; t: number; z: number; sopInstanceUid: string; frame?: number }[],
  mode: ViewerMode,
  c: number,
  t: number,
  studyUid: string,
  seriesUid: string,
): string[] {
  return cells
    .filter((cell) => cell.c === c && cell.t === t)
    .slice()
    .sort((a, b) => a.z - b.z)
    .map((cell) => imageIdForCell(mode, cell.sopInstanceUid, cell.frame, studyUid, seriesUid));
}
