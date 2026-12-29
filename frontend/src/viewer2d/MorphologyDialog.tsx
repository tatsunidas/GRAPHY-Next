/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャ ▸ 整形…: 選んだ塗り・面の図形の和に膨張・収縮・開・閉・穴埋め・凸包・島の除去・平滑化をかける。 */
import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { MorphDim, MorphOp } from "../viewer/morphology";
import { loadMorphSource, runMorph, type MorphAmount, type MorphOperand, type MorphSource } from "../viewer/roiMorphology";
import type { Connectivity } from "../viewer/islands";
import { FILTER_OPS, isFilterOp, useShapeFilter, type FilterOp } from "./useShapeFilter";

const OPS: MorphOp[] = ["dilate", "erode", "open", "close", "fill", "hull"];
const PER_OBJECT_KEY = "graphy.morph.hullPerObject";

interface Props {
  operands: MorphOperand[];
  /** 対象にロックした図形があるか（置き換えは元を消すので選べない）。 */
  locked: boolean;
  /** 最初の ROI の名前（結果の名前の元）。 */
  name: string;
  viewportIds: string[];
  /** 島のつながり方（演算の並びの「連結」と同じ値）。 */
  conn?: Connectivity;
  onConn?: (c: Connectivity) => void;
  /** 表示中の塗り ROI（「表示中の塗り全部」の対象）。 */
  visiblePainted?: ReadonlyArray<{ operand: MorphOperand; name: string }>;
  onDone: (segId: string) => void;
  onClose: () => void;
}

export function MorphologyDialog({ operands, locked, name: first, viewportIds, conn = 26, onConn = () => {}, visiblePainted = [], onDone, onClose }: Props) {
  const { t } = useI18n();
  const [source, setSource] = useState<MorphSource | null>(null);
  const [op, setOp] = useState<MorphOp | FilterOp>("dilate");
  const [radiusText, setRadiusText] = useState("3");
  const [dim, setDim] = useState<MorphDim>("3d");
  const [output, setOutput] = useState<"new" | "overwrite" | "replace">("new");
  const [perObject, setPerObject] = useState(() => localStorage.getItem(PER_OBJECT_KEY) === "1");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const paintedCount = operands.filter((o) => o.kind === "painted").length;
  const single = operands.length === 1 && paintedCount === 1;
  const name = operands.length > 1 ? `${first} ${t("roiMgr.morphOthers", { n: operands.length - 1 })}` : first;

  const load = async () => {
    const s = await loadMorphSource(operands);
    if (!s || s === "series") {
      setSource(null);
      setMsg(t(s === "series" ? "roiMgr.morphSeries" : "roiMgr.opFailed"));
      return;
    }
    setSource(s);
    if (s.problem3d) setDim("2d");
  };
  useEffect(() => {
    void load();
    // 対象は開いたときのもの（呼び出し側が固定して渡す）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filterOp = isFilterOp(op) ? op : null;
  const filter = useShapeFilter({
    op: filterOp, source, dim, conn, onConn, visiblePainted: single ? visiblePainted : [],
    onChange: () => { setConfirming(false); setMsg(null); },
  });
  const radius = Number(radiusText);
  const usesRadius = !filterOp && op !== "fill" && op !== "hull";
  const radiusOk = !usesRadius || (Number.isFinite(radius) && radius > 0);
  const unit = source?.unit ?? "mm";

  const amount = (a: MorphAmount) =>
    a.volumeMl === undefined ? t("roiMgr.morphVoxels", { n: a.voxels }) : `${a.volumeMl.toFixed(2)} mL`;

  const run = async () => {
    if (!source || busy || !radiusOk || (filterOp && !filter.ready)) return;
    setConfirming(false);
    setBusy(true);
    setMsg(t("roiMgr.morphRunning"));
    // 「処理中」を描いてから重い計算に入る。
    await new Promise((r) => setTimeout(r, 30));
    try {
      const named = (suffix: string) => `${name} (${suffix})`;
      let res;
      if (isFilterOp(op)) res = await filter.apply(output, named, viewportIds);
      else {
        const opName = t(`roiMgr.morphOp.${op}`);
        const suffix = op === "hull"
          ? `${opName} ${dim === "3d" ? "3D" : "2D"}${perObject ? t("roiMgr.morphHullSuffixPerObject") : ""}`
          : usesRadius ? `${opName} ${radius} ${unit}` : opName;
        res = await runMorph(source, { op, dim, radius, perObject, output, name: named(suffix), viewportIds });
      }
      if (!res) return;
      if (res.status !== "ok") {
        setMsg(t(res.status === "empty" ? "roiMgr.morphEmpty" : res.status === "partial" ? "roiMgr.morphPartial" : "roiMgr.opFailed"));
        return;
      }
      setMsg(t("roiMgr.morphDone", { before: amount(res.before), after: amount(res.after) }));
      onDone(res.segId);
      // 上書きした後の続けての実行は、書き換えた中身を読み直してから。
      if (output === "overwrite") await load();
      // 置き換えた後は元が無いので、続けて実行できない。
      if (output === "replace") setSource(null);
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    setConfirming(false);
    setMsg(null);
    set(v);
  };

  return (
    <div style={backdrop}>
      <div style={box} role="dialog" aria-label={t("roiMgr.morphTitle")} data-testid="morph-dialog">
        <div style={{ fontWeight: 600 }}>{t("roiMgr.morphTitle")}: {name}</div>
        <div style={note} data-testid="morph-inputs">{t("roiMgr.morphInputs", { painted: paintedCount, shapes: operands.length - paintedCount })}</div>
        <label style={line}>
          <span style={head}>{t("roiMgr.morphKind")}</span>
          <select value={op} onChange={(e) => change(setOp)(e.target.value as MorphOp | FilterOp)} data-testid="morph-op">
            {[...OPS, ...FILTER_OPS].map((o) => <option key={o} value={o}>{t(`roiMgr.morphOp.${o}`)}</option>)}
          </select>
        </label>
        {usesRadius && (
          <label style={line}>
            <span style={head}>{t("roiMgr.morphRadius")}</span>
            <input type="number" min="0" step="0.5" value={radiusText} style={{ width: 80 }}
              onChange={(e) => change(setRadiusText)(e.target.value)} data-testid="morph-radius" />
            {unit}
          </label>
        )}
        <div style={line}>
          <span style={head}>{t("roiMgr.morphDim")}</span>
          <label><input type="radio" checked={dim === "3d" && !(filterOp && filter.problem3d)} disabled={filterOp ? !!filter.problem3d : !!source?.problem3d} onChange={() => change(setDim)("3d")} data-testid="morph-dim-3d" /> 3D</label>
          <label><input type="radio" checked={dim === "2d" || !!(filterOp && filter.problem3d)} onChange={() => change(setDim)("2d")} data-testid="morph-dim-2d" /> {t("roiMgr.morph2d")}</label>
        </div>
        {!filterOp && source?.problem3d && <div style={note} data-testid="morph-3d-reason">{t(`roiMgr.morph3d.${source.problem3d}`)}</div>}
        {filter.fields}
        {op === "hull" && (
          <div style={line}>
            <span style={head} />
            <label>
              <input type="checkbox" checked={perObject} data-testid="morph-hull-per-object"
                onChange={(e) => {
                  localStorage.setItem(PER_OBJECT_KEY, e.target.checked ? "1" : "0");
                  change(setPerObject)(e.target.checked);
                }} /> {t("roiMgr.morphHullPerObject")}
            </label>
          </div>
        )}
        <div style={line}>
          <span style={head}>{t("roiMgr.morphOutput")}</span>
          <label><input type="radio" checked={output === "new"} onChange={() => change(setOutput)("new")} data-testid="morph-out-new" /> {t("roiMgr.morphNew")}</label>
        </div>
        <div style={line}>
          <span style={head} />
          {single
            ? <label><input type="radio" checked={output === "overwrite"} onChange={() => change(setOutput)("overwrite")} data-testid="morph-out-overwrite" /> {t("roiMgr.morphOverwrite")}</label>
            : <label><input type="radio" checked={output === "replace"} disabled={locked} onChange={() => change(setOutput)("replace")} data-testid="morph-out-replace" /> {t("roiMgr.morphReplace")}</label>}
        </div>
        {!single && locked && <div style={note} data-testid="morph-locked">{t("roiMgr.morphLocked")}</div>}
        {usesRadius && <div style={note}>{t("roiMgr.morphGridNote")}</div>}
        {msg && <div data-testid="morph-result">{msg}</div>}
        {confirming && (
          <div style={{ ...line, color: "#b3261e" }}>
            {t(output === "replace" ? "roiMgr.morphReplaceConfirmText" : "roiMgr.morphConfirmText")}
            <button onClick={() => void run()} data-testid="morph-confirm">{t("roiMgr.morphConfirm")}</button>
          </div>
        )}
        <div style={{ ...line, justifyContent: "flex-end" }}>
          <button onClick={() => (output === "new" ? void run() : setConfirming(true))}
            disabled={!source || busy || !radiusOk || confirming || (!!filterOp && !filter.ready)} data-testid="morph-run">{t("roiMgr.morphRun")}</button>
          <button onClick={onClose} disabled={busy} data-testid="morph-close">{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}

const backdrop: CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.25)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center" };
const box: CSSProperties = { background: "#fff", color: "#1f2933", borderRadius: 8, padding: 14, width: 380, display: "flex", flexDirection: "column", gap: 8, fontSize: 13, boxShadow: "0 8px 30px rgba(0,0,0,0.35)" };
const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const head: CSSProperties = { width: 64, flex: "none", color: "#5a6672" };
const note: CSSProperties = { color: "#5a6672", fontSize: 12 };
