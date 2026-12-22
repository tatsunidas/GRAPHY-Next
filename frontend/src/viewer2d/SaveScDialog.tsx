/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n";
import type { CaptureOptions, TileSnapshot } from "../viewer/screenCaptureCompose";
import type { SaveScReply, SaveScRequest } from "./assistantBridge";
import { REQUEST_TIMEOUT_MS } from "./MaskReplaceDialog";
import { DEFAULT_SC_DESCRIPTION, type ScreenCaptureDestination, type ScreenCaptureResult } from "./screenCaptureSave";

/** 保存で一緒に送る、画像以外の指定。 */
export interface SaveExtra {
  containsPatientText: boolean;
  pixelSpacing: [number, number] | null;
}

export function SaveScDialog({ snapshot, destination, save, onSaved, onClose, request }: {
  snapshot: TileSnapshot;
  /** 外部 AI クライアントの依頼で開いたとき。チェックの初期値・説明・結果の返却先。 */
  request?: SaveScRequest & { onResult: (r: SaveScReply) => void };
  destination: () => Promise<ScreenCaptureDestination>;
  save: (pngDataUrl: string, description: string, extra: SaveExtra) => Promise<ScreenCaptureResult>;
  onSaved: (result: ScreenCaptureResult) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const av = snapshot.available;
  // 画面に出ている種類は既定でオン（カラーバーだけオフ）。画面に無い種類は選べず、入らない。
  const init = request?.init;
  const [opts, setOpts] = useState<CaptureOptions>({ roi: av.roi && (init?.roi ?? true), text: av.text && (init?.text ?? true), orient: av.orient && (init?.orient ?? true), colorbar: av.colorbar && (init?.colorbar ?? false) });
  const [description, setDescription] = useState(request?.description?.trim() || DEFAULT_SC_DESCRIPTION);
  const [dest, setDest] = useState<ScreenCaptureDestination | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [rendering, setRendering] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  // 依頼への返事は 1 回だけ。保存されないまま閉じた・時間切れなら declined。
  const repliedRef = useRef(false);
  const reply = (r: SaveScReply) => {
    if (repliedRef.current) return;
    repliedRef.current = true;
    request?.onResult(r);
  };
  const latest = useRef({ reply, onClose });
  latest.current = { reply, onClose };
  useEffect(() => {
    if (!request) return;
    const timer = setTimeout(() => {
      if (savingRef.current || repliedRef.current) return;
      latest.current.reply({ ok: false, error: "declined" });
      latest.current.onClose();
    }, REQUEST_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
      if (!savingRef.current) latest.current.reply({ ok: false, error: "declined" });
    };
    // 窓を開いた時点の依頼を使う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    void destination().then((d) => { if (alive) setDest(d); });
    return () => { alive = false; };
  }, [destination]);
  // 選択のたびに作り直す。保存するのは、いま見えているプレビューそのもの。
  useEffect(() => {
    let alive = true;
    setRendering(true);
    snapshot.render(opts).then((url) => { if (alive) { setImage(url); setRendering(false); } })
      .catch(() => { if (alive) { setImage(null); setRendering(false); } });
    return () => { alive = false; };
  }, [snapshot, opts]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async () => {
    if (savingRef.current || rendering || !image || !dest) return;
    savingRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await save(image, description, { containsPatientText: opts.text, pixelSpacing: snapshot.pixelSpacing });
      reply({ ok: true, data: { seriesInstanceUid: result.seriesInstanceUid, seriesNumber: result.seriesNumber, roi: opts.roi, text: opts.text, orient: opts.orient, colorbar: opts.colorbar, containsPatientText: opts.text, pixelSpacingWritten: snapshot.pixelSpacing !== null, seriesDescription: description.trim() || DEFAULT_SC_DESCRIPTION } });
      onSaved(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      savingRef.current = false;
      setBusy(false);
    }
  };
  const check = (key: keyof CaptureOptions, label: string, testId: string) => (
    <label style={row}>
      <input type="checkbox" checked={opts[key]} disabled={!av[key] || busy}
        onChange={(e) => setOpts((o) => ({ ...o, [key]: e.target.checked }))} data-testid={testId} />
      {label}
    </label>
  );

  const notice = dest?.kind === "auto-send" ? t("saveSc.dest.autoSend", { ae: dest.aeTitle })
    : dest?.kind === "web" ? t("saveSc.dest.web")
    : dest?.kind === "unknown" ? t("saveSc.dest.unknown")
    : null;

  return (
    <div style={backdrop} data-testid="save-sc-dialog">
      <div style={card} role="dialog" aria-label={t("saveSc.title")}>
        <div style={titleBar}>{t("saveSc.title")}</div>
        {request && <div style={warn} data-testid="save-sc-requester">{t("saveSc.requester", { client: request.client })}</div>}
        {image
          ? <img src={image} alt="" style={preview} data-testid="save-sc-preview" />
          : <div style={rendering ? note : errorBox} data-testid={rendering ? "save-sc-rendering" : "save-sc-roi-failed"}>{rendering ? t("saveSc.rendering") : t("saveSc.roiFailed")}</div>}
        {check("roi", t("saveSc.includeRoi", { n: snapshot.roiCount }), "save-sc-include-roi")}
        {check("text", t("saveSc.includeText"), "save-sc-include-text")}
        {check("orient", t("saveSc.includeOrient"), "save-sc-include-orient")}
        {check("colorbar", t("saveSc.includeColorbar"), "save-sc-include-colorbar")}
        {opts.text && <div style={warn} data-testid="save-sc-text-warn">{t("saveSc.textWarn")}</div>}
        <label style={row}>
          {t("saveSc.description")}
          <input type="text" value={description} maxLength={64} disabled={busy}
            onChange={(e) => setDescription(e.target.value)} style={{ flex: 1 }} data-testid="save-sc-description" />
        </label>
        <div style={note}>{t("saveSc.paintNote")}</div>
        {notice && <div style={warn} data-testid="save-sc-destination">{notice}</div>}
        {error && <div style={errorBox} data-testid="save-sc-error">{t("saveSc.failed", { msg: error })}</div>}
        <div style={buttons}>
          <button type="button" onClick={onClose} disabled={busy} data-testid="save-sc-cancel">{t("common.cancel")}</button>
          <button type="button" style={primary} onClick={() => void submit()} disabled={busy || rendering || !image || !dest} data-testid="save-sc-save">
            {busy ? t("saveSc.saving") : t("saveSc.save")}
          </button>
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
  width: 520, maxWidth: "94vw", maxHeight: "94vh", overflow: "auto", background: "#fff", borderRadius: 10,
  boxShadow: "0 10px 40px rgba(0,0,0,0.3)", padding: 16, fontSize: 13, color: "#222",
  display: "flex", flexDirection: "column", gap: 10,
};
const titleBar: React.CSSProperties = { fontSize: 15, fontWeight: 600 };
const preview: React.CSSProperties = { width: "100%", maxHeight: "46vh", objectFit: "contain", background: "#000" };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8 };
const note: React.CSSProperties = { color: "#667", fontSize: 12 };
const warn: React.CSSProperties = { color: "#7a4b00", background: "#fdecc8", borderRadius: 4, padding: "6px 8px" };
const errorBox: React.CSSProperties = { color: "#a40000", background: "#fdecec", borderRadius: 4, padding: "6px 8px" };
const buttons: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 8 };
const primary: React.CSSProperties = { background: "#1a5fb4", color: "#fff", border: "1px solid #1a5fb4", borderRadius: 4, padding: "4px 12px" };
