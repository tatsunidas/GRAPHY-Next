/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ポイントの印（このタイルの SVG 重ね）。props から描くだけの純コンポーネント。
 *
 * - `on`: 表示中のスライスが点を含む → 点の位置に十字。
 * - `off`: 点が面外 → 右下に「◎ 12.0 mm」（表示中の面から点までの距離）。
 * - `out`: このシリーズの範囲外 → 右下に「範囲外」。
 * - `foreign`（同じ患者で座標系が違う・不明）→ 右下に理由。別の患者のタイルには何も出さない（呼び出し側で除外）。
 */
import type { CSSProperties } from "react";
import type { TileStatus } from "./crossPoint";

export const CROSS_POINT_COLOR = "#00e5ff";

const textStyle: CSSProperties = {
  paintOrder: "stroke",
  stroke: "#000",
  strokeWidth: 2,
  fontVariantNumeric: "tabular-nums",
};

export function CrossPointMarker({
  status,
  x,
  y,
  t,
  style,
}: {
  status: TileStatus;
  x: number;
  y: number;
  t: (key: string, params?: Record<string, string | number>) => string;
  style?: CSSProperties;
}) {
  if (status.kind === "none" || status.kind === "nogeom") return null;
  const arm = 12;
  const gap = 4;
  const viaKey = (v?: "record" | "sro" | "manual") =>
    v === "sro" ? "viewer2d.crossPoint.viaSro" : v === "manual" ? "viewer2d.crossPoint.viaManual" : "viewer2d.crossPoint.viaRecord";
  if (status.kind === "on") {
    // 位置合わせを通した印は破線にして、同じ座標系の印（実線）と見分けられるようにする。
    const dash = status.via ? "3 2" : undefined;
    return (
      <svg style={style} data-testid="cross-point-marker" data-status="on" data-via={status.via ?? ""} data-x={x.toFixed(2)} data-y={y.toFixed(2)}>
        <g stroke={CROSS_POINT_COLOR} strokeWidth={1.5} fill="none" strokeDasharray={dash}>
          <line x1={x - arm} y1={y} x2={x - gap} y2={y} />
          <line x1={x + gap} y1={y} x2={x + arm} y2={y} />
          <line x1={x} y1={y - arm} x2={x} y2={y - gap} />
          <line x1={x} y1={y + gap} x2={x} y2={y + arm} />
          <circle cx={x} cy={y} r={1.5} fill={CROSS_POINT_COLOR} stroke="none" />
        </g>
        {status.via && (
          <text x="100%" y="100%" dx={-8} dy={-8} textAnchor="end" fill={CROSS_POINT_COLOR} fontSize={11} style={textStyle}>
            {t(viaKey(status.via))}
          </text>
        )}
      </svg>
    );
  }
  const main =
    status.kind === "off"
      ? t("viewer2d.crossPoint.off", { mm: status.distMm.toFixed(1) })
      : status.kind === "out"
        ? t("viewer2d.crossPoint.out")
        : status.reason === "stale"
          ? t("viewer2d.crossPoint.foreignStale")
          : status.reason === "noInverse"
            ? t("viewer2d.crossPoint.foreignNoInverse")
            : t("viewer2d.crossPoint.foreignNone");
  const via = status.kind === "off" || status.kind === "out" ? status.via : undefined;
  return (
    <svg style={style} data-testid="cross-point-marker" data-status={status.kind} data-via={via ?? ""}>
      <text x="100%" y="100%" dx={-8} dy={-8} textAnchor="end" fill={CROSS_POINT_COLOR} fontSize={11} style={textStyle}>
        {via ? `${main}　${t(viaKey(via))}` : main}
      </text>
    </svg>
  );
}
