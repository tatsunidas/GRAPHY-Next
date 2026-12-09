/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** ROI マネージャ ▸ 画素置換…: 選んだ ROI の内側か外側を指定値にした新しいシリーズを作る。 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { checkValue, frameIndexOf, toModalityValue, type GapFill, type ReplaceSide } from "../viewer/maskReplace";
import {
  filledMaskOf, loadMaskReplaceSource, saveMaskedSeries,
  type MaskReplaceContext, type MaskReplaceSource, type ReplaceRoi,
} from "../viewer/maskReplaceSource";
import { emitRoiReveal } from "../viewer/roiReveal";
import type { MaskReplaceReply } from "./assistantBridge";

interface Props {
  context: MaskReplaceContext;
  rois: ReplaceRoi[];
  onClose: () => void;
  /** 外部 AI クライアントの依頼で開いたとき。結果は 1 回だけ返す。 */
  request?: {
    client: string;
    side: ReplaceSide;
    value: number;
    onResult: (reply: MaskReplaceReply) => void;
  };
}

/** ［作成］が押されないまま、この時間が過ぎたら取り消す（他の確認ダイアログと同じ時間）。 */
export const REQUEST_TIMEOUT_MS = 120_000;

const FILLS: GapFill[] = ["shape", "or", "none"];
const PREVIEW_PX = 128;

export function MaskReplaceDialog({ context, rois, onClose, request }: Props) {
  const { t } = useI18n();
  const [source, setSource] = useState<MaskReplaceSource | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [side, setSide] = useState<ReplaceSide>(request?.side ?? "outside");
  const [valueText, setValueText] = useState(request ? String(request.value) : "");
  const [gapFill, setGapFill] = useState<GapFill | null>(null);
  const [nameText, setNameText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const replied = useRef(false);
  const running = useRef(false);
  const reply = (r: MaskReplaceReply) => {
    if (replied.current) return;
    replied.current = true;
    request?.onResult(r);
  };
  const latest = useRef({ reply, onClose });
  latest.current = { reply, onClose };

  useEffect(() => {
    if (!request) return;
    const timer = setTimeout(() => {
      if (running.current || replied.current) return;
      latest.current.reply({ ok: false, error: "declined" });
      latest.current.onClose();
    }, REQUEST_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      // 作成中に窓が外れても保存は続くので、そのときは保存の結果を返す。
      if (!running.current) latest.current.reply({ ok: false, error: "declined" });
    };
    // 窓を開いた時点の依頼を使う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    void loadMaskReplaceSource(context, rois)
      .then((res) => {
        if (!alive) return;
        if (typeof res === "string") {
          setRefusal(t(`roiMgr.replace.refuse.${res}`));
          latest.current.reply({ ok: false, error: `replace-${res}` });
        } else setSource(res);
      })
      .catch((e) => {
        if (!alive) return;
        setRefusal(String(e));
        latest.current.reply({ ok: false, error: "replace-load" });
      });
    return () => { alive = false; };
    // 窓を開いた時点のスタックと ROI を使う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = valueText.trim() === "" ? null : Number(valueText);
  const stored = source && value !== null ? toModalityValue(source.stats, value, source.suvScale) : null;
  const check = source && stored ? checkValue(source.stats, stored.value) : null;
  const filled = useMemo(() => (source ? filledMaskOf(source, gapFill) : null), [source, gapFill]);

  const gapSlices = useMemo(
    () => (source ? [...new Set(source.gaps.map((g) => g.slice))].sort((a, b) => a - b) : []),
    [source],
  );
  const roiSlices = useMemo(() => {
    if (!source) return [];
    const len = source.layout.cols * source.layout.rows;
    return source.slices.flatMap((_, s) => (source.structures.some((st) => st.fg.subarray(s * len, (s + 1) * len).includes(1)) ? [s] : []));
  }, [source]);
  const outputCount = source ? source.slices.filter(Boolean).length : 0;

  const unit = source?.unit ?? "";
  const withUnit = (v: string | number) => (unit ? `${v} ${unit}` : String(v));
  const autoName = `${context.seriesDescription} (${t(`roiMgr.replace.name.${side}`, { value: withUnit(valueText.trim() || "?") })})`.trim();
  const name = (nameText ?? autoName).slice(0, 64);

  const needsFill = gapSlices.length > 0 && !gapFill;
  const emptyFill = filled?.empty ?? [];
  const canRun = !!source && !busy && !!check?.ok && !needsFill && !emptyFill.length && name.trim() !== "";

  const run = async () => {
    if (!source || value === null || !canRun) return;
    running.current = true;
    setBusy(true);
    setMsg(t("roiMgr.replace.running"));
    // 「作成中」を描いてから重い計算に入る。
    await new Promise((r) => setTimeout(r, 30));
    try {
      const res = await saveMaskedSeries(source, { side, value, gapFill, seriesDescription: name });
      setMsg(res.ok ? t("roiMgr.replace.done", { n: res.instanceCount }) : t("roiMgr.replace.failed", { error: res.error }));
      reply(res.ok
        ? { ok: true, data: { seriesInstanceUid: res.seriesInstanceUid, instanceCount: res.instanceCount, side, value, gapSlices: gapSlices.length, gapFill: gapSlices.length ? gapFill : null, seriesDescription: name, roiNames: rois.map((r) => r.name) } }
        : { ok: false, error: "replace-save-failed" });
    } catch (e) {
      reply({ ok: false, error: "replace-save-failed" });
      throw e;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const reveal = (s: number) => {
    const slice = source?.slices[s];
    if (!slice) return;
    emitRoiReveal({ sopInstanceUid: slice.sopInstanceUid, frame: frameIndexOf(slice.imageId), seriesUid: context.seriesUid });
  };

  const numbers = (list: number[]) => list.map((s) => `#${s + 1}`).join(" ");

  return (
    <div style={layer}>
      <div style={box} role="dialog" aria-label={t("roiMgr.replace.title")} data-testid="replace-dialog">
        <div style={{ fontWeight: 600 }}>{t("roiMgr.replace.title")}</div>
        {request && <div style={warn} data-testid="replace-requester">{t("roiMgr.replace.requester", { client: request.client })}</div>}
        <div style={note}>{context.seriesDescription || context.modality} / {rois.map((r) => r.name).join(" + ")}</div>
        {!source && !refusal && <div>{t("roiMgr.replace.loading")}</div>}
        {refusal && <div style={warn} data-testid="replace-refusal">{refusal}</div>}
        {source && (
          <>
            <div style={line}>
              <span style={head}>{t("roiMgr.replace.side")}</span>
              {(["outside", "inside"] as const).map((s) => (
                <label key={s}><input type="radio" checked={side === s} onChange={() => { setSide(s); setMsg(null); }} data-testid={`replace-side-${s}`} /> {t(`roiMgr.replace.${s}`)}</label>
              ))}
            </div>
            <div style={{ ...line, flexWrap: "wrap" }}>
              <span style={head}>{t("roiMgr.replace.value")}</span>
              <input type="number" value={valueText} style={{ width: 90 }} onChange={(e) => { setValueText(e.target.value); setMsg(null); }} data-testid="replace-value" />
              {unit}
              {context.modality.toUpperCase() === "CT" && (
                <button onClick={() => setValueText("-1000")} data-testid="replace-value-air">{t("roiMgr.replace.air")}</button>
              )}
              <button onClick={() => setValueText(String(Number((source.stats.min * source.suvScale).toPrecision(7))))} data-testid="replace-value-min">
                {t("roiMgr.replace.min", { value: Number((source.stats.min * source.suvScale).toPrecision(4)) })}
              </button>
            </div>
            {check && !check.ok && <div style={warn} data-testid="replace-value-error">{t(`roiMgr.replace.badValue.${check.reason}`)}</div>}
            {check?.ok && !check.exact && (
              <div style={note}>{t("roiMgr.replace.quantized", { error: withUnit(Number((check.errorBound * source.suvScale).toPrecision(2))) })}</div>
            )}
            {source.suvScale !== 1 && <div style={note}>{t("roiMgr.replace.suvNote")}</div>}
            {stored?.rounded && check?.ok && (
              <div style={note} data-testid="replace-rounded">{t("roiMgr.replace.rounded", { value: withUnit(Number((stored.value * source.suvScale).toPrecision(5))) })}</div>
            )}
            <div style={note} data-testid="replace-summary">
              {t("roiMgr.replace.summary", { roi: roiSlices.length, total: outputCount })}
            </div>
            {gapSlices.length > 0 && (
              <div style={gapBox} data-testid="replace-gaps">
                <div style={warn} data-testid="replace-gap-count">{t("roiMgr.replace.gaps", { n: gapSlices.length })}</div>
                <div style={{ ...line, flexWrap: "wrap", maxHeight: 48, overflow: "auto" }}>
                  {gapSlices.map((s) => (
                    <button key={s} style={link} onClick={() => reveal(s)} title={t("roiMgr.replace.reveal")}>#{s + 1}</button>
                  ))}
                </div>
                {FILLS.map((f) => (
                  <label key={f}><input type="radio" name="gap-fill" checked={gapFill === f} onChange={() => { setGapFill(f); setMsg(null); }} data-testid={`replace-fill-${f}`} /> {t(`roiMgr.replace.fill.${f}`)}</label>
                ))}
                {filled && (
                  <div style={previews}>
                    {gapSlices.map((s) => <Preview key={s} source={source} fg={filled.fg} slice={s} />)}
                  </div>
                )}
                {emptyFill.length > 0 && <div style={warn} data-testid="replace-fill-empty">{t("roiMgr.replace.emptyFill", { slices: numbers(emptyFill) })}</div>}
                <div style={note}>{t("roiMgr.replace.gapLimit")}</div>
              </div>
            )}
            <label style={line}>
              <span style={head}>{t("roiMgr.replace.seriesName")}</span>
              <input value={name} maxLength={64} style={{ flex: 1 }} onChange={(e) => setNameText(e.target.value)} data-testid="replace-name" />
            </label>
          </>
        )}
        {msg && <div data-testid="replace-result">{msg}</div>}
        <div style={{ ...line, justifyContent: "flex-end" }}>
          <button onClick={() => void run()} disabled={!canRun} data-testid="replace-run">{t("roiMgr.replace.run")}</button>
          <button onClick={onClose} disabled={busy} data-testid="replace-close">{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}

/** 欠けスライスの、元画像と埋めた後の ROI。 */
function Preview({ source, fg, slice }: { source: MaskReplaceSource; fg: Uint8Array; slice: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { cols, rows } = source.layout;
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    const data = source.slices[slice]?.values;
    if (!ctx || !data) return;
    const image = ctx.createImageData(cols, rows);
    const low = source.window.center - source.window.width / 2;
    const base = slice * cols * rows;
    for (let i = 0; i < cols * rows; i++) {
      const g = Math.max(0, Math.min(255, ((data[i] - low) / source.window.width) * 255));
      const on = fg[base + i] === 1;
      image.data[4 * i] = on ? g * 0.5 + 128 : g;
      image.data[4 * i + 1] = on ? g * 0.5 + 60 : g;
      image.data[4 * i + 2] = on ? g * 0.5 : g;
      image.data[4 * i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }, [source, fg, slice, cols, rows]);
  const scale = PREVIEW_PX / Math.max(cols, rows);
  return (
    <figure style={{ margin: 0, flex: "none", textAlign: "center" }}>
      <canvas ref={ref} width={cols} height={rows} style={{ width: cols * scale, height: rows * scale, background: "#000" }} data-testid={`replace-preview-${slice + 1}`} />
      <figcaption style={note}>#{slice + 1}</figcaption>
    </figure>
  );
}

// 背後のビューアは操作できるようにする（欠けスライスへの移動を見るため）。
const layer: CSSProperties = { position: "fixed", inset: 0, zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" };
const box: CSSProperties = { pointerEvents: "auto", background: "#fff", color: "#1f2933", border: "1px solid #c4ccd4", borderRadius: 8, padding: 14, width: 440, maxHeight: "90vh", overflow: "auto", display: "flex", flexDirection: "column", gap: 8, fontSize: 13, boxShadow: "0 8px 30px rgba(0,0,0,0.35)" };
const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const head: CSSProperties = { width: 80, flex: "none", color: "#5a6672" };
const note: CSSProperties = { color: "#5a6672", fontSize: 12 };
const warn: CSSProperties = { color: "#b3261e" };
const link: CSSProperties = { border: "none", background: "none", color: "#1d6fd1", cursor: "pointer", padding: 0, fontSize: 12 };
const gapBox: CSSProperties = { display: "flex", flexDirection: "column", gap: 4, border: "1px solid #e3b4b0", borderRadius: 6, padding: 8 };
const previews: CSSProperties = { display: "flex", gap: 8, overflowX: "auto", flex: "none" };
