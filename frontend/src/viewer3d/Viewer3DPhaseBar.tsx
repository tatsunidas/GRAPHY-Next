/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { exportPhaseMovie } from "./phaseMovieExport";
import { isLate } from "./playbackMeter";
import { useI18n } from "../i18n/i18n";
import type { PhaseBlockers, PhaseDirector, PhaseFailure } from "./phaseDirector";
import type { PhaseSource } from "./phaseVolumes";

/** 3D 窓の時相の操作（前後・スライダー・再生）。画素から作った物があるときは、破棄の同意を取ってから変える。 */
/** 動画書き出しの口。`block` があるときは書き出せない（理由の文言）。 */
export interface PhaseMovieHost {
  capture: () => Promise<Uint8Array | null>;
  encode: (zip: Uint8Array, fps: number) => Promise<Uint8Array>;
  save: (mp4: Uint8Array) => Promise<{ ok: boolean }>;
  block: string | null;
}

/** 位置の情報が先頭の時相と違う時相の位置合わせ（時相の番号 → 結果）。`running` は実行中の時相。 */
export interface PhaseRegState {
  running: number | null;
  fraction: number;
  results: Record<number, {
    applied: boolean;
    before: number | null;
    after: number | null;
    translationMm: readonly [number, number, number];
    eulerDeg: readonly [number, number, number];
    error?: string;
  }>;
}

export function Viewer3DPhaseBar({ director, sources, defaultFps, movie, registration }: { director: PhaseDirector; sources: PhaseSource[]; defaultFps: number; movie?: PhaseMovieHost; registration?: PhaseRegState }) {
  const { t } = useI18n();
  const st = useSyncExternalStore(director.subscribe, director.getState);
  const [fps, setFps] = useState(defaultFps);
  const [pending, setPending] = useState<{ index: number; blockers: PhaseBlockers } | null>(null);
  const [fail, setFail] = useState<PhaseFailure | null>(null);
  const [rec, setRec] = useState<{ done: number; total: number } | null>(null);
  // 動画書き出しの結果。3D の窓にはトーストの表示先が無いので、バー内に出す。成功は自動で消え、失敗は閉じるまで残す。
  const [exportMsg, setExportMsg] = useState<{ kind: "done" | "needs-ffmpeg" | "failed" } | null>(null);
  useEffect(() => {
    if (exportMsg?.kind !== "done") return;
    const id = window.setTimeout(() => setExportMsg(null), 4000);
    return () => window.clearTimeout(id);
  }, [exportMsg]);
  const abortRef = useRef<AbortController | null>(null);
  // 画素から作った物（面・ROI・中心線など）の増減は director には通知されないので、押せるかどうかを時々読み直す。
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 400);
    return () => window.clearInterval(id);
  }, []);
  // 押した瞬間にも確かめる（表示が古くても、物がある状態では書き出さない）。

  const runExport = async () => {
    if (!movie || rec) return;
    if (movie.block || director.blockersTotal() > 0) return;
    void director.preload();
    const ac = new AbortController();
    abortRef.current = ac;
    setFail(null);
    setPending(null);
    setExportMsg(null);
    setRec({ done: 0, total: director.getState().count });
    const r = await exportPhaseMovie({
      director,
      fps,
      capture: movie.capture,
      encode: movie.encode,
      save: movie.save,
      onProgress: (done, total) => setRec({ done, total }),
      signal: ac.signal,
    });
    abortRef.current = null;
    setRec(null);
    if (r.ok) setExportMsg({ kind: "done" });
    else if (r.reason === "needs-ffmpeg") setExportMsg({ kind: "needs-ffmpeg" });
    else if (r.reason !== "canceled") setExportMsg({ kind: "failed" });
  };
  const exportBlock = !movie ? null : movie.block ?? (director.blockersTotal() > 0 ? t("viewer3d.phase.export.derived") : null);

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
      {st.playing && st.actualFps !== null && (() => {
        const late = isLate(st.actualFps, fps);
        return (
          <span
            data-testid="viewer3d-phase-actual"
            data-late={late ? "1" : "0"}
            data-fps={st.actualFps.toFixed(2)}
            title={late ? t("viewer3d.phase.actual.lateTitle", { ms: Math.round(1000 / st.actualFps) }) : undefined}
            style={{ color: late ? "#ffb36b" : "#9aa4b2" }}
          >
            {late ? t("viewer3d.phase.actual.late", { fps: st.actualFps.toFixed(1), set: fps }) : t("viewer3d.phase.actual", { fps: st.actualFps.toFixed(1) })}
          </span>
        );
      })()}
      {movie && (
        <button
          style={{ ...btn, opacity: exportBlock ? 0.5 : 1 }}
          data-testid="viewer3d-phase-export"
          title={exportBlock ?? t("viewer3d.phase.export.title")}
          disabled={!!exportBlock || !!rec || st.busy}
          onClick={() => void runExport()}
        >
          🎞 {t("viewer3d.phase.export")}
        </button>
      )}
      {rec && (
        <div data-testid="viewer3d-phase-export-progress" data-done={rec.done} data-total={rec.total} style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ background: "#101418", border: "1px solid #2f3942", borderRadius: 6, padding: "14px 20px", color: "#e6eaee", textAlign: "center" }}>
            <div style={{ marginBottom: 8 }}>{t("viewer3d.phase.export.progress", { n: rec.done, total: rec.total })}</div>
            <button style={btn} data-testid="viewer3d-phase-export-cancel" onClick={() => abortRef.current?.abort()}>{t("viewer3d.phase.export.cancel")}</button>
          </div>
        </div>
      )}
      {registration && registration.running !== null && (
        <span data-testid="viewer3d-phase-registering" style={{ color: "#ffb36b" }}>
          {t("viewer3d.phase.registering", { label: sources[registration.running]?.label ?? "", pct: Math.round(registration.fraction * 100) })}
        </span>
      )}
      {registration && registration.running === null && Object.keys(registration.results).length > 0 && (() => {
        const entries = Object.entries(registration.results).map(([k, r]) => ({ i: Number(k), r }));
        const lines = entries.map(({ i, r }) => {
          const name = sources[i]?.label ?? `T${i + 1}`;
          const ncc = r.before !== null && r.after !== null ? ` NCC ${r.before.toFixed(3)}→${r.after.toFixed(3)}` : "";
          if (r.error) return t("viewer3d.phase.register.failed", { label: name, error: r.error });
          if (!r.applied) return t("viewer3d.phase.register.identity", { label: name }) + ncc;
          const mm = Math.hypot(...r.translationMm);
          const deg = Math.hypot(...r.eulerDeg);
          return t("viewer3d.phase.register.applied", { label: name, mm: mm.toFixed(1), deg: deg.toFixed(1) }) + ncc;
        });
        return (
          <span data-testid="viewer3d-phase-registered" data-count={entries.length} data-applied={entries.filter((e) => e.r.applied).length} data-shift-mm={(entries.find((e) => e.r.applied) ? Math.hypot(...entries.find((e) => e.r.applied)!.r.translationMm) : 0).toFixed(2)} title={lines.join("\n")} style={{ color: "#9aa4b2" }}>
            {t("viewer3d.phase.register.summary", { n: entries.length, applied: entries.filter((e) => e.r.applied).length })}
          </span>
        );
      })()}
      {st.preloading && <span data-testid="viewer3d-phase-loading" style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.loading", { n: st.loaded, total: st.count })}</span>}
      {st.busy && !st.preloading && <span style={{ color: "#9aa4b2" }}>{t("viewer3d.phase.switching")}</span>}
      {fail && (
        <span data-testid="viewer3d-phase-fail" style={{ color: "#ff9a8a" }}>
          {fail.reason === "grid-mismatch" ? t("viewer3d.phase.fail.grid-mismatch", { diff: fail.diff.join("・") }) : t("viewer3d.phase.fail.failed")}
        </span>
      )}
      {exportMsg && (
        <span data-testid="viewer3d-phase-export-msg" data-kind={exportMsg.kind} style={{ color: exportMsg.kind === "done" ? "#8fd19e" : "#ff9a8a" }}>
          {t(exportMsg.kind === "done" ? "viewer3d.phase.export.done" : exportMsg.kind === "needs-ffmpeg" ? "viewer3d.phase.export.needsFfmpeg" : "viewer3d.phase.export.failed")}
          <button data-testid="viewer3d-phase-export-msg-close" title={t("common.close")} aria-label={t("common.close")} onClick={() => setExportMsg(null)} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", marginLeft: 6 }}>×</button>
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
