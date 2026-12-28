/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「連結して開く」ダイアログ。選んだ複数のシリーズを、開くときだけ 1 本につなぐ（DB・ファイルは変えない）。
 * つなぐ方向は 2 つ。空間（法線方向に位置の順に並べる）と、時間（同じ場所を撮った複数の時刻を T 軸に並べる）。
 * 連結できるかの判定と、継ぎ目の重なり・隙間（mm）／並び順の出所を、開く前に出す。判定と並べ方は純関数
 * （{@link checkConcat}・{@link concatLayouts}・{@link checkTemporal}・{@link concatTemporal}）。
 */
import { useEffect, useMemo, useState } from "react";
import { fetchInstanceTags, fetchSeriesLayout, type Series, type SeriesLayoutDto, type Study } from "../api";
import { useI18n } from "../i18n/i18n";
import { buildLayoutFromDto } from "../viewer/seriesLayout";
import type { ViewerMode } from "../viewer/imageId";
import {
  cAxisValueFromTags, cardiacPercent, checkTemporal, concatTemporal, orderPhases, tagValue, type CAxisValue, type PhaseKey, type PhaseOrderSource,
  type TemporalPart,
} from "../viewer/temporalConcat";
import {
  concatLayouts, concatPartFromDto, positionsMm, type ConcatOpened, type ConcatPart, type ConcatResult,
} from "../viewer/virtualLayout";

export interface ConcatPick { study: Study; series: Series }

export const seriesShortLabel = (se: Series) =>
  `#${se.seriesNumber ?? "?"} ${se.modality ?? ""} ${se.seriesDescription ?? ""}`.trim();

type Loaded =
  | { ok: true; part: ConcatPart; dto: SeriesLayoutDto; fromMm: number | null; toMm: number | null; key: PhaseKey; cValues: Array<CAxisValue | null> }
  | { ok: false; reason: string };

/** 同時に走らせる取得の数（タグの取得は本数 × nC 回になりうる）。 */
const FETCH_LIMIT = 4;
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

/** (c, z=0, t=0) の SOP。無ければ null。 */
const firstSop = (dto: SeriesLayoutDto, c: number): string | null =>
  dto.cells.find((x) => x.c === c && x.z === 0 && x.t === 0)?.sopInstanceUid ?? dto.cells.find((x) => x.c === c)?.sopInstanceUid ?? null;

async function loadPick(mode: ViewerMode, { study, series }: ConcatPick): Promise<Loaded> {
  try {
    const dto = await fetchSeriesLayout(study.studyInstanceUid, series.seriesInstanceUid);
    const layout = buildLayoutFromDto(dto, mode, study.studyInstanceUid, series.seriesInstanceUid);
    if (!layout) return { ok: false, reason: "layoutFailed" };
    const part = concatPartFromDto(
      {
        study: study.studyInstanceUid,
        series: series.seriesInstanceUid,
        layout,
        patientId: study.patientId ?? "",
        modality: series.modality ?? "",
      },
      dto,
    );
    if ("missing" in part) return { ok: false, reason: `missing.${part.missing}` };
    const pos = positionsMm(layout);
    // 時間方向の判定に使う値（画素は読まない）。取れなかったものは null のまま（0 で埋めない）。
    const tags = async (sop: string | null) => {
      if (!sop) return null;
      try {
        return await fetchInstanceTags(study.studyInstanceUid, series.seriesInstanceUid, sop);
      } catch {
        return null;
      }
    };
    const rows0 = await tags(firstSop(dto, 0));
    const key: PhaseKey = {
      acquisitionDate: rows0 ? tagValue(rows0, "00080022") : null,
      acquisitionTime: rows0 ? tagValue(rows0, "00080032") : null,
      seriesDate: rows0 ? tagValue(rows0, "00080021") : null,
      seriesTime: rows0 ? tagValue(rows0, "00080031") : null,
      seriesNumber: series.seriesNumber,
      cardiacPercent: rows0 ? cardiacPercent(rows0) : null,
    };
    const cValues: Array<CAxisValue | null> = [];
    if (layout.nC > 1) {
      const rows = await mapLimit(Array.from({ length: layout.nC }, (_, c) => c), FETCH_LIMIT, (c) => (c === 0 && rows0 ? Promise.resolve(rows0) : tags(firstSop(dto, c))));
      for (const r of rows) cValues.push(r ? cAxisValueFromTags(r) : null);
    }
    return { ok: true, part, dto, fromMm: pos ? Math.min(...pos) : null, toMm: pos ? Math.max(...pos) : null, key, cValues };
  } catch {
    return { ok: false, reason: "layoutFailed" };
  }
}

export function OpenConcatDialog({
  mode, picks, onOpen, onClose, phaseMode = false,
}: {
  mode: ViewerMode;
  picks: ConcatPick[];
  onOpen: (opened: ConcatOpened) => void;
  onClose: () => void;
  /** 3D で時相として開く入口用: 方向は時間に固定し（選ばせない）、確定の文言も「3D で開く（時相）」にする。 */
  phaseMode?: boolean;
}) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<Loaded[] | null>(null);
  const [axisPick, setAxisPick] = useState<"z" | "t" | null>(null);
  /** 時間方向の並び（picks の添字を時相の順に）。取得時に出所から決め、↑↓で入れ替える。 */
  const [order, setOrder] = useState<number[]>([]);
  const [source, setSource] = useState<PhaseOrderSource | "manual">("picked");

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setAxisPick(null);
    // 同時に走らせるのは本数ぶんまで（各本の中のタグ取得は上限つき）。
    Promise.all(picks.map((p) => loadPick(mode, p))).then((r) => {
      if (cancelled) return;
      const keys = r.map((l) => (l.ok ? l.key : {}));
      const o = orderPhases(keys);
      setOrder(o.order);
      setSource(o.source);
      setLoaded(r);
    });
    return () => { cancelled = true; };
  }, [picks, mode]);

  const labels = useMemo(
    () => picks.map((p, i) => {
      const l = loaded?.[i];
      const rr = l?.ok ? l.key.cardiacPercent : null;
      return seriesShortLabel(p.series) + (rr === null || rr === undefined ? "" : ` · ${rr}% R-R`);
    }),
    [picks, loaded],
  );
  const failures = loaded ? loaded.flatMap((l, i) => (l.ok ? [] : [{ i, reason: l.reason }])) : [];
  const okParts = useMemo(() => (loaded && loaded.every((l) => l.ok) ? (loaded as Array<Extract<Loaded, { ok: true }>>) : null), [loaded]);

  const zResult: ConcatResult | null = useMemo(() => (okParts ? concatLayouts(okParts.map((l) => l.part)) : null), [okParts]);
  const tItems: TemporalPart[] | null = useMemo(
    () => (okParts ? order.map((i) => ({ part: okParts[i].part, dto: okParts[i].dto, cValues: okParts[i].cValues })) : null),
    [okParts, order],
  );
  const tCheck = useMemo(() => (tItems ? checkTemporal(tItems, { allowRegister: phaseMode }) : null), [tItems, phaseMode]);

  // 既定の方向: 空間が通れば空間、通らず時間が通れば時間、どちらも通らなければ空間（違反を見せる）。
  const axis: "z" | "t" = phaseMode ? "t" : axisPick ?? (zResult?.ok ? "z" : tCheck?.ok ? "t" : "z");

  const move = (pos: number, d: -1 | 1) => {
    const to = pos + d;
    if (to < 0 || to >= order.length) return;
    const next = order.slice();
    [next[pos], next[to]] = [next[to], next[pos]];
    setOrder(next);
    setSource("manual");
  };

  const openTime = () => {
    if (!okParts || !tCheck?.ok) return;
    const parts = order.map((i) => okParts[i].part);
    const lbs = order.map((i) => labels[i]);
    const r = concatTemporal(parts, lbs);
    onOpen({ parts: order.map((i) => picks[i]), layout: r.layout, cells: r.cells, joints: [], labels: lbs, axis: "t" });
  };

  return (
    <div style={backdrop} data-testid="open-concat-dialog" onClick={onClose}>
      <div style={box} onClick={(e) => e.stopPropagation()}>
        <div style={{ fontWeight: 600, marginBottom: 6 }}>{t(phaseMode ? "openPhases.title" : "openConcat.title")}</div>
        {!loaded && <div>{t("common.loading")}</div>}
        {loaded && (
          <>
            {!phaseMode && <div style={{ display: "flex", gap: 12, marginBottom: 6, fontSize: 12 }} data-testid="open-concat-axis">
              <span>{t("openConcat.axis.label")}</span>
              {(["z", "t"] as const).map((a) => (
                <label key={a}>
                  <input type="radio" name="open-concat-axis" data-testid={`open-concat-axis-${a}`} checked={axis === a} onChange={() => setAxisPick(a)} />{" "}
                  {t(`openConcat.axis.${a}`)}
                </label>
              ))}
            </div>}
            {axis === "t" && okParts ? (
              <div style={{ fontSize: 12, marginBottom: 6 }}>
                <div data-testid="open-concat-order-source">{t(`openConcat.order.${source}`)}</div>
                <ol style={{ margin: "4px 0", paddingLeft: 22 }}>
                  {order.map((i, pos) => (
                    <li key={picks[i].series.seriesInstanceUid} data-testid="open-concat-phase">
                      <button type="button" data-testid={`open-concat-up-${pos}`} disabled={pos === 0} onClick={() => move(pos, -1)}>↑</button>
                      <button type="button" data-testid={`open-concat-down-${pos}`} disabled={pos === order.length - 1} onClick={() => move(pos, 1)}>↓</button>{" "}
                      {labels[i]} ({picks[i].series.numberOfInstances})
                    </li>
                  ))}
                </ol>
              </div>
            ) : (
              <ul style={{ margin: "0 0 8px", paddingLeft: 18, fontSize: 12 }}>
                {picks.map((p, i) => {
                  const l = loaded[i];
                  return (
                    <li key={p.series.seriesInstanceUid}>
                      {labels[i]} ({p.series.numberOfInstances})
                      {l.ok && l.fromMm !== null && l.toMm !== null && ` / ${t("openRange.position", { from: l.fromMm.toFixed(1), to: l.toMm.toFixed(1) })}`}
                    </li>
                  );
                })}
              </ul>
            )}
            <div style={{ minHeight: 40, fontSize: 12 }} data-testid="open-concat-status">
              {failures.map((f) => (
                <div key={f.i} style={{ color: "#b3261e" }}>{labels[f.i]}: {t(`openConcat.${f.reason.startsWith("missing") ? "" : "fail."}${f.reason}`)}</div>
              ))}
              {axis === "z" && zResult && !zResult.ok && zResult.violations.map((v) => (
                <div key={v} style={{ color: "#b3261e" }} data-testid={`open-concat-violation-${v}`}>{t(`openConcat.fail.${v}`)}</div>
              ))}
              {axis === "z" && zResult && zResult.ok && (
                <>
                  <div data-testid="open-concat-ok">{t("openConcat.ok", { count: zResult.layout.nZ })}</div>
                  {zResult.joints.map((j) => (
                    <div key={j.index} data-testid="open-concat-joint">
                      {t("openConcat.joint", { before: labels[j.before], after: labels[j.after] })}
                      {j.gapMm > 0
                        ? ` ${t("series.concat.gap", { mm: j.gapMm.toFixed(1) })}`
                        : j.overlapMm > 0 ? ` ${t("series.concat.overlap", { mm: j.overlapMm.toFixed(1) })}` : ""}
                    </div>
                  ))}
                </>
              )}
              {axis === "t" && okParts && tCheck && !tCheck.ok && tCheck.violations.map((v) => (
                <div key={v} style={{ color: "#b3261e" }} data-testid={`open-concat-violation-${v}`}>{t(`openConcat.fail.${v}`)}</div>
              ))}
              {axis === "t" && okParts && tCheck?.ok && !tCheck.needsRegistration && (
                <div data-testid="open-concat-ok-time">
                  {t("openConcat.okTime", { phases: okParts.length, count: okParts[0].part.layout.nZ })}
                </div>
              )}
              {axis === "t" && okParts && tCheck?.ok && tCheck.needsRegistration && (
                <div data-testid="open-concat-register-note" style={{ color: "#8a5a00" }}>{t("openPhases.register")}</div>
              )}
            </div>
          </>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
          <button type="button" onClick={onClose}>{t("common.cancel")}</button>
          <button
            type="button" data-testid="open-concat-confirm"
            disabled={axis === "t" ? !(okParts && tCheck?.ok) : !zResult || !zResult.ok}
            onClick={() => {
              if (axis === "t") { openTime(); return; }
              if (zResult && zResult.ok) onOpen({
                parts: picks.map((p) => ({ study: p.study, series: p.series })),
                layout: zResult.layout, cells: zResult.cells, joints: zResult.joints, labels,
              });
            }}
          >{t(phaseMode ? "openPhases.open" : "openConcat.open")}</button>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 1000,
  display: "flex", alignItems: "center", justifyContent: "center",
};
const box: React.CSSProperties = {
  background: "#fff", color: "#1a1a1a", borderRadius: 8, padding: 16, width: 460,
  boxShadow: "0 8px 30px rgba(0,0,0,0.3)", fontFamily: "system-ui, sans-serif",
};
