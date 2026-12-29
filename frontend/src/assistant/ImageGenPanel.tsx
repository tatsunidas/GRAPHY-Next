/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 添付の画像 1 枚と入力欄の指示から画像を作る。送る前の確認は main が出す。
import { useEffect, useState } from "react";
import { desktop, type AiProvenance, type AiResolveResult } from "../desktopBridge";
import { postScreenCapture, screenCaptureDestination, type ScreenCaptureDestination } from "../viewer2d/screenCaptureSave";
import type { UiImage } from "./chatState";
import { annotateGenerated, generatedMeta } from "./imageGen";

type Translate = (k: string, v?: Record<string, string | number>) => string;

interface Result {
  url: string;
  original: UiImage;
  provenance?: AiProvenance;
  createdAt: Date;
  instruction: string;
}

export function ImageGenPanel({ images, instruction, busy, t }: { images: UiImage[]; instruction: string; busy: boolean; t: Translate }) {
  const bridge = desktop();
  const [resolved, setResolved] = useState<AiResolveResult | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [destination, setDestination] = useState<ScreenCaptureDestination | null>(null);

  useEffect(() => {
    void bridge?.aiResolve?.("image-to-image").then(setResolved);
  }, [bridge]);

  const source = result?.original.origin === "display" ? result.original.source : undefined;
  useEffect(() => {
    if (source) void screenCaptureDestination().then(setDestination);
  }, [source]);

  const ready = resolved?.ok === true && resolved.hasApiKey;
  const why = !ready
    ? "assistant.imagegen.noProvider"
    : images.length !== 1
      ? "assistant.imagegen.needOne"
      : !instruction.trim()
        ? "assistant.imagegen.needPrompt"
        : null;

  const run = async () => {
    const original = images[0];
    const prompt = instruction.trim();
    setRunning(true);
    setError(null);
    setSaved(null);
    try {
      const res = await bridge!.aiImageGenerate!({ prompt, imageBase64: original.base64, origin: original.origin });
      if (!res.ok) {
        setError(res.error === "egress-canceled" ? t("assistant.egress.egress-canceled") : t("assistant.imagegen.failed", { error: res.error }));
        return;
      }
      if (!res.image) {
        setError(t("assistant.imagegen.empty", { reason: res.blockReason ?? res.text ?? "?" }));
        return;
      }
      const url = await annotateGenerated(`data:${res.image.mimeType};base64,${res.image.base64}`);
      if (!url) {
        setError(t("assistant.imagegen.failed", { error: "decode" }));
        return;
      }
      setResult({ url, original, provenance: res.provenance, createdAt: new Date(), instruction: prompt });
    } catch (e) {
      setError(t("assistant.imagegen.failed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setRunning(false);
    }
  };

  const savePng = () => {
    if (!result) return;
    const a = document.createElement("a");
    a.href = result.url;
    a.download = `ai-generated-${result.createdAt.toISOString().replace(/[:.]/g, "-")}.png`;
    a.click();
  };

  const saveDicom = async () => {
    if (!result || !source) return;
    setSaving(true);
    setError(null);
    try {
      const r = await postScreenCapture(generatedMeta(source, result.provenance, result.createdAt, result.instruction), result.url);
      setSaved(t("assistant.imagegen.saved", { n: r.seriesNumber }));
    } catch (e) {
      setError(t("assistant.imagegen.saveFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setSaving(false);
    }
  };

  // 画像が無く、結果も無ければ何も出さない（結果は、添付を外しても破棄するまで残す）
  if (images.length === 0 && !result && !running) return null;

  return (
    <div style={S.root} data-testid="assistant-imagegen">
      {images.length > 0 && <div style={S.row}>
        <button style={S.btn} disabled={busy || running || why !== null} onClick={() => void run()} title={t("assistant.imagegen.cancelNote")} data-testid="assistant-imagegen-run">
          {running ? t("assistant.imagegen.running") : t("assistant.imagegen.run")}
        </button>
        <span style={S.dim} data-testid="assistant-imagegen-why">
          {resolved === null ? "" : why ? t(why) : t("assistant.imagegen.cancelNote")}
        </span>
      </div>}
      {error && (
        <div style={S.err} data-testid="assistant-imagegen-error">
          {error}
        </div>
      )}
      {result && (
        <div data-testid="assistant-imagegen-result">
          <div style={S.banner} role="alert">
            <strong>{t("assistant.imagegen.banner")}</strong> {t("assistant.imagegen.bannerDetail")}
          </div>
          <div style={S.pair}>
            <figure style={S.fig}>
              <img src={result.original.url} alt="" style={S.img} />
              <figcaption style={S.dim}>{t("assistant.imagegen.original")}</figcaption>
            </figure>
            <figure style={S.fig}>
              <img src={result.url} alt="" style={S.img} data-testid="assistant-imagegen-image" />
              <figcaption style={S.dim}>{t("assistant.imagegen.result")}</figcaption>
            </figure>
          </div>
          <div style={S.dim}>
            {t("assistant.imagegen.meta", {
              provider: result.provenance?.endpointHost ?? "?",
              model: result.provenance?.model ?? "?",
              at: result.createdAt.toLocaleString(),
            })}
          </div>
          <div style={S.row}>
            <button style={S.btn} onClick={() => { setResult(null); setSaved(null); setError(null); }} data-testid="assistant-imagegen-discard">
              {t("assistant.imagegen.discard")}
            </button>
            <button style={S.btn} onClick={savePng} data-testid="assistant-imagegen-png">
              {t("assistant.imagegen.savePng")}
            </button>
            <button style={S.btn} disabled={!source || saving || saved !== null} onClick={() => void saveDicom()} data-testid="assistant-imagegen-dicom">
              {t("assistant.imagegen.saveDicom")}
            </button>
          </div>
          {!source && <div style={S.dim} data-testid="assistant-imagegen-nodicom">{t("assistant.imagegen.saveDicomOnlyDisplay")}</div>}
          {source && destination?.kind === "auto-send" && <div style={S.warn}>{t("assistant.imagegen.autoSend", { aeTitle: destination.aeTitle })}</div>}
          {source && destination?.kind === "web" && <div style={S.warn}>{t("assistant.imagegen.web")}</div>}
          {saved && <div style={S.dim} data-testid="assistant-imagegen-saved">{saved}</div>}
        </div>
      )}
    </div>
  );
}

const S: Record<string, React.CSSProperties> = {
  root: { padding: "4px 12px", fontSize: 12, maxHeight: "50vh", overflowY: "auto", flex: "0 0 auto" },
  row: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "2px 0" },
  btn: { padding: "4px 10px", borderRadius: 6, border: "1px solid #5f6368", background: "transparent", color: "inherit", cursor: "pointer" },
  dim: { color: "#9aa0a6" },
  warn: { color: "#fdd663" },
  err: { color: "#f28b82", overflowWrap: "anywhere" },
  banner: { background: "#8c1d18", color: "#fff", borderRadius: 6, padding: "6px 8px", margin: "4px 0" },
  pair: { display: "flex", gap: 8, alignItems: "flex-start" },
  fig: { margin: 0, flex: 1, minWidth: 0, textAlign: "center" },
  img: { maxWidth: "100%", maxHeight: 220, borderRadius: 4 },
};
