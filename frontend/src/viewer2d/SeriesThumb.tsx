/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { AiGeneratedThumbMark } from "../inference/aiOrigin";
import { useEffect, useRef, useState } from "react";
import { utilities as csUtils } from "@cornerstonejs/core";
import { fetchInstances, fetchSeriesLayout, type Series } from "../api";
import { ensureCornerstoneInitialized } from "../viewer/cornerstoneSetup";
import { drawToneImage } from "../viewer/toneThumbnail";
import { imageIdForCell, type ViewerMode } from "../viewer/imageId";
import { imageIdOfLayoutCell } from "../viewer/seriesLayout";
import { classifySeriesDisplay, classifySeriesRenderability, isSrSopClass } from "../viewer/seriesRenderable";
import {
  THUMB_CONCURRENCY,
  cachedTarget,
  createLimiter,
  findLayoutCell,
  pickRepresentative,
  thumbState,
  type ThumbJob,
  type ThumbState,
} from "./seriesThumbModel";

/** 左パネルのシリーズ行の代表画像。表示専用（DICOM 既定の窓。計測・診断には使わない）。 */
export const THUMB_SIZE = 48;
/** 枠（2px×2）を除いた描画領域。canvas をこれにしないと右下が切れる。 */
const THUMB_INNER = THUMB_SIZE - 4;

/** 全行で共有する取得の待ち行列。 */
export const thumbLimiter = createLimiter(THUMB_CONCURRENCY);

export const THUMB_COLORS: Readonly<Record<ThumbState, string>> = {
  idle: "#b8c2cc",
  shown: "#0b5cad",
  active: "#FF6900",
  nonImage: "#9aa5b1",
};

const MARKS: Readonly<Record<ThumbState, string>> = { idle: "", shown: "✓", active: "●", nonImage: "" };

export function SeriesThumb({
  mode,
  studyUid,
  series,
  loaded,
  focused,
}: {
  mode: ViewerMode;
  studyUid: string;
  series: Series;
  /** タイルに載っているか。 */
  loaded: boolean;
  /** いま操作中のタイルのシリーズか。 */
  focused: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState<"wait" | "drawn" | "nonImage" | "error">("wait");

  // SR は「開ける」扱いだが画素を持たない。読み込みを試みずに記号カードにする。
  const base = classifySeriesRenderability(series);
  const declared = isSrSopClass(series.sopClassUid) ? { ...base, renderable: false } : base;
  const state = thumbState({ renderable: declared.renderable && phase !== "nonImage", loaded, focused });

  // 行が画面に入ったら見えた扱いにする（IntersectionObserver が無い環境では常に見える）。
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) setVisible(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // 見えていて、まだ描いておらず、画像のシリーズなら、待ち行列に載せる。画面から外れたら未着手の分は取り消す。
  useEffect(() => {
    if (!visible || phase !== "wait" || !declared.renderable) return;
    let cancelled = false;
    const job: ThumbJob = thumbLimiter.enqueue(async () => {
      if (cancelled) return;
      try {
        const target = await cachedTarget(series.seriesInstanceUid, async () => {
          const instances = await fetchInstances(studyUid, series.seriesInstanceUid);
          if (classifySeriesDisplay(instances, mode) !== "image") return null;
          const t = pickRepresentative(instances, series.numberOfFrames);
          if (!t || t.frame === undefined) return t;
          // 1 インスタンスの多フレーム: 画像の指定は、ビューアと同じ規則（レイアウトのセル）で決める。
          // XA・US・IVUS・Enhanced はファイル内のフレーム指定、SEG・NM・モザイクは backend の切り出し。取れなければ従来の指定。
          const layout = await fetchSeriesLayout(studyUid, series.seriesInstanceUid).catch(() => null);
          const cell = findLayoutCell(layout?.cells, t.sopUid, t.frame);
          return layout && cell ? { ...t, imageId: imageIdOfLayoutCell(layout, mode, cell, studyUid, series.seriesInstanceUid) } : t;
        });
        if (cancelled) return;
        if (!target) {
          setPhase("nonImage");
          return;
        }
        await ensureCornerstoneInitialized();
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const imageId = target.imageId ?? imageIdForCell(mode, target.sopUid, target.frame, studyUid, series.seriesInstanceUid);
        if (!(await drawToneImage(canvas, imageId))) await csUtils.loadImageToCanvas({ canvas, imageId, imageAspect: true });
        if (!cancelled) setPhase("drawn");
      } catch {
        if (!cancelled) setPhase("error");
      }
    });
    return () => {
      cancelled = true;
      job.cancel();
    };
  }, [visible, phase, declared.renderable, mode, studyUid, series.seriesInstanceUid, series.numberOfFrames]);

  const glyph = !declared.renderable || phase === "nonImage" || phase === "error";
  const label = (series.modality ?? declared.kind ?? "?").slice(0, 4);
  const border = `2px ${state === "nonImage" ? "dashed" : "solid"} ${THUMB_COLORS[state]}`;

  return (
    <div
      ref={rootRef}
      data-testid="series-thumb"
      data-state={state}
      data-phase={phase}
      style={{
        position: "relative",
        flex: "none",
        width: THUMB_SIZE,
        height: THUMB_SIZE,
        boxSizing: "border-box",
        border,
        borderRadius: 4,
        background: "#111",
        overflow: "hidden",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {glyph ? (
        <span data-testid="series-thumb-glyph" style={{ color: "#c8d0d8", fontSize: 11, fontWeight: 600 }}>
          {label}
        </span>
      ) : (
        <canvas ref={canvasRef} width={THUMB_INNER} height={THUMB_INNER} />
      )}
      <AiGeneratedThumbMark seriesUid={series.seriesInstanceUid} />
      {MARKS[state] && (
        <span
          data-testid="series-thumb-mark"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            minWidth: 12,
            padding: "0 2px",
            fontSize: 10,
            lineHeight: "12px",
            textAlign: "center",
            color: "#fff",
            background: THUMB_COLORS[state],
            borderBottomLeftRadius: 4,
          }}
        >
          {MARKS[state]}
        </span>
      )}
    </div>
  );
}
