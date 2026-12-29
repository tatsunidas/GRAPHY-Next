/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * MPR の窓の AI 分割。仮のマスクと指定を 3 面に出し、［確定］で塗り ROI に保存する。確定したマスクは、
 * この窓を開いている間 3 面に出し続ける（ほかの塗り ROI は MPR には出さない）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import type { RenderingEngine } from "@cornerstonejs/core";
import type { AiSegSurface } from "../inference/AiSegPanel";
import { useI18n } from "../i18n/i18n";
import { saveMprMask, type MprSegSource } from "../viewer/aiSegMpr";
import { getAiSeg, openAiSeg, requestCloseAiSeg, subscribeAiSeg } from "../viewer/aiSegSession";
import type { MaskOverlay } from "../viewer/maskOverlay";
import { subscribeToast } from "../viewer/toast";
import { attachMprMaskOverlay, type MprLayer, type MprPane } from "../viewer/mprMaskOverlay";

/** パネルが「対象のタイル」として持つ id（MPR の窓には 1 つだけ）。 */
const TARGET = "mpr";
const DRAFT = [60, 220, 110, 115] as const;
const CONFIRMED = [60, 200, 220, 100] as const;

export function useMprAiSeg(
  engineRef: RefObject<RenderingEngine | null>,
  views: Array<{ id: string; ref: RefObject<HTMLDivElement> }>,
  volumeRendering: boolean,
) {
  const { t } = useI18n();
  const [source, setSource] = useState<MprSegSource | null>(null);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const hidden = useRef(volumeRendering);
  hidden.current = volumeRendering;
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const confirmed = useRef<MprLayer[]>([]);
  const confirmedOverlay = useRef<MaskOverlay | null>(null);
  const draftOverlay = useRef<MaskOverlay | null>(null);
  const state = useSyncExternalStore(subscribeAiSeg, getAiSeg, getAiSeg);
  // MPR の窓にはほかに知らせの出し先が無い
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => subscribeToast(setNotice), []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const panes = useCallback((): MprPane[] => viewsRef.current.flatMap(({ id, ref }) => (ref.current ? [{
    element: ref.current,
    viewport: () => (engineRef.current?.getViewport(id) as ReturnType<MprPane["viewport"]>) ?? null,
  }] : [])), [engineRef]);

  useEffect(() => {
    confirmedOverlay.current?.redraw();
    draftOverlay.current?.redraw();
  }, [volumeRendering]);
  useEffect(() => () => confirmedOverlay.current?.dispose(), []);

  const surface = useMemo<AiSegSurface>(() => ({
    doneKey: "inference.seg.done.mpr",
    attach: (grid, onState, onBoxBlocked) => {
      const o = attachMprMaskOverlay(panes(), grid, {
        layers: () => {
          const m = getAiSeg().mask;
          return m ? [{ grid, mask: m, rgba: DRAFT }] : [];
        },
        shapes: () => getAiSeg().prompts.map((p) => ({ kind: p.shape.kind, include: p.shape.include, world: p.world })),
        hidden: () => hidden.current,
      }, 5, onBoxBlocked);
      draftOverlay.current = o;
      onState("ok");
      return o;
    },
    confirm: async (grid, mask, roi) => {
      if (!sourceRef.current) return { ok: false, error: "no-viewport" };
      const saved = await saveMprMask(sourceRef.current, grid, mask, roi);
      if (saved.ok) {
        confirmed.current.push({ grid, mask: mask.slice(), rgba: CONFIRMED });
        confirmedOverlay.current ??= attachMprMaskOverlay(panes(), grid, {
          layers: () => confirmed.current,
          shapes: () => [],
          hidden: () => hidden.current,
        }, 4);
        confirmedOverlay.current.redraw();
      }
      return saved;
    },
  }), [panes]);

  const open = !!state.target;
  const toggle = () => {
    if (open) return requestCloseAiSeg();
    if (!source) return;
    void openAiSeg(
      { tileId: TARGET, studyUid: source.studyUid, seriesUid: source.seriesUid, seriesLabel: source.seriesLabel },
      (n) => t("inference.seg.defaultName", { n }),
    );
  };
  const tiles = useMemo(() => (source ? [{ id: TARGET, seriesUid: source.seriesUid }] : []), [source]);

  return { surface, tiles, open, toggle, notice, available: !!source, setSource };
}
