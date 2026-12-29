/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 整形の窓のうち、島（小さい島を消す・最大の島だけ残す）と、なめらかにする、の欄と計算。 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { chooseIslands, keptForeground, type Connectivity, type Islands } from "../viewer/islands";
import type { MorphDim } from "../viewer/morphology";
import type { SmoothMethod } from "../viewer/smoothing";
import { runShapeFilter } from "../viewer/shapeFilterClient";
import { amountOf, loadMorphSource, writeResult, type MorphAmount, type MorphOperand, type MorphResult, type MorphSource } from "../viewer/roiMorphology";
import {
  combineSources, islandProblem3d, islandRequest, islandUnit, pickLabel, smoothInput, smoothProblem3d, sumAmounts,
} from "../viewer/roiShapeFilter";

export const FILTER_OPS = ["islandsSmall", "islandsLargest", "smooth"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export const isFilterOp = (op: string): op is FilterOp => (FILTER_OPS as readonly string[]).includes(op);

const MIN_KEY = "graphy.morph.islandMin.";

interface Props {
  op: FilterOp | null;
  source: MorphSource | null;
  dim: MorphDim;
  conn: Connectivity;
  onConn: (c: Connectivity) => void;
  /** 「表示中の塗り全部」の対象（この窓の塗りも含む）。1 件以下なら選べない。 */
  visiblePainted: ReadonlyArray<{ operand: MorphOperand; name: string }>;
  onChange: () => void;
}

/** 計算の結果。`sources` と `results` は対応する（「全部」のときだけ 2 件以上）。 */
type Computed =
  | { kind: "islands"; islands: Islands }
  | { kind: "smooth"; sources: MorphSource[]; results: Uint8Array[]; names: string[] };

export function useShapeFilter({ op, source, dim, conn, onConn, visiblePainted, onChange }: Props) {
  const { t } = useI18n();
  const [minText, setMinText] = useState("");
  const [method, setMethod] = useState<SmoothMethod>("median");
  const [sizeText, setSizeText] = useState("1");
  const [all, setAll] = useState(false);
  const [computed, setComputed] = useState<Computed | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isIslands = op === "islandsSmall" || op === "islandsLargest";
  const problem3d = !source || !op ? null : isIslands ? islandProblem3d(source) : smoothProblem3d(source);
  const useDim: MorphDim = problem3d ? "2d" : dim;
  const unit = source && isIslands ? islandUnit(source, useDim) : null;
  const size = Number(sizeText);
  const sizeOk = Number.isFinite(size) && size > 0;
  const min = Number(minText);
  const minOk = minText.trim() !== "" && Number.isFinite(min) && min > 0;

  // 単位が変わったら、その単位で前に使った値にする（mm³ の値を mm² として使わせない）。
  useEffect(() => {
    if (unit) setMinText(localStorage.getItem(MIN_KEY + unit) ?? "");
  }, [unit]);

  // 島の番号付けは、次元と連結が変わったときだけ（しきい値は大きさの表から数える）。
  useEffect(() => {
    if (!source || !op) return;
    setComputed(null);
    setError(null);
    if (!isIslands && !sizeOk) return;
    let cancelled = false;
    let cancel = () => {};
    setBusy(true);
    const go = async () => {
      if (isIslands) {
        const req = islandRequest(source, useDim);
        const job = runShapeFilter({ kind: "islands", src: req.input, voxelSizes: req.voxelSizes, dim: useDim, conn });
        cancel = job.cancel;
        const islands = (await job.result) as Islands;
        if (!cancelled) setComputed({ kind: "islands", islands });
        return;
      }
      const sources: MorphSource[] = [];
      let names = [""];
      let labels = source.input.fg;
      if (all) {
        for (const p of visiblePainted) {
          const s = await loadMorphSource([p.operand]);
          if (!s || s === "series") throw new Error(t("roiMgr.morphSeries"));
          sources.push(s);
        }
        const combined = combineSources(sources);
        if (!combined) throw new Error(t("roiMgr.filterOverlap"));
        labels = combined;
        names = visiblePainted.map((p) => p.name);
      } else sources.push(source);
      const job = runShapeFilter({ kind: "smooth", src: smoothInput(source, labels, useDim), method, size });
      cancel = job.cancel;
      const out = (await job.result) as Uint8Array;
      const results = all ? sources.map((_, i) => pickLabel(out, i + 1)) : [out];
      if (!cancelled) setComputed({ kind: "smooth", sources, results, names });
    };
    // 大きさを打っている途中では計算しない。
    const timer = setTimeout(() => {
      go()
        .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (!cancelled) setBusy(false); });
    }, isIslands ? 0 : 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      cancel();
      setBusy(false);
    };
    // visiblePainted は開いたときのもの。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, op, useDim, conn, method, sizeText, all]);

  const choice = useMemo(() => {
    if (computed?.kind !== "islands" || !isIslands) return null;
    if (op === "islandsSmall" && !minOk) return null;
    return chooseIslands(computed.islands, op === "islandsSmall" ? { kind: "min", min } : { kind: "largest" });
  }, [computed, op, min, minOk, isIslands]);

  const amount = (a: MorphAmount) =>
    a.volumeMl === undefined ? t("roiMgr.morphVoxels", { n: a.voxels }) : `${a.volumeMl.toFixed(2)} mL`;

  /** 消える量・残る量。島の番号から数えた画素数の割合ではなく、前景を作って体積の規則で出す。 */
  const islandAmounts = useMemo(() => {
    if (!source || !choice || computed?.kind !== "islands") return null;
    const kept = keptForeground(computed.islands.labels, choice.keep);
    const removed = source.input.fg.map((v, i) => (v && !kept[i] ? 1 : 0));
    return { kept: amountOf(source, kept), removed: amountOf(source, removed) };
  }, [source, choice, computed]);

  const smoothAmounts = computed?.kind === "smooth"
    ? { before: sumAmounts(computed.sources, computed.sources.map((s) => s.input.fg)), after: sumAmounts(computed.sources, computed.results) }
    : null;

  const total = computed?.kind === "islands" ? computed.islands.sizes.length : 0;
  const nothing = !!choice && choice.removed === 0;
  const everything = !!choice && choice.kept === 0;
  const ready = !busy && (isIslands ? !!choice && !nothing && !everything : computed?.kind === "smooth");

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    onChange();
    set(v);
  };

  const fields = !op ? null : (
    <>
      {op === "islandsSmall" && (
        <label style={line}>
          <span style={head}>{t("roiMgr.islandMin")}</span>
          <input type="number" min="0" step="any" value={minText} style={{ width: 90 }} data-testid="morph-island-min"
            onChange={(e) => change(setMinText)(e.target.value)} />
          <span data-testid="morph-island-unit">{unit ? t(`roiMgr.sizeUnit.${unit}`) : ""}</span>
          <span>{t("roiMgr.islandMinNote")}</span>
        </label>
      )}
      {isIslands && (
        <label style={line}>
          <span style={head}>{t("roiMgr.islandConn")}</span>
          <select value={conn} data-testid="morph-island-conn" onChange={(e) => change(onConn)(Number(e.target.value) as Connectivity)}>
            {[26, 18, 6].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
      )}
      {op === "smooth" && (
        <>
          <div style={line}>
            <span style={head}>{t("roiMgr.smoothMethod")}</span>
            {(["median", "gaussian"] as const).map((m) => (
              <label key={m}><input type="radio" checked={method === m} onChange={() => change(setMethod)(m)} data-testid={`morph-smooth-${m}`} /> {t(`roiMgr.smooth.${m}`)}</label>
            ))}
          </div>
          <label style={line}>
            <span style={head}>{t("roiMgr.smoothSize")}</span>
            <input type="number" min="0" step="0.5" value={sizeText} style={{ width: 90 }} data-testid="morph-smooth-size"
              onChange={(e) => change(setSizeText)(e.target.value)} />
            {source?.unit ?? "mm"}
          </label>
          <div style={note}>{t(method === "median" ? "roiMgr.smoothMedianNote" : "roiMgr.smoothGaussianNote")}</div>
          <div style={{ ...line, alignItems: "flex-start" }}>
            <span style={head}>{t("roiMgr.smoothTarget")}</span>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label><input type="radio" checked={!all} onChange={() => change(setAll)(false)} data-testid="morph-smooth-this" /> {t("roiMgr.smoothThis")}</label>
            <label><input type="radio" checked={all} disabled={visiblePainted.length < 2} onChange={() => change(setAll)(true)} data-testid="morph-smooth-all" /> {t("roiMgr.smoothAll")}</label>
            </div>
          </div>
        </>
      )}
      {problem3d && <div style={note} data-testid="morph-filter-3d-reason">{t(`roiMgr.filter3d.${problem3d}`)}</div>}
      {isIslands && useDim === "2d" && !problem3d && <div style={note}>{t("roiMgr.island2dNote")}</div>}
      {busy && <div data-testid="morph-filter-busy">{t(isIslands ? "roiMgr.islandCounting" : "roiMgr.morphRunning")}</div>}
      {error && <div style={{ color: "#b3261e" }} data-testid="morph-filter-error">{error}</div>}
      {choice && islandAmounts && (
        <div data-testid="morph-island-preview" data-total={total} data-removed={choice.removed} data-kept={choice.kept}
          data-removed-voxels={choice.removedVoxels} data-kept-voxels={choice.keptVoxels}>
          {everything ? t("roiMgr.islandAll") : nothing ? t("roiMgr.islandNone", { total })
            : t("roiMgr.islandPreview", { total, removed: choice.removed, removedAmount: amount(islandAmounts.removed), kept: choice.kept, keptAmount: amount(islandAmounts.kept) })}
        </div>
      )}
      {op === "islandsLargest" && choice && choice.kept > 1 && (
        <div style={note} data-testid="morph-island-tie">{t("roiMgr.islandTie", { n: choice.kept })}</div>
      )}
      {smoothAmounts && (
        <div data-testid="morph-smooth-preview" data-before={smoothAmounts.before.voxels} data-after={smoothAmounts.after.voxels}>
          {t("roiMgr.smoothPreview", { before: amount(smoothAmounts.before), after: amount(smoothAmounts.after) })}
        </div>
      )}
    </>
  );

  /** 見せている結果をそのまま書く。 */
  const apply = async (output: "new" | "overwrite" | "replace", suffixOf: (s: string) => string, viewportIds: string[]): Promise<MorphResult | null> => {
    if (!source || !op || !ready) return null;
    if (computed?.kind === "islands" && choice) {
      if (op === "islandsSmall" && unit) localStorage.setItem(MIN_KEY + unit, minText);
      const suffix = op === "islandsSmall" ? `${t("roiMgr.morphOp.islandsSmall")} ${min} ${t(`roiMgr.sizeUnit.${unit}`)}` : t("roiMgr.morphOp.islandsLargest");
      return writeResult(source, keptForeground(computed.islands.labels, choice.keep), { output, name: suffixOf(suffix), viewportIds });
    }
    if (computed?.kind !== "smooth") return null;
    const suffix = `${t(`roiMgr.smooth.${method}`)} ${size} ${source.unit}`;
    if (computed.sources.length === 1) return writeResult(source, computed.results[0], { output, name: suffixOf(suffix), viewportIds });
    let last: MorphResult | null = null;
    for (let i = 0; i < computed.sources.length; i++) {
      // 空になった塗りは書かずに残す（消してしまわない）。
      if (!computed.results[i].includes(1)) continue;
      last = await writeResult(computed.sources[i], computed.results[i], { output, name: `${computed.names[i]} (${suffix})`, viewportIds });
      if (last.status !== "ok") return last;
    }
    return last && last.status === "ok" && smoothAmounts ? { ...last, before: smoothAmounts.before, after: smoothAmounts.after } : last;
  };

  return { fields, ready, busy, apply, all: op === "smooth" && all, problem3d };
}

const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const head: CSSProperties = { width: 64, flex: "none", color: "#5a6672" };
const note: CSSProperties = { color: "#5a6672", fontSize: 12 };
