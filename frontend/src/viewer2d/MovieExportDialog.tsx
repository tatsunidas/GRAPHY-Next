/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { ProgressBar } from "../viewer/ProgressBar";
import { MAX_SCALE } from "../viewer/imageExport";
import { MOVIE_FPS_MAX, MOVIE_FPS_MIN, MOVIE_MAX_FRAMES, movieFrames, type MovieBlock, type MovieDirection } from "../viewer/movieExport";

export interface MovieExportOptions {
  /** コマを並べる方向。indices はこの方向の並びの中の位置。 */
  direction: MovieDirection;
  /** 書き出すコマの位置（並びの中の 0 始まり）。 */
  indices: number[];
  fps: number;
  crop: boolean;
  scale: number;
}

export type MovieRunResult =
  | { ok: true }
  | { ok: false; canceled: true }
  /** ffmpeg が無い。コマは作れているので、連番 PNG の ZIP で保存できる。 */
  | { ok: false; needsFfmpeg: true; zip: Uint8Array }
  | { ok: false; error: string };

export interface MoviePreview {
  url: string;
  width: number;
  height: number;
}

/**
 * スライス列を動画（MP4）に書き出す窓。対象の並び・画素の読み出し・保存は呼び出し側が渡す。
 * ROI・計測・四隅の文字は動画に入らない（原寸の画素から作る）。
 */
export function MovieExportDialog({ count: sliceCount, excluded: sliceExcluded, phase, defaultFps, block, fileName, renderPreview, run, saveZip, onClose }: {
  /** スライス方向の並びの枚数（欠けた画像を除いたあと）。 */
  count: number;
  /** スライス方向で、欠けていて並びから除いた枚数。 */
  excluded: number;
  /** 時相方向の並び。null は方向の欄を出さない（時相という軸が無い表示）。 */
  phase?: { count: number; excluded: number; labels: string[]; blocked: "one-phase" | "synthetic" | null } | null;
  defaultFps: number;
  /** 書き出しを選べない理由。 */
  block: MovieBlock | null;
  fileName: (direction: MovieDirection) => string;
  /** 開始のコマを、書き出す絵そのものとして作る。作れなければ null。 */
  renderPreview: (o: { direction: MovieDirection; index: number; crop: boolean; scale: number }) => Promise<MoviePreview | null>;
  run: (o: MovieExportOptions, ctl: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void; onEncoding: () => void }) => Promise<MovieRunResult>;
  saveZip: (zip: Uint8Array, direction: MovieDirection) => Promise<{ ok: boolean }>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [direction, setDirection] = useState<MovieDirection>("slice");
  const count = direction === "phase" ? phase?.count ?? 0 : sliceCount;
  const excluded = direction === "phase" ? phase?.excluded ?? 0 : sliceExcluded;
  const [start, setStart] = useState(1);
  const [end, setEnd] = useState(Math.max(1, sliceCount));
  const [step, setStep] = useState(1);
  const [fps, setFps] = useState(Math.min(MOVIE_FPS_MAX, Math.max(MOVIE_FPS_MIN, Math.round(defaultFps) || 10)));
  const [crop, setCrop] = useState(true);
  const [scale, setScale] = useState(1);
  const [preview, setPreview] = useState<MoviePreview | null>(null);
  const [rendering, setRendering] = useState(!block);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [encoding, setEncoding] = useState(false);
  const [result, setResult] = useState<"saved" | "canceled" | "zip-saved" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingZip, setPendingZip] = useState<Uint8Array | null>(null);
  const cancelRef = useRef(false);
  const busy = progress !== null;

  const indices = movieFrames({ count, start, end, step });
  const tooMany = indices.length > MOVIE_MAX_FRAMES;
  const first = indices[0] ?? 0;
  const last = indices[indices.length - 1] ?? 0;
  /** 方向を替える。範囲はその方向の並びの全体に付け替える（毎秒のコマ数・切り出し・倍率は保つ）。 */
  const pickDirection = (d: MovieDirection) => {
    setDirection(d);
    setStart(1);
    setEnd(Math.max(1, d === "phase" ? phase?.count ?? 1 : sliceCount));
    setStep(1);
    setResult(null);
    setError(null);
    setPendingZip(null);
  };

  useEffect(() => {
    if (block) return;
    let alive = true;
    setRendering(true);
    void renderPreview({ direction, index: first, crop, scale }).then((p) => {
      if (!alive) return;
      setPreview(p);
      setRendering(false);
    }, () => {
      if (!alive) return;
      setPreview(null);
      setRendering(false);
    });
    return () => { alive = false; };
    // renderPreview は呼び出し側の関数で、描くたびに変わる。方向・開始のコマ・切り出し・倍率が変わったときだけ作り直す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direction, first, crop, scale, block]);

  const submit = async () => {
    cancelRef.current = false;
    setError(null);
    setResult(null);
    setPendingZip(null);
    setEncoding(false);
    setProgress({ done: 0, total: indices.length });
    let r: MovieRunResult;
    try {
      r = await run({ direction, indices, fps, crop, scale }, {
        isCancelled: () => cancelRef.current,
        onProgress: (done, total) => setProgress({ done, total }),
        onEncoding: () => setEncoding(true),
      });
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    setProgress(null);
    setEncoding(false);
    if (r.ok) setResult("saved");
    else if ("canceled" in r) setResult("canceled");
    else if ("needsFfmpeg" in r) setPendingZip(r.zip);
    else setError(r.error);
  };
  const saveAsZip = async () => {
    if (!pendingZip) return;
    const r = await saveZip(pendingZip, direction);
    if (r.ok) { setPendingZip(null); setResult("zip-saved"); }
  };

  const num = (value: number, set: (v: number) => void, min: number, max: number, testId: string) => (
    <input type="number" style={input} min={min} max={max} value={value} disabled={busy || !!block}
      onChange={(e) => Number.isFinite(e.target.valueAsNumber) && set(Math.min(max, Math.max(min, Math.round(e.target.valueAsNumber))))} data-testid={testId} />
  );
  const seconds = indices.length / fps;

  return (
    <div style={backdrop} data-testid="movie-export-dialog" data-busy={busy ? "1" : "0"} data-result={result ?? (pendingZip ? "needs-ffmpeg" : error ? "error" : "")}>
      <div style={card} role="dialog" aria-label={t("movieExport.title")}>
        <div style={titleBar}>{t("movieExport.title")}</div>
        {block
          ? <div style={errorBox} data-testid="movie-export-block">{t(`movieExport.block.${block}`)}</div>
          : preview
            ? <img src={preview.url} alt="" style={previewStyle} data-testid="movie-export-preview" />
            : <div style={rendering ? note : errorBox} data-testid="movie-export-preview-empty">{rendering ? t("movieExport.rendering") : t("movieExport.previewFailed")}</div>}

        <fieldset style={group} disabled={!!block}>
          <legend>{t("movieExport.range")}</legend>
          {phase && (
            <div style={row} role="radiogroup" aria-label={t("movieExport.direction")} data-testid="movie-export-direction" data-direction={direction}>
              {t("movieExport.direction")}
              <label style={row}>
                <input type="radio" name="movie-export-direction" checked={direction === "slice"} disabled={busy || !!block} onChange={() => pickDirection("slice")} data-testid="movie-export-direction-slice" />
                {t("movieExport.direction.slice", { n: sliceCount })}
              </label>
              <label style={row}>
                <input type="radio" name="movie-export-direction" checked={direction === "phase"} disabled={busy || !!block || !!phase.blocked} onChange={() => pickDirection("phase")} data-testid="movie-export-direction-phase" />
                {t("movieExport.direction.phase", { n: phase.count })}
              </label>
              {phase.blocked && <span style={note} data-testid="movie-export-phase-blocked">{t(`movieExport.phaseBlocked.${phase.blocked}`)}</span>}
            </div>
          )}
          <label style={row}>{t("movieExport.start")}{num(start, setStart, 1, Math.max(1, count), "movie-export-start")}
            {t("movieExport.end")}{num(end, setEnd, 1, Math.max(1, count), "movie-export-end")}
            {t("movieExport.step")}{num(step, setStep, 1, Math.max(1, count), "movie-export-step")}
          </label>
          <label style={row}>{t("movieExport.fps")}{num(fps, setFps, MOVIE_FPS_MIN, MOVIE_FPS_MAX, "movie-export-fps")}
            <span style={note} data-testid="movie-export-summary" data-frames={indices.length}>{t("movieExport.summary", { n: indices.length, s: seconds.toFixed(1) })}</span>
          </label>
          <label style={row}>
            <input type="checkbox" checked={crop} disabled={busy || !!block} onChange={(e) => setCrop(e.target.checked)} data-testid="movie-export-crop" />
            {t("movieExport.crop")}
            <select value={scale} disabled={busy || !!block} onChange={(e) => setScale(Number(e.target.value))} data-testid="movie-export-scale" aria-label={t("movieExport.scale")}>
              {Array.from({ length: MAX_SCALE }, (_, i) => i + 1).map((n) => <option key={n} value={n}>×{n}</option>)}
            </select>
            {preview && <span style={note} data-testid="movie-export-size">{preview.width} × {preview.height}</span>}
          </label>
          {direction === "phase" && phase && indices.length > 0 && (
            <div style={note} data-testid="movie-export-phase-names">{t("movieExport.phaseNames", { from: phase.labels[first] ?? String(first + 1), to: phase.labels[last] ?? String(last + 1) })}</div>
          )}
          {excluded > 0 && <div style={note} data-testid="movie-export-excluded">{t("movieExport.excluded", { n: excluded })}</div>}
          {tooMany && <div style={errorBox} data-testid="movie-export-too-many">{t("movieExport.tooMany", { n: indices.length, max: MOVIE_MAX_FRAMES })}</div>}
        </fieldset>

        <div style={warn} data-testid="movie-export-note">{t("movieExport.note")}</div>
        <div style={note} data-testid="movie-export-filename">{fileName(direction)}</div>

        <div style={footer}>
          {progress && (
            <div style={row} data-testid="movie-export-progress-row">
              <ProgressBar done={progress.done} total={progress.total} testId="movie-export-progress" width={300} />
              <span style={note}>{encoding ? t("movieExport.encoding") : `${progress.done} / ${progress.total}`}</span>
              <button type="button" onClick={() => { cancelRef.current = true; }} disabled={encoding} data-testid="movie-export-abort">{t("movieExport.abort")}</button>
            </div>
          )}
          {result === "saved" && <div style={note} data-testid="movie-export-done">{t("movieExport.done")}</div>}
          {result === "zip-saved" && <div style={note} data-testid="movie-export-zip-done">{t("movieExport.zipDone")}</div>}
          {result === "canceled" && <div style={note} data-testid="movie-export-canceled">{t("movieExport.canceled")}</div>}
          {pendingZip && (
            <div style={errorBox} data-testid="movie-export-needs-ffmpeg">
              {t("movieExport.needsFfmpeg")}
              <div><button type="button" onClick={() => void saveAsZip()} data-testid="movie-export-save-zip">{t("movieExport.saveZip")}</button></div>
            </div>
          )}
          {error && <div style={errorBox} data-testid="movie-export-error">{t("movieExport.failed", { msg: error })}</div>}
          <div style={buttons}>
            <button type="button" onClick={onClose} disabled={busy} data-testid="movie-export-close">{t(result ? "common.close" : "common.cancel")}</button>
            <button type="button" style={primary} onClick={() => void submit()} disabled={busy || rendering || !!block || !preview || tooMany || indices.length === 0} data-testid="movie-export-save">
              {busy ? t("movieExport.saving") : t("movieExport.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const backdrop: React.CSSProperties = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 3000,
};
const card: React.CSSProperties = {
  width: 560, maxWidth: "94vw", maxHeight: "94vh", overflow: "auto", background: "#fff", borderRadius: 10,
  boxShadow: "0 10px 40px rgba(0,0,0,0.3)", padding: 16, fontSize: 13, color: "#222",
  display: "flex", flexDirection: "column", gap: 10,
};
const titleBar: React.CSSProperties = { fontSize: 15, fontWeight: 600 };
const previewStyle: React.CSSProperties = { width: "100%", maxHeight: "36vh", objectFit: "contain", background: "#000" };
const group: React.CSSProperties = { border: "1px solid #ccd", borderRadius: 6, display: "flex", flexDirection: "column", gap: 6, padding: "4px 10px 8px" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" };
const input: React.CSSProperties = { width: 64 };
const note: React.CSSProperties = { color: "#667", fontSize: 12 };
const warn: React.CSSProperties = { color: "#7a4b00", background: "#fdecc8", borderRadius: 4, padding: "6px 8px" };
const errorBox: React.CSSProperties = { color: "#a40000", background: "#fdecec", borderRadius: 4, padding: "6px 8px" };
const footer: React.CSSProperties = { position: "sticky", bottom: -16, background: "#fff", padding: "8px 0 16px", margin: "0 0 -16px", display: "flex", flexDirection: "column", gap: 8 };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const primary: React.CSSProperties = { background: "#1a5fb4", color: "#fff", border: "1px solid #1a5fb4", borderRadius: 4, padding: "4px 12px" };
