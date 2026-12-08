/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャ ▸ 整形…: 塗りの ROI 1 件に膨張・収縮・開・閉・穴埋め・凸包をかける。 */
import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import type { MorphDim, MorphOp } from "../viewer/morphology";
import { loadMorphSource, runMorph, type MorphAmount, type MorphSource, type MorphTarget } from "../viewer/roiMorphology";

const OPS: MorphOp[] = ["dilate", "erode", "open", "close", "fill", "hull"];
const PER_OBJECT_KEY = "graphy.morph.hullPerObject";

interface Props {
  target: MorphTarget;
  /** 元の塗りの ROI の名前（結果の名前の元）。 */
  name: string;
  viewportIds: string[];
  onDone: (segId: string) => void;
  onClose: () => void;
}

export function MorphologyDialog({ target, name, viewportIds, onDone, onClose }: Props) {
  const { t } = useI18n();
  const [source, setSource] = useState<MorphSource | null>(null);
  const [op, setOp] = useState<MorphOp>("dilate");
  const [radiusText, setRadiusText] = useState("3");
  const [dim, setDim] = useState<MorphDim>("3d");
  const [output, setOutput] = useState<"new" | "overwrite">("new");
  const [perObject, setPerObject] = useState(() => localStorage.getItem(PER_OBJECT_KEY) === "1");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const s = await loadMorphSource(target);
    setSource(s);
    if (!s) setMsg(t("roiMgr.opFailed"));
    else if (s.problem3d) setDim("2d");
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.maskId, target.segIndex]);

  const radius = Number(radiusText);
  const usesRadius = op !== "fill" && op !== "hull";
  const radiusOk = !usesRadius || (Number.isFinite(radius) && radius > 0);
  const unit = source?.unit ?? "mm";

  const amount = (a: MorphAmount) =>
    a.volumeMl === undefined ? t("roiMgr.morphVoxels", { n: a.voxels }) : `${a.volumeMl.toFixed(2)} mL`;

  const run = async () => {
    if (!source || busy || !radiusOk) return;
    setConfirming(false);
    setBusy(true);
    setMsg(t("roiMgr.morphRunning"));
    // 「処理中」を描いてから重い計算に入る。
    await new Promise((r) => setTimeout(r, 30));
    try {
      const opName = t(`roiMgr.morphOp.${op}`);
      const suffix = op === "hull"
        ? `${opName} ${dim === "3d" ? "3D" : "2D"}${perObject ? t("roiMgr.morphHullSuffixPerObject") : ""}`
        : usesRadius ? `${opName} ${radius} ${unit}` : opName;
      const res = await runMorph(source, { op, dim, radius, perObject, output, name: `${name} (${suffix})`, viewportIds });
      if (res.status !== "ok") {
        setMsg(t(res.status === "empty" ? "roiMgr.morphEmpty" : res.status === "partial" ? "roiMgr.morphPartial" : "roiMgr.opFailed"));
        return;
      }
      setMsg(t("roiMgr.morphDone", { before: amount(res.before), after: amount(res.after) }));
      onDone(res.segId);
      // 上書きした後の続けての実行は、書き換えた中身を読み直してから。
      if (output === "overwrite") await load();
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
        <label style={line}>
          <span style={head}>{t("roiMgr.morphKind")}</span>
          <select value={op} onChange={(e) => change(setOp)(e.target.value as MorphOp)} data-testid="morph-op">
            {OPS.map((o) => <option key={o} value={o}>{t(`roiMgr.morphOp.${o}`)}</option>)}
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
          <label><input type="radio" checked={dim === "3d"} disabled={!!source?.problem3d} onChange={() => change(setDim)("3d")} data-testid="morph-dim-3d" /> 3D</label>
          <label><input type="radio" checked={dim === "2d"} onChange={() => change(setDim)("2d")} data-testid="morph-dim-2d" /> {t("roiMgr.morph2d")}</label>
        </div>
        {source?.problem3d && <div style={note} data-testid="morph-3d-reason">{t(`roiMgr.morph3d.${source.problem3d}`)}</div>}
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
          <label><input type="radio" checked={output === "overwrite"} onChange={() => change(setOutput)("overwrite")} data-testid="morph-out-overwrite" /> {t("roiMgr.morphOverwrite")}</label>
        </div>
        {usesRadius && <div style={note}>{t("roiMgr.morphGridNote")}</div>}
        {msg && <div data-testid="morph-result">{msg}</div>}
        {confirming && (
          <div style={{ ...line, color: "#b3261e" }}>
            {t("roiMgr.morphConfirmText")}
            <button onClick={() => void run()} data-testid="morph-confirm">{t("roiMgr.morphConfirm")}</button>
          </div>
        )}
        <div style={{ ...line, justifyContent: "flex-end" }}>
          <button onClick={() => (output === "overwrite" ? setConfirming(true) : void run())}
            disabled={!source || busy || !radiusOk || confirming} data-testid="morph-run">{t("roiMgr.morphRun")}</button>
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
