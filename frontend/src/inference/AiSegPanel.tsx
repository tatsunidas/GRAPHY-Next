/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「AI 分割」の右パネル。状態は `viewer/aiSegSession.ts`。画像の上の指定と仮のマスクは、パネルが開いている間だけ
 * タイルに重ねる層（`viewer/maskOverlay.ts`）に描く。
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useI18n } from "../i18n/i18n";
import { describeInferenceError } from "../plugins/pluginInferenceApi";
import {
  aiSegHasDraft, aiSegVolumeMl, cancelAiSegClose, checkAiSegAlive, closeAiSeg, connectAiSeg, getAiSeg,
  requestCloseAiSeg, resetAiSeg, selectAiSegServer, sendAiSegPrompt, setAiSegInclude, setAiSegName,
  subscribeAiSeg, toggleAiSegTool, undoAiSeg, type AiSegTool,
} from "../viewer/aiSegSession";
import { createAiMaskRoi } from "../viewer/aiMaskRoi";
import { attachMaskOverlay, viewportOfTile, type MaskOverlay, type OverlayState } from "../viewer/maskOverlay";
import type { AiGrid } from "../viewer/aiSegGeometry";
import type { AiMaskOrigin } from "../viewer/aiMaskOrigin";
import { emitToast } from "../viewer/toast";

/** つながりを確かめる間隔。 */
const ALIVE_MS = 5000;
const DRAFT_RGBA = [60, 220, 110, 115];
const TOOLS: AiSegTool[] = ["point", "box", "scribble"];

export function maskSliceRgba(mask: Uint8Array, k: number, cols: number, rows: number, color: number[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(cols * rows * 4);
  const off = k * cols * rows;
  for (let i = 0; i < cols * rows; i++) if (mask[off + i]) out.set(color, i * 4);
  return out;
}

/** 指定と仮のマスクを出す先。渡さなければ 2D ビューアのタイル。 */
export interface AiSegSurface {
  /** 確定できたときの知らせの文のキー（既定は、同じ画面の ROI マネージャから保存する案内）。 */
  doneKey?: string;
  attach(grid: AiGrid, onState: (s: OverlayState) => void, onBoxBlocked: (blocked: boolean) => void): MaskOverlay;
  confirm(grid: AiGrid, mask: Uint8Array, roi: { label: string; note: string; origin: AiMaskOrigin }):
    Promise<{ ok: true } | { ok: false; error: string }>;
}

function tileSurface(tileId: string): AiSegSurface {
  return {
    attach: (grid, onState) => {
      const [cols, rows] = grid.dims;
      return attachMaskOverlay(
        tileId,
        grid,
        {
          slice: (k) => {
            const m = getAiSeg().mask;
            return m ? maskSliceRgba(m, k, cols, rows, DRAFT_RGBA) : null;
          },
          shapes: (k) => getAiSeg().prompts.filter((p) => p.shape.k === k).map((p) => p.shape),
        },
        onState,
      );
    },
    confirm: async (grid, mask, roi) => {
      const vp = viewportOfTile(tileId);
      if (!vp) return { ok: false, error: "no-viewport" };
      return createAiMaskRoi(vp.id, grid, mask, { ...roi, trackEdits: true });
    },
  };
}

/** @param tiles 表示中のタイル → そのシリーズ。指定先のタイルが閉じた・差し替わったら捨てる */
export function AiSegPanel({
  tiles,
  surface,
}: {
  tiles: Array<{ id: string; seriesUid: string }>;
  surface?: AiSegSurface;
}): ReactNode {
  const s = useSyncExternalStore(subscribeAiSeg, getAiSeg, getAiSeg);
  const { t } = useI18n();
  const overlay = useRef<MaskOverlay | null>(null);
  const [view, setView] = useState<OverlayState>("ok");
  const [confirming, setConfirming] = useState(false);

  const target = s.target;
  const gone = !!target && !tiles.some((x) => x.id === target.tileId && x.seriesUid === target.seriesUid);
  useEffect(() => {
    if (gone) closeAiSeg();
  }, [gone]);
  // 画面ごと閉じるときは残さない
  useEffect(() => () => closeAiSeg(), []);

  const grid = s.opened?.grid;
  const tileId = target?.tileId;
  const [boxBlocked, setBoxBlocked] = useState(false);
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const surfaceOf = (id: string) => surfaceRef.current ?? tileSurface(id);
  useEffect(() => {
    if (!grid || !tileId) return;
    const o = surfaceOf(tileId).attach(grid, setView, setBoxBlocked);
    overlay.current = o;
    return () => {
      o.dispose();
      overlay.current = null;
      setView("ok");
      setBoxBlocked(false);
    };
  }, [grid, tileId]);

  useEffect(() => {
    const tool = s.phase === "ready" && !s.busy ? s.tool : null;
    overlay.current?.setPointer(
      tool
        ? {
            kind: tool === "scribble" ? "path" : tool,
            include: s.include,
            done: (shape, world) => sendAiSegPrompt(tool, shape, world),
          }
        : null,
    );
  }, [s.phase, s.tool, s.include, s.busy, grid, tileId]);

  useEffect(() => overlay.current?.redraw(), [s.mask, s.prompts]);

  useEffect(() => {
    if (s.phase !== "ready") return;
    const timer = window.setInterval(() => void checkAiSegAlive(), ALIVE_MS);
    return () => window.clearInterval(timer);
  }, [s.phase]);

  // ウィンドウを閉じる・読み込み直すときは、先に確認する
  const draft = aiSegHasDraft();
  useEffect(() => {
    if (!draft) return;
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [draft]);

  if (!target) return null;

  const server = s.servers?.find((x) => x.id === s.serverId);
  const interactions = s.opened?.interactions ?? [];
  const count = (tool: AiSegTool) => s.prompts.filter((p) => p.tool === tool).length;

  const confirm = async () => {
    if (!s.opened || !s.mask) return emitToast(describeInferenceError("no-viewport"));
    if (view !== "ok") return emitToast(describeInferenceError("grid-mismatch-view"));
    const name = s.name.trim() || t("inference.seg.defaultName", { n: 1 });
    setConfirming(true);
    try {
      const made = await surfaceOf(target.tileId).confirm(s.opened.grid, s.mask, {
        label: name,
        note: t("inference.seg.note", { server: s.opened.server.label }),
        origin: {
          type: "SEMIAUTOMATIC",
          name: "nnInteractive",
          version: s.opened.version,
          environment: `inference server: ${s.opened.server.label}`,
        },
      });
      if (!made.ok) return emitToast(describeInferenceError(made.error));
      emitToast(t(surfaceRef.current?.doneKey ?? "inference.seg.done", { name }));
      closeAiSeg();
    } catch (e) {
      emitToast(`${describeInferenceError("request-failed")} (${String(e)})`);
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div style={panel} data-testid="ai-seg-panel">
      <div style={header}>{t("inference.seg.title")}</div>
      <Row label={t("inference.seg.server")}>
        {s.phase === "setup" && (s.servers?.length ?? 0) > 1 ? (
          <select value={s.serverId} onChange={(e) => selectAiSegServer(e.target.value)} data-testid="ai-seg-server">
            {s.servers!.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        ) : (
          <span data-testid="ai-seg-server-name">{s.opened?.server.label ?? server?.label ?? "—"}</span>
        )}
      </Row>
      <Row label={t("inference.seg.kind")}><span>nnInteractive</span></Row>
      <Row label={t("inference.seg.series")}><span style={{ textAlign: "right" }}>{target.seriesLabel}</span></Row>

      {s.phase === "setup" && (
        <>
          {s.servers === null && <div style={muted} data-testid="ai-seg-loading">{t("inference.seg.loading")}</div>}
          {s.servers?.length === 0 && <div style={bad} data-testid="ai-seg-no-server">{t("inference.seg.menu.none")}</div>}
          {s.notice && <div style={warn} data-testid="ai-seg-notice">{describeInferenceError(s.notice)}</div>}
          <button style={primary} disabled={!s.serverId} onClick={() => void connectAiSeg()} data-testid="ai-seg-connect">
            {t("inference.seg.connect")}
          </button>
          <div style={muted}>{t("inference.seg.connect.help")}</div>
        </>
      )}
      {s.phase === "connecting" && <div style={muted} data-testid="ai-seg-connecting">{t("inference.seg.connecting")}</div>}
      {s.phase === "failed" && (
        <>
          <div style={bad} role="alert" data-testid="ai-seg-error">{describeInferenceError(s.error ?? "other")}</div>
          {s.servers && s.serverId && (
            <button style={btn} onClick={() => void connectAiSeg()} data-testid="ai-seg-retry">{t("inference.seg.retry")}</button>
          )}
        </>
      )}

      {s.phase === "ready" && (
        <>
          <div style={section}>{t("inference.seg.tool")}</div>
          <div style={chips}>
            {TOOLS.map((tool) => (
              <button
                key={tool}
                style={dim(s.tool === tool ? chipOn : chip, !interactions.includes(tool) || (tool === "box" && boxBlocked))}
                aria-pressed={s.tool === tool}
                disabled={!interactions.includes(tool) || (tool === "box" && boxBlocked)}
                title={interactions.includes(tool) ? undefined : describeInferenceError("unsupported-interaction")}
                onClick={() => toggleAiSegTool(tool)}
                data-testid={`ai-seg-tool-${tool}`}
              >
                {t(`inference.seg.tool.${tool}`)}
              </button>
            ))}
          </div>
          <div style={muted}>{t(`inference.seg.tool.help.${s.tool ?? "none"}`)}</div>
          <div style={section}>{t("inference.seg.meaning")}</div>
          <div style={chips}>
            {[true, false].map((include) => (
              <button
                key={String(include)}
                style={s.include === include ? chipOn : chip}
                aria-pressed={s.include === include}
                onClick={() => setAiSegInclude(include)}
                data-testid={include ? "ai-seg-include" : "ai-seg-exclude"}
              >
                {t(include ? "inference.seg.include" : "inference.seg.exclude")}
              </button>
            ))}
          </div>
          {boxBlocked && <div style={warn} data-testid="ai-seg-oblique">{t("inference.seg.oblique")}</div>}
          {view === "grid-mismatch" && <div style={bad} data-testid="ai-seg-mismatch">{describeInferenceError("grid-mismatch-view")}</div>}
          {s.notice && <div style={warn} data-testid="ai-seg-notice">{describeInferenceError(s.notice)}</div>}
          <Row label={t("inference.seg.draft")}>
            <span data-testid="ai-seg-draft" data-voxels={s.foreground}>
              {t("inference.seg.draft.value", { voxels: s.foreground.toLocaleString(), ml: aiSegVolumeMl(s).toFixed(1) })}
            </span>
          </Row>
          <Row label={t("inference.seg.prompts")}>
            <span data-testid="ai-seg-count" data-total={s.prompts.length}>
              {t("inference.seg.prompts.value", { total: s.prompts.length, point: count("point"), box: count("box"), scribble: count("scribble") })}
            </span>
          </Row>
          {s.busy && <div style={muted} data-testid="ai-seg-busy">{t("inference.seg.sending")}</div>}
          <div style={chips}>
            <button
              style={dim(btn, s.busy || !s.prompts.length || !interactions.includes("undo"))}
              disabled={s.busy || !s.prompts.length || !interactions.includes("undo")}
              title={interactions.includes("undo") ? undefined : t("inference.seg.undo.unsupported")}
              onClick={undoAiSeg}
              data-testid="ai-seg-undo"
            >
              {t("inference.seg.undo")}
            </button>
            <button style={dim(btn, s.busy || !s.prompts.length)} disabled={s.busy || !s.prompts.length} onClick={resetAiSeg} data-testid="ai-seg-reset">
              {t("inference.seg.reset")}
            </button>
          </div>
          <Row label={t("inference.seg.name")}>
            <input style={{ flex: 1, minWidth: 0, marginLeft: 6 }} maxLength={64} value={s.name} onChange={(e) => setAiSegName(e.target.value)} data-testid="ai-seg-name" />
          </Row>
        </>
      )}

      <div style={footer}>
        <button style={btn} onClick={() => requestCloseAiSeg()} data-testid="ai-seg-cancel">{t("inference.seg.cancel")}</button>
        {s.phase === "ready" && (
          <button style={dim(primary, s.busy || confirming || !s.foreground)} disabled={s.busy || confirming || !s.foreground} onClick={() => void confirm()} data-testid="ai-seg-confirm">
            {t("inference.seg.confirm")}
          </button>
        )}
      </div>
      {s.phase === "ready" && <div style={muted}>{t("inference.seg.footnote")}</div>}
      {/* 重みの利用条件は、状態にかかわらず常に出す */}
      <div style={license} data-testid="ai-seg-license">
        {t("inference.seg.license", { license: s.opened?.license || t("inference.seg.license.unknown") })}
      </div>

      {s.pendingClose && (
        <div style={backdrop}>
          <div style={dialog} role="alertdialog" data-testid="ai-seg-close-confirm">
            <b>{t("inference.seg.close.title")}</b>
            <div style={{ margin: "6px 0 10px" }}>{t("inference.seg.close.body")}</div>
            <div style={footer}>
              <button style={btn} onClick={s.pendingClose} data-testid="ai-seg-discard">{t("inference.seg.close.discard")}</button>
              <button style={primary} onClick={cancelAiSegClose} autoFocus data-testid="ai-seg-back">{t("inference.seg.close.back")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
      <span style={{ color: "#5a6672", flexShrink: 0 }}>{label}</span>
      {children}
    </div>
  );
}

export const dim = (style: React.CSSProperties, disabled: boolean): React.CSSProperties =>
  disabled ? { ...style, opacity: 0.45, cursor: "not-allowed" } : style;
export const panel: React.CSSProperties = {
  width: 290, flexShrink: 0, overflowY: "auto", borderLeft: "1px solid #dfe3e8", background: "#fff",
  padding: 10, fontSize: 12, color: "#222", display: "flex", flexDirection: "column", gap: 6,
};
export const header: React.CSSProperties = { fontWeight: 600, color: "#0b5cad", fontSize: 13 };
const section: React.CSSProperties = { color: "#5a6672", marginTop: 4 };
export const muted: React.CSSProperties = { color: "#6b7682", fontSize: 11 };
const bad: React.CSSProperties = { color: "#b3261e", background: "#fdecea", borderRadius: 5, padding: "6px 8px" };
const warn: React.CSSProperties = { color: "#7a4d00", background: "#fff4d6", borderRadius: 5, padding: "6px 8px" };
export const chips: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 4 };
export const btn: React.CSSProperties = { border: "1px solid #cdd5de", borderRadius: 5, background: "#fff", cursor: "pointer", fontSize: 12, padding: "4px 10px" };
export const chip: React.CSSProperties = btn;
export const chipOn: React.CSSProperties = { ...btn, background: "#2b8aef", color: "#fff", border: "1px solid #2b8aef" };
export const primary: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", border: "1px solid #0b5cad" };
export const footer: React.CSSProperties = { display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 6 };
const license: React.CSSProperties = { ...muted, borderTop: "1px solid #e6eaee", paddingTop: 6 };
const backdrop: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", zIndex: 8200, display: "flex", alignItems: "center", justifyContent: "center" };
const dialog: React.CSSProperties = { background: "#fff", borderRadius: 8, padding: 14, width: 320, boxShadow: "0 8px 28px rgba(0,0,0,0.25)" };
