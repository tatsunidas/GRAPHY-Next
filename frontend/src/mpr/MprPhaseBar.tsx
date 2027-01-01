/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** MPR と Slicer の下に出す時相の帯（時相が 2 つ以上あるときだけ）。 */
import { useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n/i18n";
import type { PhaseDirector, PhaseFailure } from "../viewer/phaseDirector";
import type { PhaseSource } from "../viewer/phaseVolumes";

export function MprPhaseBar({ director, sources, defaultFps, idPrefix = "mpr" }: { director: PhaseDirector; sources: PhaseSource[]; defaultFps: number; idPrefix?: "mpr" | "slicer" }) {
  const { t } = useI18n();
  const st = useSyncExternalStore(director.subscribe, director.getState);
  const [fps, setFps] = useState(defaultFps);
  const [fail, setFail] = useState<PhaseFailure | null>(null);

  const go = async (index: number) => {
    void director.preload(); // 最初の操作で先読みを始める（開いただけでは読まない）
    setFail(null);
    const r = await director.goTo(index);
    if (!r.ok && (r.reason === "grid-mismatch" || r.reason === "failed")) setFail(r);
  };
  const playBlock = !st.hold
    ? t("viewer3d.phase.cannotPlay.notHeld")
    : st.preloading || st.loaded < st.count
      ? t("viewer3d.phase.cannotPlay.loading")
      : null;
  const play = () => {
    if (st.playing) return director.stop();
    // 先読みの前は、押した時点で読み込みを始め、終わったら再生する。
    if (st.loaded < st.count) void director.preload().then(() => director.play(fps));
    else director.play(fps);
  };

  return (
    <div data-testid={`${idPrefix}-phase-bar`} style={bar}>
      <button style={btn} data-testid={`${idPrefix}-phase-play`} aria-label={t(st.playing ? "viewer3d.phase.stop" : "viewer3d.phase.play")}
        title={st.playing ? t("viewer3d.phase.stop") : st.hold ? t("viewer3d.phase.play") : (playBlock ?? "")}
        disabled={!st.playing && (!st.hold || st.preloading)} onClick={play}>
        {st.playing ? "■" : "▶"}
      </button>
      <button style={btn} data-testid={`${idPrefix}-phase-prev`} title={t("viewer3d.phase.prev")} aria-label={t("viewer3d.phase.prev")} disabled={st.busy || st.index <= 0} onClick={() => void go(st.index - 1)}>◀|</button>
      <button style={btn} data-testid={`${idPrefix}-phase-next`} title={t("viewer3d.phase.next")} aria-label={t("viewer3d.phase.next")} disabled={st.busy || st.index >= st.count - 1} onClick={() => void go(st.index + 1)}>|▶</button>
      <span data-testid={`${idPrefix}-phase-pos`} data-index={st.index} data-count={st.count} style={{ fontWeight: 700 }}>
        {t("viewer3d.phase.label")} {st.index + 1} / {st.count}
      </span>
      <input type="range" data-testid={`${idPrefix}-phase-slider`} aria-label={t("viewer3d.phase.label")} min={0} max={Math.max(0, st.count - 1)} value={st.index}
        disabled={st.busy} onChange={(e) => void go(Number(e.target.value))} style={{ width: 320 }} />
      <span data-testid={`${idPrefix}-phase-label`} style={{ color: "#ffb36b" }}>{sources[st.index]?.label ?? ""}</span>
      <label style={{ color: "#9aa4b2" }}>
        {t("viewer3d.phase.fps")}{" "}
        <input type="number" data-testid={`${idPrefix}-phase-fps`} min={1} max={30} value={fps} style={{ width: 48 }}
          onChange={(e) => {
            const v = Math.min(30, Math.max(1, Number(e.target.value) || 1));
            setFps(v);
            director.setFps(v);
          }} />
      </label>
      {st.playing && st.actualFps !== null && (
        <span data-testid={`${idPrefix}-phase-actual`} data-fps={st.actualFps.toFixed(2)} style={{ color: "#9aa4b2" }}>
          {t("viewer3d.phase.actual", { fps: st.actualFps.toFixed(1) })}
        </span>
      )}
      {st.preloading && <span style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.loading", { n: st.loaded, total: st.count })}</span>}
      {!st.hold && <span data-testid={`${idPrefix}-phase-not-held`} style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.cannotPlay.notHeld")}</span>}
      {fail && (
        <span data-testid={`${idPrefix}-phase-fail`} role="alert" style={{ color: "#ff9a8a" }}>
          {fail.reason === "grid-mismatch" ? t("viewer3d.phase.fail.grid-mismatch", { diff: fail.diff.join("・") }) : t("viewer3d.phase.fail.failed")}
        </span>
      )}
    </div>
  );
}

const bar: React.CSSProperties = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "6px 12px", background: "#14171c", borderTop: "1px solid #2c323a", fontSize: 12, color: "#e6eaee" };
const btn: React.CSSProperties = { background: "#1e252c", color: "#e6eaee", border: "1px solid #2f3942", borderRadius: 4, padding: "2px 10px", cursor: "pointer", fontSize: 12 };
