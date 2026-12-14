/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { TileSnapshot } from "../viewer/screenCaptureCompose";
import { cropDataUrl, type PixelRect } from "../viewer/tileCapture";
import { ProgressBar } from "../viewer/ProgressBar";
import { resolveSeriesRange, type SeriesCaps, type SeriesRange } from "../viewer/imageExportSeries";
import {
  DEFAULT_SELECTION, MAX_SCALE, bakePixels, buildExportBytes, bytesToDataUrl, domRasterCodec, exportFileName,
  resolveSelection, type ExportBlock, type ExportContent, type ExportFormat, type ExportSelection,
  type PixelSource, type RasterCodec,
} from "../viewer/imageExport";

export interface ImageExportMeta {
  modality?: string | null;
  seriesNumber?: number | null;
  instanceNumber?: number | null;
}

export type ExportSaveResult = { ok: true } | { ok: false; canceled?: boolean; error?: string };

export type SeriesSaveResult = { ok: true; count: number; location?: string } | { ok: false; canceled?: boolean; error?: string };

export function ImageExportDialog({ snapshot, meta, blocks, readSource, cropRect, save, series = null, sink = "zip", saveSeries, initial, onChoice, codec = domRasterCodec, onSaved, onClose }: {
  snapshot: TileSnapshot;
  meta: ImageExportMeta;
  /** 原寸・数値のままを選べない理由（重ね合わせ中など）。 */
  blocks: { pixels: ExportBlock | null; values: ExportBlock | null };
  /** 画像の格子の画素を読む（選んだときだけ呼ぶ）。 */
  readSource: () => Promise<PixelSource | null>;
  /** 選択中の ROI の切り出し範囲（画面のままの画素）。無ければ切り出しは選べない。 */
  cropRect: PixelRect | null;
  save: (bytes: Uint8Array, fileName: string, format: ExportFormat) => Promise<ExportSaveResult>;
  /** フォーカス中のタイルのシリーズ全体（無い・1 枚なら null）。 */
  series?: SeriesCaps | null;
  /** desktop はフォルダへ 1 枚ずつ、web は ZIP を 1 回ダウンロード。 */
  sink?: "folder" | "zip";
  /** シリーズ全体の書き出し（選択は開始時の値で固定。中止は isCancelled、進捗は onProgress）。 */
  saveSeries?: (sel: ExportSelection, ctl: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void }) => Promise<SeriesSaveResult>;
  /** 前回の選択（患者に依らない項目だけ）。 */
  initial?: Partial<ExportSelection> | null;
  onChoice?: (s: ExportSelection) => void;
  codec?: RasterCodec;
  onSaved: (info?: { count: number; location?: string }) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [raw, setRaw] = useState<ExportSelection>(() => ({ ...DEFAULT_SELECTION, ...(initial ?? {}), include: { ...DEFAULT_SELECTION.include, ...(initial?.include ?? {}) }, crop: false }));
  const caps = useMemo(() => ({
    available: snapshot.available, pixelsBlocked: blocks.pixels, valuesBlocked: blocks.values, cropAvailable: cropRect !== null,
  }), [snapshot, blocks.pixels, blocks.values, cropRect]);
  const { selection: sel, disabled } = useMemo(() => resolveSelection(raw, caps), [raw, caps]);

  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [source, setSource] = useState<PixelSource | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);
  const [rendering, setRendering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const cancelRef = useRef(false);
  const [rangeRaw, setRangeRaw] = useState<SeriesRange>("current");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [aborted, setAborted] = useState(false);
  const sourceRef = useRef<Promise<PixelSource | null> | null>(null);

  // 画面のまま: 選択どおりに作り直す（保存するのは、いま見えているプレビューそのもの）。
  const includeKey = JSON.stringify(sel.include);
  useEffect(() => {
    let alive = true;
    setRendering(true);
    (async () => {
      const url = await snapshot.render(sel.include);
      return url && sel.crop && cropRect ? cropDataUrl(url, cropRect) : url;
    })().then((url) => { if (alive) setScreenUrl(url); })
      .catch(() => { if (alive) setScreenUrl(null); })
      .finally(() => { if (alive && sel.content === "screen") setRendering(false); });
    return () => { alive = false; };
    // include は includeKey で比べる。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, includeKey, sel.crop, cropRect, sel.content]);

  // 原寸・数値のまま: 選んだときに 1 度だけ読む。
  useEffect(() => {
    if (sel.content === "screen") return;
    let alive = true;
    sourceRef.current ??= readSource();
    setRendering(true);
    sourceRef.current.then((s) => { if (alive) { setSource(s); setSourceFailed(!s); } })
      .catch(() => { if (alive) { setSource(null); setSourceFailed(true); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel.content]);

  // 画面のままのプレビューは書き出す画像そのもの。原寸・数値のままは、W/L を焼いた 1 倍の画像。
  useEffect(() => {
    if (sel.content === "screen") { setPreview(screenUrl); return; }
    if (!source) { setPreview(null); setRendering(!sourceFailed); return; }
    let alive = true;
    const r = bakePixels(source);
    codec.encodeRaster(r, "image/png", 1)
      .then((b) => { if (alive) { setPreview(bytesToDataUrl(b, "image/png")); setRendering(false); } })
      .catch(() => { if (alive) { setPreview(null); setRendering(false); } });
    return () => { alive = false; };
  }, [sel.content, screenUrl, source, sourceFailed, codec]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !savingRef.current) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fileName = exportFileName({ ...meta, format: sel.format });
  const rangeR = resolveSeriesRange({
    range: rangeRaw, content: sel.content, crop: sel.crop, series: saveSeries ? series : null, sink,
    dims: source ? { width: source.width, height: source.height } : null, scale: sel.scale,
  });
  const isSeries = rangeR.range === "series";
  const ready0 = sel.content === "screen" ? !!screenUrl : !!source && (sel.content !== "values" || source.kind === "gray");
  const ready = ready0 && !rangeR.sizeBlocked;
  const outSize = (() => {
    if (sel.content === "screen" || !source) return null;
    return { w: source.width * sel.scale, h: source.height * sel.scale };
  })();

  const submit = async () => {
    if (savingRef.current || !ready) return;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    setAborted(false);
    if (isSeries && saveSeries) {
      cancelRef.current = false;
      setProgress({ done: 0, total: series?.count ?? 0 });
      try {
        const r = await saveSeries(sel, { isCancelled: () => cancelRef.current, onProgress: (done, total) => setProgress({ done, total }) });
        if (r.ok) {
          onChoice?.(sel);
          onSaved({ count: r.count, location: r.location });
          return;
        }
        if (r.canceled) setAborted(true);
        else setError(r.error ?? "save");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      setProgress(null);
      savingRef.current = false;
      setBusy(false);
      return;
    }
    try {
      const { bytes } = await buildExportBytes({ selection: sel, screenUrl, screenPixelSpacing: snapshot.pixelSpacing, source }, codec);
      const r = await save(bytes, fileName, sel.format);
      if (r.ok) {
        onChoice?.(sel);
        onSaved();
        return;
      }
      if (!r.canceled) setError(r.error ?? "save");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    savingRef.current = false;
    setBusy(false);
  };

  const rangeRadio = (r: SeriesRange, label: string) => (
    <label style={row}>
      <input type="radio" name="imgexp-range" checked={rangeR.range === r} disabled={busy || (r === "series" && !!rangeR.structural)}
        onChange={() => setRangeRaw(r)} data-testid={`image-export-range-${r}`} />
      {label}
    </label>
  );
  const seriesReason = !series || !saveSeries ? null
    : rangeR.structural ? t(`imgExport.series.block.${rangeR.structural}`)
    : rangeR.sizeBlocked ? t(`imgExport.series.block.${rangeR.sizeBlocked}`, { n: series.count, mb: Math.round((rangeR.estimate?.total ?? 0) / 1048576) })
    : null;
  const set = (patch: Partial<ExportSelection>) => setRaw({ ...sel, ...patch });
  const contentRadio = (c: ExportContent, label: string) => (
    <label style={row} title={disabled.content[c] ? t(`imgExport.block.${disabled.content[c]}`) : undefined}>
      <input type="radio" name="imgexp-content" checked={sel.content === c} disabled={busy || !!disabled.content[c]}
        onChange={() => set({ content: c })} data-testid={`image-export-content-${c}`} />
      {label}
      {disabled.content[c] && <span style={note}>（{t(`imgExport.block.${disabled.content[c]}`)}）</span>}
    </label>
  );
  const formatRadio = (f: ExportFormat, label: string) => (
    <label style={row}>
      <input type="radio" name="imgexp-format" checked={sel.format === f} disabled={busy || disabled.format[f]}
        onChange={() => set({ format: f })} data-testid={`image-export-format-${f}`} />
      {label}
    </label>
  );
  const include = (key: keyof ExportSelection["include"], label: string) => (
    <label style={row}>
      <input type="checkbox" checked={sel.include[key]} disabled={busy || disabled.include[key]}
        onChange={(e) => set({ include: { ...sel.include, [key]: e.target.checked } })} data-testid={`image-export-opt-${key}`} />
      {label}
    </label>
  );
  const lossy = sel.content !== "values";

  return (
    <div style={backdrop} data-testid="image-export-dialog">
      <div style={card} role="dialog" aria-label={t("imgExport.title")}>
        <div style={titleBar}>{t("imgExport.title")}</div>
        {preview
          ? <img src={preview} alt="" style={previewStyle} data-testid="image-export-preview" />
          : <div style={rendering ? note : errorBox} data-testid="image-export-preview-empty">{rendering ? t("imgExport.rendering") : t("imgExport.failed")}</div>}

        {series && saveSeries && (
          <fieldset style={group}>
            <legend>{t("imgExport.range")}</legend>
            {rangeRadio("current", t("imgExport.range.current"))}
            {rangeRadio("series", t("imgExport.range.series", { n: series.count }))}
            {seriesReason && <div style={rangeR.sizeBlocked ? errorBox : note} data-testid="image-export-series-blocked">{seriesReason}</div>}
          </fieldset>
        )}

        <fieldset style={group}>
          <legend>{t("imgExport.content")}</legend>
          {contentRadio("screen", t("imgExport.content.screen"))}
          {contentRadio("pixels", t("imgExport.content.pixels"))}
          {contentRadio("values", t("imgExport.content.values"))}
        </fieldset>

        <fieldset style={group}>
          <legend>{t("imgExport.include")}</legend>
          {include("roi", t("imgExport.opt.roi", { n: snapshot.roiCount }))}
          {include("text", t("imgExport.opt.text"))}
          {include("orient", t("imgExport.opt.orient"))}
          {include("colorbar", t("imgExport.opt.colorbar"))}
          <label style={row}>
            <input type="checkbox" checked={sel.crop} disabled={busy || disabled.crop}
              onChange={(e) => set({ crop: e.target.checked })} data-testid="image-export-crop" />
            {t("imgExport.crop")}
          </label>
        </fieldset>

        <fieldset style={group}>
          <legend>{t("imgExport.format")}</legend>
          {formatRadio("png", "PNG")}
          {formatRadio("jpeg", "JPEG")}
          {formatRadio("tiff", sel.content === "values" ? t("imgExport.tiff.float") : "TIFF (8 bit)")}
          <label style={row}>
            {t("imgExport.quality")}
            <input type="range" min={1} max={100} value={sel.quality} disabled={busy || disabled.quality}
              onChange={(e) => set({ quality: Number(e.target.value) })} data-testid="image-export-quality" />
            <span>{sel.quality}</span>
          </label>
          <label style={row}>
            {t("imgExport.scale")}
            <select value={sel.scale} disabled={busy || disabled.scale} onChange={(e) => set({ scale: Number(e.target.value) })} data-testid="image-export-scale">
              {Array.from({ length: MAX_SCALE }, (_, i) => i + 1).map((n) => <option key={n} value={n}>×{n}</option>)}
            </select>
            {outSize && <span style={note}>{outSize.w} × {outSize.h}</span>}
          </label>
        </fieldset>

        {sel.include.text && <div style={warn} data-testid="image-export-text-warn">{t("imgExport.textWarn")}</div>}
        {lossy && <div style={note} data-testid="image-export-lossy-note">{t(sel.content === "screen" ? "imgExport.note.screen" : "imgExport.note.eightBit")}</div>}
        {sel.content === "values" && <div style={note}>{t("imgExport.note.values", { unit: source?.kind === "gray" ? (source.unit || t("imgExport.unit.unspecified")) : "" })}</div>}
        {sourceFailed && sel.content !== "screen" && <div style={errorBox} data-testid="image-export-source-failed">{t("imgExport.sourceFailed")}</div>}
        <div style={note} data-testid="image-export-filename">{isSeries ? t("imgExport.series.names", { first: fileName.replace(/_I\d+\./, "_I####."), where: t(sink === "folder" ? "imgExport.series.toFolder" : "imgExport.series.toZip") }) : fileName}</div>
        <div style={footer}>
        {progress && (
          <div style={row} data-testid="image-export-progress-row">
            <ProgressBar done={progress.done} total={progress.total} testId="image-export-progress" width={300} />
            <span style={note}>{progress.done} / {progress.total}</span>
            <button type="button" onClick={() => { cancelRef.current = true; }} data-testid="image-export-abort">{t("imgExport.series.abort")}</button>
          </div>
        )}
        {aborted && <div style={note} data-testid="image-export-aborted">{t("imgExport.series.aborted")}</div>}
        {error && <div style={errorBox} data-testid="image-export-error">{t("imgExport.saveFailed", { msg: error })}</div>}
        <div style={buttons}>
          <button type="button" onClick={onClose} disabled={busy} data-testid="image-export-cancel">{t("common.cancel")}</button>
          <button type="button" style={primary} onClick={() => void submit()} disabled={busy || rendering || !ready} data-testid="image-export-save">
            {busy ? t("imgExport.saving") : t("imgExport.save")}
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
const group: React.CSSProperties = { border: "1px solid #ccd", borderRadius: 6, display: "flex", flexDirection: "column", gap: 4, padding: "4px 10px 8px" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const note: React.CSSProperties = { color: "#667", fontSize: 12 };
const warn: React.CSSProperties = { color: "#7a4b00", background: "#fdecc8", borderRadius: 4, padding: "6px 8px" };
const errorBox: React.CSSProperties = { color: "#a40000", background: "#fdecec", borderRadius: 4, padding: "6px 8px" };
// 窓が低いと本体がスクロールするので、ボタンは下に貼り付けて隠さない。
const footer: React.CSSProperties = { position: "sticky", bottom: -16, background: "#fff", padding: "8px 0 16px", margin: "0 0 -16px", display: "flex", flexDirection: "column", gap: 8 };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const primary: React.CSSProperties = { background: "#1a5fb4", color: "#fff", border: "1px solid #1a5fb4", borderRadius: 4, padding: "4px 12px" };
