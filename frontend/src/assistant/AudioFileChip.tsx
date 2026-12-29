/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 添付した音声ファイルを文字にする。結果は入力欄へ入れるだけで、自動では送らない。
import { useEffect, useState } from "react";
import { desktop, type AiResolveResult } from "../desktopBridge";

export interface AudioPick {
  file: File;
}

/** main の上限（base64 で 14 MiB）に収まる大きさ。 */
export const MAX_AUDIO_FILE_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  mpga: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  webm: "audio/webm",
};

/** ブラウザの申告する MIME は環境で揺れるので、拡張子を優先する。 */
export function audioMime(name: string, type: string): string {
  return MIME_BY_EXT[name.toLowerCase().split(".").pop() ?? ""] ?? type;
}

export function formatDuration(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("read"));
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.readAsDataURL(file);
  });
}

type Translate = (k: string, v?: Record<string, string | number>) => string;

export function AudioFileChip({ pick, t, onText, onClose }: { pick: AudioPick; t: Translate; onText: (text: string) => void; onClose: () => void }) {
  const bridge = desktop();
  const [resolved, setResolved] = useState<AiResolveResult | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void bridge?.aiResolve?.("speech-to-text").then(setResolved);
  }, [bridge, pick]);

  useEffect(() => {
    setError(null);
    setDuration(null);
    if (typeof URL.createObjectURL !== "function") return;
    const url = URL.createObjectURL(pick.file);
    const el = document.createElement("audio");
    el.preload = "metadata";
    el.onloadedmetadata = () => setDuration(Number.isFinite(el.duration) ? el.duration : null);
    el.src = url;
    return () => {
      el.onloadedmetadata = null;
      URL.revokeObjectURL(url);
    };
  }, [pick]);

  const ready = resolved?.ok === true && resolved.hasApiKey;

  const run = async () => {
    setError(null);
    if (pick.file.size > MAX_AUDIO_FILE_BYTES) {
      setError(t("assistant.audio.tooLarge"));
      return;
    }
    setBusy(true);
    try {
      const base64 = await readBase64(pick.file);
      const res = await bridge!.aiTranscribe!({ audio: { base64, mimeType: audioMime(pick.file.name, pick.file.type) } });
      if (!res.ok) setError(t("assistant.audio.failed", { error: res.error }));
      else if (!res.text.trim()) setError(t("assistant.audio.failed", { error: "empty-transcript" }));
      else {
        onText(res.text.trim());
        onClose();
      }
    } catch (e) {
      setError(t("assistant.audio.failed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={S.root} data-testid="assistant-audio">
      <span style={S.chip}>
        {pick.file.name}
        {duration !== null ? `（${formatDuration(duration)}）` : ""}
        <button style={S.x} onClick={onClose} disabled={busy} aria-label={t("assistant.audio.remove")} data-testid="assistant-audio-remove">
          ×
        </button>
      </span>
      <button style={S.btn} onClick={() => void run()} disabled={busy || !ready || !bridge?.aiTranscribe} data-testid="assistant-audio-run">
        {busy ? t("assistant.audio.running") : t("assistant.audio.run")}
      </button>
      <span style={S.dim} data-testid="assistant-audio-dest">
        {resolved === null
          ? ""
          : !ready
            ? t("assistant.audio.noProvider")
            : resolved.ok && resolved.thisPc
              ? t("assistant.audio.destPc")
              : t("assistant.audio.dest", { label: resolved.ok ? `${resolved.label}（${resolved.endpointHost}）` : "" })}
      </span>
      <span style={{ ...S.dim, flex: "1 1 100%" }}>{t("assistant.audio.note")}</span>
      {error && (
        <span style={S.err} data-testid="assistant-audio-error">
          {error}
        </span>
      )}
    </div>
  );
}

const S: Record<string, React.CSSProperties> = {
  root: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "4px 12px", fontSize: 12 },
  chip: { display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", border: "1px solid #5f6368", borderRadius: 12 },
  x: { border: "none", background: "none", color: "inherit", cursor: "pointer", padding: 0 },
  btn: { padding: "4px 10px", borderRadius: 6, border: "1px solid #5f6368", background: "transparent", color: "inherit", cursor: "pointer" },
  dim: { color: "#9aa0a6" },
  err: { color: "#f28b82", flex: "1 1 100%", overflowWrap: "anywhere" },
};
