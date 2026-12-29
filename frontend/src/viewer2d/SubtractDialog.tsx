/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 差（A − B）。A と B の名前と量を見てから実行する。結果は新しい塗り ROI。 */
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { loadSubtraction, type Subtraction } from "../viewer/maskRowOps";
import { writeNewMask, type MorphAmount, type MorphOperand } from "../viewer/roiMorphology";

export interface SubtractChoice {
  operand: MorphOperand;
  name: string;
  /** 初めの A を決めるための量（画素数）。 */
  voxels: () => Promise<number>;
}

interface Props {
  choices: SubtractChoice[];
  viewportIds: () => string[];
  onDone: (segId: string) => void;
  onClose: () => void;
}

export default function SubtractDialog({ choices, viewportIds, onDone, onClose }: Props) {
  const { t } = useI18n();
  const [a, setA] = useState<number | null>(null);
  const [state, setState] = useState<Subtraction | "series" | "failed" | null>(null);
  const [busy, setBusy] = useState(false);

  // 初めの A は、選んだ中で量が最大のもの。
  useEffect(() => {
    let off = false;
    void Promise.all(choices.map((c) => c.voxels())).then((n) => {
      if (!off) setA(n.indexOf(Math.max(...n)));
    });
    return () => { off = true; };
  }, [choices]);

  useEffect(() => {
    if (a === null) return;
    let off = false;
    setState(null);
    loadSubtraction(choices[a].operand, choices.filter((_, i) => i !== a).map((c) => c.operand))
      .then((r) => { if (!off) setState(r ?? "failed"); })
      .catch((e) => {
        console.warn("[subtract]", e);
        if (!off) setState("failed");
      });
    return () => { off = true; };
  }, [a, choices]);

  const bs = a === null ? [] : choices.filter((_, i) => i !== a);
  const name = a === null ? "" : `${choices[a].name} − ${bs.length === 1 ? bs[0].name : t("roiOps.subtract.others", { name: bs[0].name, n: bs.length - 1 })}`;
  const amount = (m: MorphAmount) => (m.volumeMl === undefined ? t("roiOps.voxels", { n: m.voxels }) : `${m.volumeMl.toFixed(2)} mL`);
  const ready = typeof state === "object" && state !== null ? state : null;
  const empty = ready !== null && ready.out.voxels === 0;

  const run = async () => {
    if (!ready || empty) return;
    setBusy(true);
    try {
      const id = await writeNewMask(ready.src, ready.result, name, viewportIds());
      if (!id) return setState("failed");
      onDone(id);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" data-testid="subtract-dialog" style={panel}>
      <div style={{ fontWeight: 600, color: "#0b5cad", marginBottom: 6 }}>{t("roiOps.subtract.title")}</div>
      <div style={row}>
        <span style={label}>{t("roiOps.subtract.a")}</span>
        <select value={a ?? ""} onChange={(e) => setA(Number(e.target.value))} data-testid="subtract-a" disabled={a === null}>
          {choices.map((c, i) => <option key={i} value={i}>{c.name}</option>)}
        </select>
        {choices.length === 2 && (
          <button type="button" onClick={() => setA((v) => (v === 0 ? 1 : 0))} data-testid="subtract-swap">⇅ {t("roiOps.subtract.swap")}</button>
        )}
      </div>
      <div style={row}>
        <span style={label}>{t("roiOps.subtract.b")}</span>
        <span data-testid="subtract-b">{bs.map((c) => c.name).join(", ")}</span>
      </div>
      {bs.length > 1 && <div style={hint}>{t("roiOps.subtract.unionFirst")}</div>}
      <hr />
      {state === null && <div style={hint}>{t("roiOps.busy")}</div>}
      {state === "series" && <div role="alert" style={error} data-testid="subtract-error">{t("roiOps.subtract.series")}</div>}
      {state === "failed" && <div role="alert" style={error} data-testid="subtract-error">{t("roiOps.failed")}</div>}
      {ready && (
        <div data-testid="subtract-preview" data-a={ready.a.voxels} data-overlap={ready.overlap.voxels} data-result={ready.out.voxels}>
          <div>{t("roiOps.subtract.preview", { a: amount(ready.a), overlap: amount(ready.overlap), result: amount(ready.out) })}</div>
          {empty ? (
            <div role="alert" style={error}>{t("roiOps.subtract.empty")}</div>
          ) : (
            <div style={hint}>{t("roiOps.subtract.result", { name })}</div>
          )}
        </div>
      )}
      <div style={{ ...row, justifyContent: "flex-end" }}>
        <button type="button" onClick={() => void run()} disabled={!ready || empty || busy} data-testid="subtract-run">{t("roiOps.run")}</button>
        <button type="button" onClick={onClose} data-testid="subtract-close">{t("common.close")}</button>
      </div>
    </div>
  );
}

const panel: React.CSSProperties = {
  position: "fixed", top: 110, right: 290, width: 380, zIndex: 70, background: "#fff", border: "1px solid #cfd8e2",
  borderRadius: 8, boxShadow: "0 8px 28px rgba(0,0,0,0.18)", padding: 12, fontSize: 12, color: "#222",
};
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, padding: "3px 0", flexWrap: "wrap" };
const label: React.CSSProperties = { width: 70, color: "#5a6672" };
const hint: React.CSSProperties = { color: "#6b7682", fontSize: 11, padding: "2px 0" };
const error: React.CSSProperties = { color: "#b3261e", padding: "2px 0" };
