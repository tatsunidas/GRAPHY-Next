/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * レポートの［AI の下書き…］。材料を選ぶ → 本体の確認の窓（main）→ 根拠つきの文から人が選ぶ。
 * チェックは全部外した状態から始め、選んだ文の番号だけを呼び出し元へ返す。
 */
import { useEffect, useState } from "react";
import { fetchSeries, receiveReportAiDraft, type ReportAiSentence, type ReportKeyImageInput } from "../api";
import { desktop, type AiReportDraftCheck } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";
import { useModalEscape } from "../ui/useModalEscape";
import type { ViewerMode } from "../viewer/imageId";
import * as s from "../aireview/styles";
import { base64Of, fitImage, MAX_IMAGE_CHARS, MAX_TOTAL_CHARS, renderDraftImage, type DraftImage } from "./aiDraftImages";

type Destination = Extract<AiReportDraftCheck, { ok: true }>;

export function AiDraftDialog({
  mode,
  studyUid,
  keyImages,
  clinicalHistory,
  editedBy,
  save,
  onInsert,
  onClose,
}: {
  mode: ViewerMode;
  studyUid: string;
  keyImages: ReportKeyImageInput[];
  clinicalHistory: string;
  editedBy: string;
  /** 送る前にレポートを保存する（本体が、このレポートのキー画像かを確かめられるように）。戻り値はレポートの ID。 */
  save: () => Promise<string>;
  onInsert: (draftId: number, indices: number[]) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [dest, setDest] = useState<Destination | null>(null);
  const [images, setImages] = useState<DraftImage[] | null>(null);
  const [series, setSeries] = useState<Map<string, number | null>>(new Map());
  const [chosen, setChosen] = useState<boolean[]>([]);
  const [instruction, setInstruction] = useState(() => t("report.aiDraft.instructionDefault"));
  const [clinical, setClinical] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: number; sentences: ReportAiSentence[]; images: DraftImage[] } | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState(0);

  useModalEscape(() => {
    if (!busy) onClose();
  });

  const fail = (e: unknown) => setError(t("report.aiDraft.error", { error: e instanceof Error ? e.message : String(e) }));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // 使えないモデルのときは、画像を用意しない
        const check = await desktop()!.aiReportDraftCheck!();
        if (cancelled) return;
        if (!check.ok) {
          setError(
            check.error === "model-not-confirmed"
              ? t("report.aiDraft.modelNotConfirmed", { model: check.modelName ?? check.model ?? "" })
              : t("report.aiDraft.error", { error: check.error }),
          );
          return;
        }
        setDest(check);
        void fetchSeries(studyUid)
          .then((list) => !cancelled && setSeries(new Map(list.map((x) => [x.seriesInstanceUid, x.seriesNumber]))))
          .catch(() => undefined);
        const drawn: DraftImage[] = [];
        for (const k of keyImages) drawn.push(await renderDraftImage(mode, studyUid, k));
        if (cancelled) return;
        setImages(drawn);
        setChosen(drawn.map(() => true));
      } catch (e) {
        if (!cancelled) fail(e);
      }
    })();
    return () => {
      cancelled = true;
    };
    // 開いたときの材料で作る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = (images ?? []).filter((_, i) => chosen[i]);

  const send = async () => {
    if (!dest || selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const reportId = await save();
      const limit = Math.min(MAX_IMAGE_CHARS, Math.floor(MAX_TOTAL_CHARS / selected.length));
      const sent: DraftImage[] = [];
      for (const im of selected) sent.push({ ...im, src: await fitImage(im.src, limit) });
      const prompt = [
        instruction.trim(),
        clinical && clinicalHistory.trim() ? t("report.aiDraft.clinicalHeading", { text: clinicalHistory.trim() }) : "",
        t("report.aiDraft.format", { count: sent.length }),
      ]
        .filter(Boolean)
        .join("\n\n");
      const res = await desktop()!.aiReportDraft!({
        prompt,
        images: sent.map((im, i) => ({
          base64: base64Of(im.src),
          mask: im.mask,
          burnedIn: im.burnedIn,
          burnedInUnknown: im.burnedInUnknown,
          label: t("report.aiDraft.imageName", { n: i + 1 }),
        })),
      });
      if (!res.ok) {
        if (res.error !== "canceled") fail(res.error);
        return;
      }
      const got = await receiveReportAiDraft(reportId, {
        replyText: res.text,
        images: sent.map((im) => ({ sopInstanceUid: im.key.sopInstanceUid, frameNumber: im.key.frameNumber ?? null })),
        instruction: prompt,
        providerLabel: res.provenance.label,
        model: res.provenance.model,
        endpointHost: res.provenance.endpointHost,
        editedBy: editedBy || undefined,
      });
      if (got.sentences.length === 0) {
        setError(t("report.aiDraft.unreadable"));
        return;
      }
      setChecked(new Set());
      setShown(0);
      setDraft({ id: got.draftId, sentences: got.sentences, images: sent });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const insert = async () => {
    if (!draft || checked.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onInsert(draft.id, [...checked].sort((a, b) => a - b));
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };

  const evidenceLabel = (x: ReportAiSentence) => {
    if (x.problem === null) return t("report.aiDraft.evidence", { n: x.image! });
    if (x.problem === "NO_SUCH_IMAGE") {
      return x.image === null ? t("report.aiDraft.badImage") : t("report.aiDraft.noImage", { n: x.image });
    }
    return t(x.problem === "OUT_OF_RANGE" ? "report.aiDraft.outOfRange" : "report.aiDraft.noEvidence");
  };

  const current = draft?.sentences[shown];
  const currentImage = current && current.box && current.image ? draft!.images[current.image - 1] : undefined;

  return (
    <div style={{ ...s.overlay, zIndex: 1100 }}>
      <div data-testid="ai-draft-dialog" role="dialog" style={{ ...s.dialog, width: draft ? 940 : 640, maxWidth: "96vw", maxHeight: "92vh", display: "flex", flexDirection: "column" }}>
        <div style={s.header}>
          <b>{t(draft ? "report.aiDraft.title3" : "report.aiDraft.title1")}</b>
          <button style={closeBtn} disabled={busy} onClick={onClose} aria-label={t("common.close")} data-testid="ai-draft-close">
            ✕
          </button>
        </div>
        <div style={s.content}>
          {error && <div data-testid="ai-draft-error" role="alert" style={s.errorText}>{error}</div>}

          {!draft && dest && (
            <>
              <div>
                <b>{t("report.aiDraft.images")}</b> <span style={s.muted}>{t("report.aiDraft.imagesHint")}</span>
              </div>
              {!images && !error && <div style={s.muted}>{t("report.aiDraft.preparing")}</div>}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "6px 0" }}>
                {images?.map((im, i) => (
                  <label key={i} style={thumbCard}>
                    <img src={im.src} alt="" style={{ width: 170, height: 130, objectFit: "contain", background: "#000" }} />
                    <span style={{ display: "block", paddingTop: 3 }}>
                      <input type="checkbox" data-testid="ai-draft-image" checked={chosen[i] ?? false} disabled={busy}
                        onChange={(e) => setChosen((prev) => prev.map((v, j) => (j === i ? e.target.checked : v)))} />{" "}
                      {/* 番号は送る順（根拠はこの番号で返る） */}
                      {chosen[i] && t("report.aiDraft.imageName", { n: chosen.slice(0, i + 1).filter(Boolean).length })}
                      {t("report.aiDraft.imageSource", { series: series.get(im.key.seriesInstanceUid) ?? "?", label: im.key.label ?? "" })}
                    </span>
                  </label>
                ))}
              </div>
              <div style={s.formRow}>
                <span>{t("report.aiDraft.destination")}</span>
                <span data-testid="ai-draft-destination">{t("report.aiDraft.destinationValue", { label: dest.label, model: dest.model })}</span>
              </div>
              <label style={{ display: "block", paddingTop: 6 }}>
                <span style={s.muted}>{t("report.aiDraft.instruction")}</span>
                <textarea data-testid="ai-draft-instruction" rows={2} maxLength={2000} disabled={busy} value={instruction}
                  onChange={(e) => setInstruction(e.target.value)} style={{ ...s.input, width: "100%", boxSizing: "border-box", resize: "vertical" }} />
              </label>
              <label style={{ display: "block", paddingTop: 4 }}>
                <input type="checkbox" data-testid="ai-draft-clinical" checked={clinical} disabled={busy || !clinicalHistory.trim()}
                  onChange={(e) => setClinical(e.target.checked)} />{" "}
                {t("report.aiDraft.clinical")} <span style={s.muted}>{t("report.aiDraft.clinicalHint")}</span>
              </label>
              {busy && <div style={s.muted}>{t("report.aiDraft.sending")}</div>}
            </>
          )}

          {draft && (
            <>
              <div style={warnBox}>
                {t("report.aiDraft.warning")} <b>{t("report.aiDraft.warningStrong")}</b>
              </div>
              <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                <div style={{ flex: 1, maxHeight: "56vh", overflow: "auto" }}>
                  {draft.sentences.map((x, i) => (
                    <div key={x.index} data-testid="ai-draft-sentence" data-problem={x.problem ?? ""} onClick={() => setShown(i)}
                      style={i === shown ? { ...card, border: "1px solid #2b8aef", background: "#eef5ff" } : card}>
                      <input type="checkbox" data-testid="ai-draft-check" aria-label={x.text} disabled={busy} checked={checked.has(x.index)}
                        onFocus={() => setShown(i)}
                        onChange={(e) =>
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(x.index);
                            else next.delete(x.index);
                            return next;
                          })
                        }
                      />{" "}
                      {x.text}
                      <div style={{ padding: "3px 0 0 22px" }}>
                        <span style={s.pill(x.problem === null ? "plain" : "ng")}>{evidenceLabel(x)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ width: 380, textAlign: "center" }}>
                  {currentImage && current?.box ? (
                    <>
                      <div style={{ position: "relative", display: "inline-block", lineHeight: 0 }}>
                        <img src={currentImage.src} alt="" style={{ maxWidth: 380, maxHeight: "50vh" }} data-testid="ai-draft-evidence-image" />
                        <div data-testid="ai-draft-evidence-box"
                          style={{
                            position: "absolute",
                            left: `${current.box[0] / 10}%`,
                            top: `${current.box[1] / 10}%`,
                            width: `${(current.box[2] - current.box[0]) / 10}%`,
                            height: `${(current.box[3] - current.box[1]) / 10}%`,
                            border: "3px solid #ffd23f",
                            boxSizing: "border-box",
                          }}
                        />
                      </div>
                      <div style={{ paddingTop: 4 }}>{t("report.aiDraft.evidenceCaption", { n: current.image! })}</div>
                    </>
                  ) : (
                    <div style={s.muted}>{t("report.aiDraft.noBoxCaption")}</div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
        <div style={{ ...s.actions, alignItems: "center", padding: "10px 16px" }}>
          {draft ? (
            <>
              <span style={{ flex: 1 }} data-testid="ai-draft-count">
                {t("report.aiDraft.selected", { n: checked.size, total: draft.sentences.length })}
              </span>
              <button style={s.btn} disabled={busy} onClick={onClose} data-testid="ai-draft-discard">{t("report.aiDraft.discard")}</button>
              <button style={s.primaryBtn(busy || checked.size === 0)} disabled={busy || checked.size === 0} onClick={() => void insert()} data-testid="ai-draft-insert">
                {t("report.aiDraft.insert", { n: checked.size })}
              </button>
            </>
          ) : (
            <>
              <button style={s.btn} disabled={busy} onClick={onClose} data-testid="ai-draft-cancel">{t("report.aiDraft.cancel")}</button>
              <button style={s.primaryBtn(busy || selected.length === 0)} disabled={busy || selected.length === 0} onClick={() => void send()} data-testid="ai-draft-next">
                {t("report.aiDraft.next")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const closeBtn: React.CSSProperties = { border: "none", background: "transparent", fontSize: 16, cursor: "pointer", color: "#666" };
const thumbCard: React.CSSProperties = { border: "1px solid #d7dde3", borderRadius: 6, padding: 4, background: "#fafbfc", cursor: "pointer" };
const warnBox: React.CSSProperties = { padding: "6px 10px", background: "#fdf0e3", border: "1px solid #e0b884", borderRadius: 4, color: "#8a4b00", marginBottom: 8 };
const card: React.CSSProperties = { border: "1px solid #dfe6ee", borderRadius: 4, padding: "5px 8px", marginBottom: 6, cursor: "pointer" };
