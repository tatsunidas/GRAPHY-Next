/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import type { PhaseBlockers, PhaseDirector, PhaseFailure } from "./phaseDirector";
import type { PhaseSource } from "./phaseVolumes";

/** 3D 窓の時相の操作（前後・スライダー・再生）。画素から作った物があるときは、破棄の同意を取ってから変える。 */
export function Viewer3DPhaseBar({ director, sources, defaultFps }: { director: PhaseDirector; sources: PhaseSource[]; defaultFps: number }) {
  const { t } = useI18n();
  const st = useSyncExternalStore(director.subscribe, director.getState);
  const [fps, setFps] = useState(defaultFps);
  const [pending, setPending] = useState<{ index: number; blockers: PhaseBlockers } | null>(null);
  const [fail, setFail] = useState<PhaseFailure | null>(null);

  const go = async (index: number, discard = false) => {
    void director.preload(); // 最初の操作で先読みを始める（開いただけでは読まない）
    setFail(null);
    const r = await director.goTo(index, { discard });
    if (r.ok) {
      setPending(null);
    } else if (r.reason === "blocked") {
      setPending({ index, blockers: r.blockers });
    } else if (r.reason === "grid-mismatch" || r.reason === "failed") {
      setPending(null);
      setFail(r);
    }
  };

  const playBlock = director.getState().hold
    ? st.preloading || st.loaded < st.count
      ? t("viewer3d.phase.cannotPlay.loading")
      : director.blockersTotal() > 0
        ? t("viewer3d.phase.cannotPlay.derived")
        : null
    : t("viewer3d.phase.cannotPlay.notHeld");
  const label = sources[st.index]?.label ?? "";
  const btn: React.CSSProperties = { background: "#1e252c", color: "#e6eaee", border: "1px solid #2f3942", borderRadius: 4, padding: "2px 9px", cursor: "pointer", fontSize: 12 };

  return (
    <div data-testid="viewer3d-phase-bar" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "4px 12px", background: "#101418", borderBottom: "1px solid #23292f", fontSize: 12 }}>
      <span style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.label")}</span>
      <button style={btn} data-testid="viewer3d-phase-prev" title={t("viewer3d.phase.prev")} disabled={st.busy || st.index <= 0} onClick={() => void go(st.index - 1)}>◀</button>
      <input
        type="range"
        data-testid="viewer3d-phase-slider"
        min={0}
        max={Math.max(0, st.count - 1)}
        value={st.index}
        disabled={st.busy}
        onChange={(e) => void go(Number(e.target.value))}
        style={{ width: 180 }}
      />
      <button style={btn} data-testid="viewer3d-phase-next" title={t("viewer3d.phase.next")} disabled={st.busy || st.index >= st.count - 1} onClick={() => void go(st.index + 1)}>▶</button>
      <span data-testid="viewer3d-phase-pos" data-index={st.index} data-count={st.count}>{st.index + 1} / {st.count}</span>
      <span data-testid="viewer3d-phase-label" style={{ color: "#ffb36b" }}>{label}</span>
      <button
        style={{ ...btn, opacity: playBlock && !st.playing ? 0.5 : 1 }}
        data-testid="viewer3d-phase-play"
        title={st.playing ? t("viewer3d.phase.stop") : (playBlock ?? t("viewer3d.phase.play"))}
        disabled={!st.playing && !!playBlock}
        onClick={() => {
          if (st.playing) director.stop();
          else director.play(fps);
        }}
      >
        {st.playing ? "■ " + t("viewer3d.phase.stop") : "▶ " + t("viewer3d.phase.play")}
      </button>
      <label style={{ color: "#9aa4b2" }}>
        {t("viewer3d.phase.fps")}{" "}
        <input
          type="number"
          data-testid="viewer3d-phase-fps"
          min={1}
          max={30}
          value={fps}
          onChange={(e) => {
            const v = Math.min(30, Math.max(1, Number(e.target.value) || 1));
            setFps(v);
            director.setFps(v);
          }}
          style={{ width: 48 }}
        />
      </label>
      {st.preloading && <span data-testid="viewer3d-phase-loading" style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.loading", { n: st.loaded, total: st.count })}</span>}
      {st.busy && !st.preloading && <span style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.switching")}</span>}
      {fail && (
        <span data-testid="viewer3d-phase-fail" style={{ color: "#ff9a8a" }}>
          {fail.reason === "grid-mismatch" ? t("viewer3d.phase.fail.grid-mismatch", { diff: fail.diff.join("・") }) : t("viewer3d.phase.fail.failed")}
        </span>
      )}
      {pending && (
        <div data-testid="viewer3d-phase-blocked" style={{ flexBasis: "100%", background: "#2a220f", border: "1px solid #5a4a2a", borderRadius: 4, padding: "6px 10px", color: "#ffd27a" }}>
          <div>{t("viewer3d.phase.blocked.title")}</div>
          <ul style={{ margin: "4px 0 4px 18px", padding: 0 }}>
            {pending.blockers.objects > 0 && <li>{t("viewer3d.phase.blocked.objects", { n: pending.blockers.objects })}</li>}
            {pending.blockers.measurements > 0 && <li>{t("viewer3d.phase.blocked.measurements", { n: pending.blockers.measurements })}</li>}
            {pending.blockers.endo && <li>{t("viewer3d.phase.blocked.endo")}</li>}
            {pending.blockers.bone && <li>{t("viewer3d.phase.blocked.bone")}</li>}
          </ul>
          <div style={{ color: "#c9b27a", marginBottom: 6 }}>{t("viewer3d.phase.blocked.note")}</div>
          <button style={btn} data-testid="viewer3d-phase-discard" onClick={() => void go(pending.index, true)}>{t("viewer3d.phase.blocked.go")}</button>{" "}
          <button style={btn} data-testid="viewer3d-phase-keep" onClick={() => setPending(null)}>{t("viewer3d.phase.blocked.cancel")}</button>
        </div>
      )}
    </div>
  );
}
