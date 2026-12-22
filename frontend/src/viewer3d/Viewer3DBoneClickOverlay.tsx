/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「骨を除く」のクリックを受ける面。血管の指定は 1 回で終わり、骨の除去は Esc まで続く（Shift＋クリックは血管を守る）。
 * 拾い方は目印と同じ（患者 LPS mm）。
 */
import { useEffect, useRef } from "react";
import { useI18n } from "../i18n/i18n";
import type { VtkRenderMode, VtkVolumeView } from "../viewer/vtkVolumeView";
import type { BoneRemovalController } from "./boneRemovalController";
import { makeUnprojector } from "./measure3d";
import { pickPatientPoint, volumeTransformOf } from "./pickInView";
import { rayToPatient } from "./pointPick";
import { useBoneRemovalState, type BoneClick } from "./Viewer3DBoneRemovalPanel";

export function Viewer3DBoneClickOverlay({
  view,
  mode,
  controller,
  kind,
  onDone,
}: {
  view: VtkVolumeView;
  mode: VtkRenderMode;
  controller: BoneRemovalController;
  kind: BoneClick;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const svgRef = useRef<SVGSVGElement>(null);
  const state = useBoneRemovalState(controller)!;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  const onDown = (e: React.PointerEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (e.button !== 0 || !rect || controller.getState().progress !== null) return;
    e.preventDefault();
    const worldRay = makeUnprojector(view.getSceneParts().renderer, rect.width, rect.height)?.(e.clientX - rect.left, e.clientY - rect.top);
    const point = worldRay ? pickPatientPoint(view, worldRay, mode, [controller.getState().highlightId, controller.getState().sample?.id ?? null]) : null;
    if (!worldRay || !point || point === "rotated") {
      controller.report(point === "rotated" ? "bone.msg.rotated" : "bone.msg.miss");
      return;
    }
    const pick = { lps: point, dir: rayToPatient(worldRay, volumeTransformOf(view)).dir };
    if (kind === "lumen") {
      void controller.setLumen(pick).then((ok) => {
        if (ok) onDone();
      });
    } else if (e.shiftKey) void controller.protect(pick);
    else void controller.removeBone(pick);
  };

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 17 }}>
      <svg ref={svgRef} style={{ ...svgEl, cursor: state.progress !== null ? "wait" : "crosshair" }} onPointerDown={onDown} data-testid="viewer3d-bone-click" data-kind={kind} />
      <div style={hint} data-testid="viewer3d-bone-hint">
        {state.progress !== null
          ? t("bone.progress", { pct: Math.round(state.progress * 100) })
          : `${t(kind === "lumen" ? "bone.lumenHint" : "bone.hint")}${state.message ? ` — ${t(state.message.key, state.message.vars)}` : ""}`}
      </div>
    </div>
  );
}

const svgEl: React.CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: "none" };
const hint: React.CSSProperties = {
  position: "absolute", bottom: 10, left: "50%", transform: "translateX(-50%)", padding: "5px 10px",
  background: "rgba(20,24,28,0.88)", border: "1px solid #2c343b", borderRadius: 6, fontSize: 11, color: "#c7d0d8",
  maxWidth: "80%", textAlign: "center", pointerEvents: "none",
};
