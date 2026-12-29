/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { stampRaster } from "../viewer/aiStamp";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ExportImageDialogRequest, ExportImageReply } from "./assistantBridge";
import { useI18n } from "../i18n/i18n";
import type { TileSnapshot } from "../viewer/screenCaptureCompose";
import { cropDataUrl, type PixelRect } from "../viewer/tileCapture";
import { ProgressBar } from "../viewer/ProgressBar";
import { resolveSeriesRange, type SeriesCaps, type SeriesRange } from "../viewer/imageExportSeries";
import {
  DEFAULT_SELECTION, MAX_SCALE, bakePixels, buildExportBytes, bytesToDataUrl, dataUrlToBytes, domRasterCodec, exportFileName,
  resolveSelection, type DicomBlock, type DicomDisplay, type DicomTagsBlock, type ExportBlock, type ExportContent, type ExportFormat, type ExportSelection,
  type PixelSource, type RasterCodec,
} from "../viewer/imageExport";

export interface ImageExportMeta {
  modality?: string | null;
  seriesNumber?: number | null;
  instanceNumber?: number | null;
}

/** 窓の形式欄。内部の format に「TIFF 32 bit（校正値）」を足したもの。 */
type UiFormat = ExportFormat | "tiff32";

export type ExportSaveResult = { ok: true } | { ok: false; canceled?: boolean; error?: string };

/** 画面のままの画像（PNG）の大きさ。読めなければ null。 */
function pngSize(url: string | null): { w: number; h: number } | null {
  if (!url?.startsWith("data:image/png")) return null;
  try {
    const b = dataUrlToBytes(url);
    if (b.length < 24) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const w = v.getUint32(16), h = v.getUint32(20);
    return w > 0 && h > 0 ? { w, h } : null;
  } catch { return null; }
}

/** 外部クライアントの依頼で開いた窓は、120 秒操作が無ければ declined で閉じる。 */
const REQUEST_TIMEOUT_MS = 120_000;

const hasSpacing = (sp: readonly number[] | null | undefined) => !!sp && sp.every((v) => Number.isFinite(v) && v > 0);

export type SeriesSaveResult = { ok: true; count: number; location?: string; width?: number; height?: number; pixelSpacingWritten?: boolean } | { ok: false; canceled?: boolean; error?: string };

/** ブロックされている 32 bit TIFF／DICOM は選べないので、ブロックされていない形式（png）へ落とす。 */
function resolveUiFormat(f: UiFormat, blocks: { values: ExportBlock | null; dicom?: DicomBlock | null }): UiFormat {
  if (f === "dicom" && blocks.dicom) return "png";
  if (f === "tiff32" && blocks.values) return "png";
  return f;
}

export function ImageExportDialog({ snapshot, meta, blocks, readSource, cropRect, save, readDicom, series = null, sink = "zip", saveSeries, initial, request, onChoice, codec = domRasterCodec, onSaved, onClose: onCloseProp, tone = null, aiStamp = false }: {
  snapshot: TileSnapshot;
  meta: ImageExportMeta;
  /** 原寸・数値のままを選べない理由（重ね合わせ中など）。 */
  blocks: { pixels: ExportBlock | null; values: ExportBlock | null; dicom?: DicomBlock | null; dicomTags?: DicomTagsBlock | null };
  /** 画像の格子の画素を読む（選んだときだけ呼ぶ）。 */
  readSource: () => Promise<PixelSource | null>;
  /** 選択中の ROI の切り出し範囲（画面のままの画素）。無ければ切り出しは選べない。 */
  cropRect: PixelRect | null;
  save: (bytes: Uint8Array, fileName: string, format: ExportFormat) => Promise<ExportSaveResult>;
  /** DICOM の 1 枚を取る（backend が表示のタグだけを書き換える。keep は元のまま）。DICOM を選べるときだけ要る。 */
  readDicom?: (display: DicomDisplay) => Promise<Uint8Array>;
  /** フォーカス中のタイルのシリーズ全体（無い・1 枚なら null）。 */
  series?: SeriesCaps | null;
  /** desktop はフォルダへ 1 枚ずつ、web は ZIP を 1 回ダウンロード。 */
  sink?: "folder" | "zip";
  /** シリーズ全体の書き出し（選択は開始時の値で固定。中止は isCancelled、進捗は onProgress）。 */
  saveSeries?: (sel: ExportSelection, ctl: { isCancelled: () => boolean; onProgress: (done: number, total: number) => void }) => Promise<SeriesSaveResult>;
  /** 前回の選択（患者に依らない項目だけ）。 */
  initial?: Partial<ExportSelection> | null;
  /** 外部 AI クライアントの依頼。初期値は前回の選択に重ね、結果は 1 度だけ返す（保存できたとき・閉じたとき・時間切れ）。 */
  request?: ExportImageDialogRequest;
  onChoice?: (s: ExportSelection) => void;
  /** 対象のタイルが SIGMOID・VOI LUT で表示中ならその種類（DICOM に記録する窓は線形）。 */
  tone?: "sigmoid" | "voilut" | null;
  /** AI が生成した画像（原寸の画素から作る画像にも帯を入れる）。 */
  aiStamp?: boolean;
  codec?: RasterCodec;
  onSaved: (info?: { count: number; location?: string }) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  // 窓の形式欄は、内部の format に「TIFF 32 bit（校正値）」を足したもの。内部の content は、形式と要素から導く
  // （32 bit TIFF＝values、要素を含める＝screen、含めない＝pixels）。前回の選択・外部の依頼の content は、ここで窓の初期値へ写す。
  const [init] = useState(() => {
    const ai = request?.init;
    const inc = { ...DEFAULT_SELECTION.include, ...(initial?.include ?? {}) };
    for (const k of ["roi", "text", "orient", "colorbar"] as const) if (ai?.[k] !== undefined) inc[k] = ai[k]!;
    const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
    const content = pick<ExportContent>(ai?.content ?? initial?.content, ["screen", "pixels", "values"], "screen");
    const format = pick<ExportFormat>(ai?.format ?? initial?.format, ["png", "jpeg", "tiff", "dicom"], "png");
    const want: UiFormat = format === "dicom" ? "dicom" : content === "values" ? "tiff32" : format;
    const fmt = resolveUiFormat(want, blocks);
    // ブロックされた 32 bit TIFF／DICOM の記憶・依頼は png へ落とす。落としたときは、前回の要素の選択をそのまま生かす。
    const noElements = content !== "screen" && fmt === want;
    const base: ExportSelection = {
      ...DEFAULT_SELECTION, ...(initial ?? {}),
      ...(ai?.dicomDisplay ? { dicomDisplay: ai.dicomDisplay } : {}),
      include: noElements ? { roi: false, text: false, orient: false, colorbar: false } : inc,
      crop: !noElements && ai?.crop === true,
    };
    return { fmt, base };
  });
  const [fmtState, setFmt] = useState<UiFormat>(init.fmt);
  // 表示・要素欄の判定・書き出しは、すべてこの 1 つの値を使う（ブロックされた形式は png へ落ちる）。
  const fmt = resolveUiFormat(fmtState, blocks);
  const [raw, setRaw] = useState<ExportSelection>(init.base);
  const caps = useMemo(() => ({
    available: snapshot.available, pixelsBlocked: blocks.pixels, valuesBlocked: blocks.values, cropAvailable: cropRect !== null,
    dicomBlocked: blocks.dicom ?? null, dicomTagsBlocked: blocks.dicomTags ?? null,
  }), [snapshot, blocks.pixels, blocks.values, blocks.dicom, blocks.dicomTags, cropRect]);
  const [rangeRaw, setRangeRaw] = useState<SeriesRange>(request?.init.range ?? "current");
  const isTiff32 = fmt === "tiff32";
  // 利用者が含めている要素（画面にある種類だけ）。
  const userElements = (["roi", "text", "orient", "colorbar"] as const).some((k) => raw.include[k] && caps.available[k]) || (raw.crop && caps.cropAvailable);
  // シリーズ全体は、要素を含めない前提（段 1）で、原寸か数値のままで判定する。
  const nativeBlock: ExportBlock | null = fmt === "dicom" ? null : isTiff32 ? blocks.values : blocks.pixels;
  const seriesProbe = resolveSeriesRange({
    range: rangeRaw, content: isTiff32 ? "values" : "pixels", crop: false, series: saveSeries ? series : null, sink,
    dims: null, scale: raw.scale, format: fmt === "dicom" ? "dicom" : undefined,
  });
  const seriesWanted = seriesProbe.range === "series" && !nativeBlock;
  const elementsBlock: "format" | "series" | null = fmt === "dicom" || isTiff32 ? "format" : seriesWanted ? "series" : null;
  const elementsOn = !elementsBlock && userElements;
  const selRaw: ExportSelection = {
    ...raw,
    format: isTiff32 ? "tiff" : fmt as ExportFormat,
    content: isTiff32 ? "values" : elementsOn ? "screen" : "pixels",
    include: elementsBlock ? { roi: false, text: false, orient: false, colorbar: false } : raw.include,
    crop: elementsBlock ? false : raw.crop,
  };
  const { selection: sel, disabled, dicom: isDicom, dicomTagsBlock } = resolveSelection(selRaw, caps);

  const [screenUrl, setScreenUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [source, setSource] = useState<PixelSource | null>(null);
  const [sourceFailed, setSourceFailed] = useState(false);
  const [rendering, setRendering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const cancelRef = useRef(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [aborted, setAborted] = useState(false);
  const sourceRef = useRef<Promise<PixelSource | null> | null>(null);

  // 依頼への返事は 1 回だけ。保存されないまま閉じた・時間切れなら declined。
  const repliedRef = useRef(false);
  const reply = (r: ExportImageReply) => {
    if (repliedRef.current) return;
    repliedRef.current = true;
    request?.onResult(r);
  };
  const onClose = () => { if (!savingRef.current) reply({ ok: false, error: "declined" }); onCloseProp(); };
  const latest = useRef({ reply, onClose });
  latest.current = { reply, onClose };
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (savingRef.current || repliedRef.current) return;
      latest.current.reply({ ok: false, error: "declined" });
      latest.current.onClose();
    }, REQUEST_TIMEOUT_MS);
  };
  useEffect(() => {
    if (!request) return;
    armTimer();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (!savingRef.current) latest.current.reply({ ok: false, error: "declined" });
    };
    // 窓を開いた時点の依頼を使う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** 操作があれば 120 秒を数え直す（保存中は止まらない）。 */
  const touch = () => { if (request && !repliedRef.current && !savingRef.current) armTimer(); };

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
    const r = aiStamp ? stampRaster(bakePixels(source)) : bakePixels(source);
    codec.encodeRaster(r, "image/png", 1)
      .then((b) => { if (alive) { setPreview(bytesToDataUrl(b, "image/png")); setRendering(false); } })
      .catch(() => { if (alive) { setPreview(null); setRendering(false); } });
    return () => { alive = false; };
  }, [sel.content, screenUrl, source, sourceFailed, codec, aiStamp]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !savingRef.current) latest.current.onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const fileName = exportFileName({ ...meta, format: sel.format });
  const rangeArgs = {
    range: nativeBlock ? "current" : rangeRaw, content: sel.content, crop: sel.crop, series: saveSeries ? series : null, sink, format: sel.format,
    dims: source ? { width: source.width, height: source.height } : null, scale: sel.scale,
  };
  const rangeR = resolveSeriesRange(rangeArgs);
  const seriesDisabled = !!seriesProbe.structural || !!nativeBlock;
  const isSeries = rangeR.range === "series";
  const ready0 = isDicom ? !!readDicom : sel.content === "screen" ? !!screenUrl : !!source && (sel.content !== "values" || source.kind === "gray");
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
          reply({ ok: true, data: {
            saved: true, format: sel.content === "values" ? "tiff" : sel.format, content: isDicom ? null : sel.content as "pixels" | "values", range: "series", count: r.count,
            width: r.width ?? source?.width ?? 0, height: r.height ?? source?.height ?? 0,
            containsPatientText: false, pixelSpacingWritten: r.pixelSpacingWritten === true,
            containsPatientHeader: isDicom, dicomDisplay: isDicom ? sel.dicomDisplay : null,
          } });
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
      const { bytes } = isDicom && readDicom
        ? { bytes: await readDicom(sel.dicomDisplay) }
        : await buildExportBytes({ selection: sel, screenUrl, screenPixelSpacing: snapshot.pixelSpacing, source, aiStamp }, codec);
      const r = await save(bytes, fileName, sel.format);
      if (r.ok) {
        onChoice?.(sel);
        const size = isDicom ? null : sel.content === "screen" ? (pngSize(screenUrl) ?? (sel.crop && cropRect ? { w: cropRect.w, h: cropRect.h } : null)) : source ? { w: source.width * sel.scale, h: source.height * sel.scale } : null;
        reply({ ok: true, data: {
          saved: true, format: sel.format, content: isDicom ? null : sel.content, range: "current", count: 1,
          width: size?.w ?? 0, height: size?.h ?? 0,
          containsPatientText: !isDicom && sel.content === "screen" && sel.include.text,
          containsPatientHeader: isDicom, dicomDisplay: isDicom ? sel.dicomDisplay : null,
          pixelSpacingWritten: sel.format === "tiff" && sel.content !== "values" && hasSpacing(sel.content === "screen" ? snapshot.pixelSpacing : source ? source.pixelSpacing : null),
        } });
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
      <input type="radio" name="imgexp-range" checked={rangeR.range === r} disabled={busy || (r === "series" && seriesDisabled)}
        onChange={() => setRangeRaw(r)} data-testid={`image-export-range-${r}`} />
      {label}
    </label>
  );
  const seriesReason = !series || !saveSeries ? null
    : seriesProbe.structural ? t(`imgExport.series.block.${seriesProbe.structural}`)
    : nativeBlock ? t(`imgExport.block.${nativeBlock}`)
    : rangeR.sizeBlocked ? t(`imgExport.series.block.${rangeR.sizeBlocked}`, { n: series.count, mb: Math.round((rangeR.estimate?.total ?? 0) / 1048576) })
    : null;
  const set = (patch: Partial<ExportSelection>) => setRaw({ ...raw, ...patch });
  const shownFmt: UiFormat = isDicom ? "dicom" : isTiff32 && sel.content === "values" ? "tiff32" : sel.format;
  // 32 bit TIFF と DICOM は原寸の画素を書くので、要素を含めている間は選べない（含めたまま選ぶ操作は無い）。
  const needsNoElements = (f: UiFormat) => (f === "tiff32" || f === "dicom") && userElements && !seriesWanted && fmt !== f;
  const formatRadio = (f: UiFormat, label: string) => {
    const reason = f === "dicom" && blocks.dicom ? t(`imgExport.dicom.block.${blocks.dicom}`)
      : f === "tiff32" && blocks.values ? t(`imgExport.block.${blocks.values}`)
      : needsNoElements(f) ? t("imgExport.format.block.elements") : null;
    const off = f === "dicom" ? !!blocks.dicom : f === "tiff32" ? !!blocks.values : false;
    return (
      <label style={row}>
        <input type="radio" name="imgexp-format" checked={shownFmt === f} disabled={busy || off || needsNoElements(f)}
          onChange={() => setFmt(f)} data-testid={`image-export-format-${f}`} />
        {label}
        {reason && <span style={note} data-testid={f === "dicom" && blocks.dicom ? "image-export-dicom-block" : `image-export-format-${f}-block`}>（{reason}）</span>}
      </label>
    );
  };
  const include = (key: keyof ExportSelection["include"], label: string) => (
    <label style={row}>
      <input type="checkbox" checked={!elementsBlock && raw.include[key] && caps.available[key]} disabled={busy || !!elementsBlock || !caps.available[key]}
        onChange={(e) => set({ include: { ...raw.include, [key]: e.target.checked } })} data-testid={`image-export-opt-${key}`} />
      {label}
    </label>
  );
  const dicomRadio = (d: DicomDisplay, label: string) => (
    <label style={row}>
      <input type="radio" name="imgexp-dicom-display" checked={sel.dicomDisplay === d} disabled={busy || disabled.dicomDisplay[d]}
        onChange={() => set({ dicomDisplay: d })} data-testid={`image-export-dicom-display-${d}`} />
      {label}
      {d === "tags" && dicomTagsBlock && <span style={note} data-testid="image-export-dicom-tags-block">（{t(`imgExport.dicom.tagsBlock.${dicomTagsBlock}`)}）</span>}
    </label>
  );
  const lossy = !isDicom && sel.content !== "values";

  return (
    <div style={backdrop} data-testid="image-export-dialog">
      <div style={card} role="dialog" aria-label={t("imgExport.title")} onPointerDownCapture={touch} onKeyDownCapture={touch} onInputCapture={touch}>
        <div style={titleBar}>{t("imgExport.title")}</div>
        {request && <div style={warn} data-testid="image-export-requester">{t("imgExport.requester", { client: request.client })}</div>}
        {preview
          ? <img src={preview} alt="" style={previewStyle} data-testid="image-export-preview" />
          : <div style={rendering ? note : errorBox} data-testid="image-export-preview-empty">{rendering ? t("imgExport.rendering") : t("imgExport.failed")}</div>}

        {series && saveSeries && (
          <fieldset style={group}>
            <legend>{t("imgExport.range")}</legend>
            {rangeRadio("current", t("imgExport.range.current"))}
            {rangeRadio("series", t("imgExport.range.series", { n: series.count }))}
            {seriesReason && <div style={rangeR.sizeBlocked && !seriesDisabled ? errorBox : note} data-testid="image-export-series-blocked">{seriesReason}</div>}
          </fieldset>
        )}

        <fieldset style={group} data-testid="image-export-elements">
          <legend>{t("imgExport.include")}</legend>
          {include("roi", t("imgExport.opt.roi", { n: snapshot.roiCount }))}
          {include("text", t("imgExport.opt.text"))}
          {include("orient", t("imgExport.opt.orient"))}
          {include("colorbar", t("imgExport.opt.colorbar"))}
          <label style={row}>
            <input type="checkbox" checked={!elementsBlock && raw.crop && caps.cropAvailable} disabled={busy || !!elementsBlock || !caps.cropAvailable}
              onChange={(e) => set({ crop: e.target.checked })} data-testid="image-export-crop" />
            {t("imgExport.crop")}
          </label>
          <div style={note} data-testid="image-export-elements-note">
            {elementsBlock ? t(`imgExport.elements.block.${elementsBlock}`)
              : sel.content === "screen" ? t(userElements ? "imgExport.elements.hint.screen" : "imgExport.elements.hint.fallback")
              : t("imgExport.elements.hint.native")}
          </div>
        </fieldset>

        <fieldset style={group}>
          <legend>{t("imgExport.format")}</legend>
          {formatRadio("png", "PNG")}
          {formatRadio("jpeg", "JPEG")}
          {!isDicom && sel.format === "jpeg" && (
            <label style={row}>
              {t("imgExport.quality")}
              <input type="range" min={1} max={100} value={sel.quality} disabled={busy}
                onChange={(e) => set({ quality: Number(e.target.value) })} data-testid="image-export-quality" />
              <span>{sel.quality}</span>
            </label>
          )}
          {formatRadio("tiff", "TIFF (8 bit)")}
          {formatRadio("tiff32", t("imgExport.tiff.float"))}
          {formatRadio("dicom", "DICOM")}
          {!isDicom && sel.content === "pixels" && sel.format !== "dicom" && (
            <label style={row}>
              {t("imgExport.scale")}
              <select value={sel.scale} disabled={busy} onChange={(e) => set({ scale: Number(e.target.value) })} data-testid="image-export-scale">
                {Array.from({ length: MAX_SCALE }, (_, i) => i + 1).map((n) => <option key={n} value={n}>×{n}</option>)}
              </select>
              {outSize && <span style={note}>{outSize.w} × {outSize.h}</span>}
            </label>
          )}
        </fieldset>

        {isDicom && (
          <fieldset style={group} data-testid="image-export-dicom-group">
            <legend>{t("imgExport.dicom.display")}</legend>
            {dicomRadio("tags", t("imgExport.dicom.display.tags"))}
            {dicomRadio("keep", t("imgExport.dicom.display.keep"))}
            {sel.dicomDisplay === "tags" && <div style={note} data-testid="image-export-dicom-tags-note">{t("imgExport.dicom.note.tags")}</div>}
            {sel.dicomDisplay === "keep" && <div style={note} data-testid="image-export-dicom-keep-note">{t("imgExport.dicom.note.keep")}</div>}
            {sel.dicomDisplay === "tags" && tone && <div style={warn} data-testid="image-export-dicom-tone-warn">{t(tone === "sigmoid" ? "imgExport.dicom.warn.sigmoid" : "imgExport.dicom.warn.voilut")}</div>}
          </fieldset>
        )}
        {isDicom && <div style={warn} data-testid="image-export-dicom-warn">{t("imgExport.dicom.warn")}</div>}

        {!isDicom && sel.include.text && <div style={warn} data-testid="image-export-text-warn">{t("imgExport.textWarn")}</div>}
        {lossy && <div style={note} data-testid="image-export-lossy-note">{t(sel.content === "screen" ? "imgExport.note.screen" : "imgExport.note.eightBit")}</div>}
        {!isDicom && sel.content === "values" && <div style={note}>{t("imgExport.note.values", { unit: source?.kind === "gray" ? (source.unit || t("imgExport.unit.unspecified")) : "" })}</div>}
        {!isDicom && sourceFailed && sel.content !== "screen" && <div style={errorBox} data-testid="image-export-source-failed">{t("imgExport.sourceFailed")}</div>}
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
