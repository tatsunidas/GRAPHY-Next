/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「AI のマスクを直しています」の右パネル。依頼された AI の SEG を表示中の元の画像の塗り ROI にし、直したら
 * 新しい SEG（SEMIAUTOMATIC）として保存して、依頼元の窓へ知らせる。AI の結果の SEG は読むだけで変えない。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getRenderingEngines } from "@cornerstonejs/core";
import { segmentation as csSeg } from "@cornerstonejs/tools";
import { readDicomSegMerged } from "../api";
import { emitDbChanged } from "../dbEvents";
import { desktop } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";
import { emitSeriesRefresh } from "../viewer/viewerRefresh";
import { aiCustomOf } from "../viewer/aiMaskOrigin";
import { viewportOfTile } from "../viewer/maskOverlay";
import { importMaskFrames } from "../viewer/maskFrames";
import { revealNearestPainted } from "../viewer/maskReveal";
import { maskSliceSummary } from "../viewer/roi3d";
import { deleteRoiMaskMeta, getRoiMaskMeta, setEditOff, setRoiMaskMeta } from "../viewer/roiMaskStore";
import { totalRejected } from "../viewer/segFramePlacement";
import { activateMask } from "../viewer/segmentation";
import { exportMaskAsSeg, segExportRefusal } from "../viewer/segExport";
import { announceSegReviseSaved, SEG_REVISE_KEY, takeSegRevise, type SegReviseRequest } from "../viewer/segRevise";
import { emitToast } from "../viewer/toast";
import { hasOverlap } from "./segOverlap";
import { btn, footer, header, muted, panel, primary, dim } from "./AiSegPanel";

/** 元の画像のタイルが開くのを待つ上限。 */
const OPEN_TIMEOUT_MS = 30_000;

type Phase = "waiting" | "loading" | "editing" | "saving" | "failed";

interface Session {
  req: SegReviseRequest;
  phase: Phase;
  maskId?: string;
  tileId?: string;
  error?: string;
}

function removeMask(maskId: string): void {
  try {
    csSeg.removeSegmentation(maskId);
  } catch {
    /* すでに無い */
  }
  deleteRoiMaskMeta(maskId);
  for (const e of getRenderingEngines() ?? []) e.render();
}

/** @param tiles 表示中のタイル → そのシリーズ */
export function SegRevisePanel({ tiles }: { tiles: Array<{ id: string; seriesUid: string }> }): ReactNode {
  const { t } = useI18n();
  const [session, setSession] = useState<Session | null>(null);
  const [confirm, setConfirm] = useState<"save" | "cancel" | null>(null);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // 依頼は、この窓が開く前（localStorage）にも、開いた後（storage イベント）にも届く
  useEffect(() => {
    const take = () => {
      const req = takeSegRevise();
      if (!req) return;
      // 直している途中のものは、黙って置き換えない
      if (sessionRef.current && sessionRef.current.phase !== "failed") return emitToast(t("inference.revise.busy"));
      setConfirm(null);
      setSession({ req, phase: "waiting" });
    };
    take();
    const onStorage = (e: StorageEvent) => {
      if (e.key === SEG_REVISE_KEY && e.newValue) take();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [t]);

  const load = useCallback(async (req: SegReviseRequest, tileId: string) => {
    const mine = (next: Partial<Session>) => setSession((s) => (s?.req.id === req.id ? { ...s, ...next } : s));
    const fail = (error: string) => mine({ phase: "failed", error });
    mine({ phase: "loading", tileId });
    try {
      const seg = await readDicomSegMerged(req.studyUid, req.segSeriesUid);
      if (!seg?.segments.length) return fail(t("inference.revise.err.read"));
      // 重なりのある区域は 1 つの塗り ROI にできない（直していない画素が消える）
      if (hasOverlap(seg.segments)) return fail(t("inference.revise.err.overlap"));
      const vp = viewportOfTile(tileId);
      if (!vp) return fail(t("inference.revise.err.open"));
      const name = seg.segments.map((s) => s.label).join(", ").slice(0, 48);
      const made = await importMaskFrames(vp as unknown as Record<string, unknown>, seg, t("inference.revise.roiName", { name }), undefined, true);
      if (!made || totalRejected(made.rejected) > 0 || !made.segmentationId) {
        if (made?.segmentationId) removeMask(made.segmentationId);
        return fail(t("inference.revise.err.grid"));
      }
      const id = made.segmentationId;
      setRoiMaskMeta(id, {
        custom: {
          ...getRoiMaskMeta(id)?.custom,
          ...aiCustomOf({ type: "SEMIAUTOMATIC", name: req.model.name, version: req.model.version }),
        },
      });
      // 編集対象を切っている状態（対象のマスクを消した直後など）でも、開いたマスクは直せる状態にする
      setEditOff(false);
      activateMask(id, undefined, vp.id);
      for (const e of getRenderingEngines() ?? []) e.render();
      // 開いたスライスにマスクが無ければ、塗ってある近くのスライスへ移る
      const sum = maskSliceSummary(id);
      if (sum) revealNearestPainted(id, sum);
      mine({ phase: "editing", maskId: id });
    } catch (e) {
      fail(`${t("inference.revise.err.read")} (${String(e)})`);
    }
  }, [t]);

  // 元の画像のタイルが読み込めたら、マスクを載せる
  const waiting = session?.phase === "waiting" ? session.req : null;
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      const tile = tilesRef.current.find((x) => x.seriesUid === waiting.sourceSeriesUid);
      const vp = tile ? viewportOfTile(tile.id) : null;
      if (tile && vp?.getImageIds?.().length && vp.getCurrentImageId?.()) {
        window.clearInterval(timer);
        void load(waiting, tile.id);
      } else if (Date.now() - started > OPEN_TIMEOUT_MS) {
        window.clearInterval(timer);
        setSession({ req: waiting, phase: "failed", error: t("inference.revise.err.open") });
      }
    }, 300);
    return () => window.clearInterval(timer);
  }, [waiting, load, t]);

  if (!session) return null;
  const { req, phase, maskId } = session;

  const save = async () => {
    setConfirm(null);
    if (!maskId) return;
    setSession({ ...session, phase: "saving" });
    try {
      const res = await exportMaskAsSeg(maskId);
      if (!res.ok) {
        const refusal = segExportRefusal(res);
        if (refusal) window.alert(t(...refusal));
        else emitToast(t(res.reason === "empty" ? "roiMgr.exportSegEmpty" : "roiMgr.exportSegFail"));
        return setSession({ ...session, phase: "editing" });
      }
      emitSeriesRefresh();
      emitDbChanged({ reason: "series-create", studyUids: [req.studyUid] });
      announceSegReviseSaved({ id: req.id, revisedSeriesUid: res.result.seriesInstanceUid });
      emitToast(t("inference.revise.saved"));
      setSession(null);
      void desktop()?.focusMain?.();
    } catch {
      emitToast(t("roiMgr.exportSegFail"));
      setSession({ ...session, phase: "editing" });
    }
  };

  const cancel = () => {
    setConfirm(null);
    if (maskId) removeMask(maskId);
    setSession(null);
  };

  return (
    <div style={panel} data-testid="seg-revise-panel" data-phase={phase}>
      <div style={header}>{t("inference.revise.title")}</div>
      <div>{t("inference.revise.patient", { id: req.patientId || "—" })}</div>
      <div data-testid="seg-revise-model">{t("inference.revise.model", { name: req.model.name, version: req.model.version })}</div>
      {(phase === "waiting" || phase === "loading") && <div style={muted}>{t("inference.revise.loading")}</div>}
      {phase === "failed" && (
        <div role="alert" data-testid="seg-revise-error" style={{ color: "#b3261e", background: "#fdecea", borderRadius: 5, padding: "6px 8px" }}>
          {session.error}
        </div>
      )}
      {(phase === "editing" || phase === "saving") && <div style={muted}>{t("inference.revise.help")}</div>}
      {confirm && (
        <div role="alertdialog" data-testid={`seg-revise-confirm-${confirm}`} style={{ background: "#f4f8fd", borderRadius: 6, padding: 8 }}>
          <div>{t(confirm === "save" ? "inference.revise.confirmSave" : "inference.revise.confirmCancel")}</div>
          <div style={footer}>
            <button style={btn} data-testid="seg-revise-back" onClick={() => setConfirm(null)}>{t("inference.revise.back")}</button>
            <button style={primary} data-testid="seg-revise-ok" onClick={() => (confirm === "save" ? void save() : cancel())}>
              {t(confirm === "save" ? "inference.revise.save" : "inference.revise.discard")}
            </button>
          </div>
        </div>
      )}
      {!confirm && (
        <div style={footer}>
          <button
            style={dim(btn, phase === "saving")}
            disabled={phase === "saving"}
            data-testid="seg-revise-cancel"
            onClick={() => (maskId ? setConfirm("cancel") : cancel())}
          >
            {t("inference.revise.cancel")}
          </button>
          {phase !== "failed" && (
            <button style={dim(primary, phase !== "editing")} disabled={phase !== "editing"} data-testid="seg-revise-finish" onClick={() => setConfirm("save")}>
              {t("inference.revise.finish")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
