/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 内視鏡の動画（始点 → 終点）を保存するダイアログ。撮っている間は、ウィンドウのほかの操作を受けない。 */
import { useEffect, useRef, useState } from "react";
import { encodeFramesMp4 } from "../api";
import { desktop } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";
import type { EndoController } from "../viewer/endoscopy";
import { downloadBytes } from "../viewer/xaFrameExport";
import { MOVIE_FPS_MAX, MOVIE_FPS_MIN, MOVIE_SEC_MAX, MOVIE_SEC_MIN, defaultMovieSeconds, exportFlyMovie, flyFrameArcs, type FlyMovieResult } from "./recordFly";

async function saveBytes(bytes: Uint8Array, name: string, mime: string, ext: string): Promise<{ ok: boolean }> {
  const d = desktop();
  if (d?.saveFile) return { ok: (await d.saveFile({ defaultName: name, bytes, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })).ok };
  downloadBytes(bytes, name, mime);
  return { ok: true };
}

export function RecordDialog({ ctrl, speedPct, lengthMm, capture, onClose }: { ctrl: EndoController; speedPct: number; lengthMm: number; capture: () => Promise<Uint8Array | null>; onClose: () => void }) {
  const { t } = useI18n();
  const [seconds, setSeconds] = useState(() => defaultMovieSeconds(speedPct));
  const [fps, setFps] = useState(30);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<FlyMovieResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const busy = progress !== null && result === null;
  const frames = flyFrameArcs(lengthMm, seconds, fps).length;

  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async () => {
    const ac = new AbortController();
    abortRef.current = ac;
    setResult(null);
    setProgress({ done: 0, total: frames });
    const r = await exportFlyMovie({
      ctrl,
      seconds,
      fps,
      capture,
      encode: encodeFramesMp4,
      save: (mp4) => saveBytes(mp4, "virtual-endoscopy.mp4", "video/mp4", "mp4"),
      onProgress: (done, total) => setProgress({ done, total }),
      signal: ac.signal,
    });
    setResult(r);
  };
  const message = !result
    ? null
    : result.ok
      ? t("virtualEndo.movie.done")
      : t(`virtualEndo.movie.${result.reason === "needs-ffmpeg" ? "needsFfmpeg" : result.reason === "canceled" ? "canceled" : result.reason === "save-failed" ? "saveFailed" : result.reason === "encode-failed" ? "encodeFailed" : "captureFailed"}`);

  return (
    <div style={backdrop} data-testid="ve-movie-dialog" data-busy={busy ? "1" : "0"} data-result={result ? (result.ok ? "ok" : result.reason) : ""}>
      <div style={box} role="dialog" aria-label={t("virtualEndo.movie.title")}>
        <strong>{t("virtualEndo.movie.title")}</strong>
        <div style={hint}>{t("virtualEndo.movie.hint")}</div>
        <label style={row}>
          <span style={{ flex: 1 }}>{t("virtualEndo.movie.seconds")}</span>
          <input type="number" style={input} min={MOVIE_SEC_MIN} max={MOVIE_SEC_MAX} value={seconds} disabled={busy} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setSeconds(Math.min(MOVIE_SEC_MAX, Math.max(MOVIE_SEC_MIN, e.target.valueAsNumber)))} data-testid="ve-movie-seconds" />
        </label>
        <label style={row}>
          <span style={{ flex: 1 }}>{t("virtualEndo.movie.fps")}</span>
          <input type="number" style={input} min={MOVIE_FPS_MIN} max={MOVIE_FPS_MAX} value={fps} disabled={busy} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setFps(Math.min(MOVIE_FPS_MAX, Math.max(MOVIE_FPS_MIN, e.target.valueAsNumber)))} data-testid="ve-movie-fps" />
        </label>
        <div style={hint} data-testid="ve-movie-frames" data-n={frames}>
          {t("virtualEndo.movie.frames", { n: frames })}
        </div>
        {progress && (
          <div>
            <progress style={{ width: "100%" }} value={progress.done} max={progress.total} data-testid="ve-movie-progress" data-done={progress.done} />
            <div style={hint}>{busy ? (progress.done < progress.total ? t("virtualEndo.movie.capturing", { done: progress.done, total: progress.total }) : t("virtualEndo.movie.encoding")) : ""}</div>
          </div>
        )}
        {message && (
          <div style={result?.ok ? okMsg : errMsg} role={result?.ok ? "status" : "alert"} data-testid="ve-movie-message">
            {message}
          </div>
        )}
        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {result && !result.ok && result.reason === "needs-ffmpeg" && (
            <button style={btn} onClick={() => void saveBytes(result.zip, "virtual-endoscopy-frames.zip", "application/zip", "zip")} data-testid="ve-movie-save-zip">
              {t("virtualEndo.movie.saveZip")}
            </button>
          )}
          {busy ? (
            <button style={btn} onClick={() => abortRef.current?.abort()} data-testid="ve-movie-cancel">
              {t("virtualEndo.movie.cancel")}
            </button>
          ) : (
            <>
              <button style={btn} onClick={onClose} data-testid="ve-movie-close">
                {t("virtualEndo.movie.close")}
              </button>
              <button style={primary} onClick={() => void start()} data-testid="ve-movie-start">
                {t("virtualEndo.movie.start")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = { position: "fixed", inset: 0, zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: 60, background: "rgba(0,0,0,0.25)" };
const box: React.CSSProperties = { width: 340, display: "flex", flexDirection: "column", gap: 8, padding: 14, background: "#14181c", border: "1px solid #3a444e", borderRadius: 8, color: "#e6eaee", fontSize: 13 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const input: React.CSSProperties = { width: 70, background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 4, padding: "2px 6px", fontSize: 12 };
const hint: React.CSSProperties = { fontSize: 11, color: "#8b96a1", lineHeight: 1.5 };
const btn: React.CSSProperties = { background: "#1c2228", color: "#e6eaee", border: "1px solid #3a444e", borderRadius: 5, padding: "4px 12px", cursor: "pointer", fontSize: 12 };
const primary: React.CSSProperties = { ...btn, background: "#ff6900", borderColor: "#ff6900", color: "#000", fontWeight: 600 };
const okMsg: React.CSSProperties = { fontSize: 12, color: "#9be0a8" };
const errMsg: React.CSSProperties = { fontSize: 12, color: "#f0b4b4", whiteSpace: "pre-line" };
