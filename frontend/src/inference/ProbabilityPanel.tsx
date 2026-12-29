/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 「確率のしきい値」の右パネル。結果のシリーズを表示しているタイルに、しきい値以上の所（または確率の色）を重ね、
 * ［マスクにする］で塗りの ROI を足す。
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useI18n } from "../i18n/i18n";
import { describeInferenceError } from "../plugins/pluginInferenceApi";
import { voxelVolumeMm3 } from "../viewer/aiSegGeometry";
import { createAiMaskRoi } from "../viewer/aiMaskRoi";
import { attachMaskOverlay, viewportOfTile, type MaskOverlay, type OverlayState } from "../viewer/maskOverlay";
import { emitToast } from "../viewer/toast";
import { btn, chip, chipOn, chips, dim, footer, header, maskSliceRgba, muted, panel, primary } from "./AiSegPanel";
import {
  closeProbability, countAtLeast, getProbability, heatSliceRgba, setProbability, subscribeProbability, thresholdMask,
} from "./probabilityStore";

const FILL_RGBA = [255, 140, 0, 120];

export function ProbabilityPanel({ tiles }: { tiles: Array<{ id: string; seriesUid: string }> }): ReactNode {
  const p = useSyncExternalStore(subscribeProbability, getProbability, getProbability);
  const { t } = useI18n();
  const overlay = useRef<MaskOverlay | null>(null);
  const [view, setView] = useState<OverlayState>("ok");
  const [making, setMaking] = useState(false);
  const tileId = p ? tiles.find((x) => x.seriesUid === p.seriesUid)?.id : undefined;

  useEffect(() => () => closeProbability(), []);
  useEffect(() => {
    if (!p || !tileId) return;
    const [cols, rows] = p.grid.dims;
    // 色の元は描くたびに読む（しきい値を動かしても層を作り直さない）
    const o = attachMaskOverlay(
      tileId,
      p.grid,
      {
        slice: (k) => {
          const now = getProbability();
          if (!now) return null;
          if (now.mode === "heat") return heatSliceRgba(now.data, k, cols, rows);
          const slice = thresholdMask(now.data.subarray(k * cols * rows, (k + 1) * cols * rows), now.threshold);
          return maskSliceRgba(slice, 0, cols, rows, FILL_RGBA);
        },
        shapes: () => [],
      },
      setView,
    );
    overlay.current = o;
    return () => {
      o.dispose();
      overlay.current = null;
      setView("ok");
    };
  }, [p?.id, tileId]);
  useEffect(() => overlay.current?.redraw(), [p?.threshold, p?.mode]);

  if (!p) return null;

  const name = p.name?.trim() || t("inference.prob.defaultName");
  const value = p.threshold.toFixed(2);
  const count = countAtLeast(p.data, p.threshold);
  const ml = (count * voxelVolumeMm3(p.grid)) / 1000;

  const make = async () => {
    const vp = tileId ? viewportOfTile(tileId) : null;
    if (!vp) return emitToast(describeInferenceError("no-viewport"));
    if (view !== "ok") return emitToast(describeInferenceError("grid-mismatch-view"));
    const label = `${name} ≥ ${value}`;
    setMaking(true);
    try {
      const made = await createAiMaskRoi(vp.id, p.grid, thresholdMask(p.data, p.threshold), {
        label,
        note: t("inference.prob.note", { model: p.model, version: p.version, value }),
        origin: { type: "SEMIAUTOMATIC", name: p.model, version: p.version, environment: `probability threshold >= ${value}` },
      });
      emitToast(made.ok ? t("inference.seg.done", { name: label }) : describeInferenceError(made.error));
    } finally {
      setMaking(false);
    }
  };

  return (
    <div style={panel} data-testid="ai-prob-panel">
      <div style={header}>{t("inference.prob.title")}</div>
      <div>{t("inference.prob.result")}: <span data-testid="ai-prob-name">{name}</span></div>
      <div>{t("inference.prob.model")}: <span data-testid="ai-prob-model">{`${p.model} ${p.version}`}</span></div>
      {!tileId && <div style={{ color: "#7a4d00" }} data-testid="ai-prob-no-tile">{t("inference.prob.noTile")}</div>}
      {view === "grid-mismatch" && <div style={{ color: "#b3261e" }}>{describeInferenceError("grid-mismatch-view")}</div>}
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ color: "#5a6672" }}>{t("inference.prob.threshold")}</span>
        <input
          type="range" min={0} max={1} step={0.01} value={p.threshold} style={{ flex: 1, minWidth: 0 }}
          onChange={(e) => setProbability({ threshold: Number(e.target.value) })} data-testid="ai-prob-slider"
        />
        <input
          type="number" min={0} max={1} step={0.01} value={p.threshold} style={{ width: 62 }}
          onChange={(e) => e.target.value !== "" && setProbability({ threshold: Number(e.target.value) })} data-testid="ai-prob-value"
        />
      </div>
      <div style={muted}>
        {p.initial === undefined ? t("inference.prob.help.default") : t("inference.prob.help.plugin", { value: p.initial.toFixed(2) })}
      </div>
      <div>
        {t("inference.prob.volume")}: <span data-testid="ai-prob-volume" data-voxels={count}>{t("inference.prob.volume.value", { ml: ml.toFixed(1) })}</span>
      </div>
      <div style={chips}>
        {(["fill", "heat"] as const).map((mode) => (
          <button key={mode} style={p.mode === mode ? chipOn : chip} aria-pressed={p.mode === mode} onClick={() => setProbability({ mode })} data-testid={`ai-prob-mode-${mode}`}>
            {t(`inference.prob.mode.${mode}`)}
          </button>
        ))}
      </div>
      <div style={footer}>
        <button style={btn} onClick={closeProbability} data-testid="ai-prob-close">{t("inference.prob.close")}</button>
        <button style={dim(primary, !tileId || !count || making)} disabled={!tileId || !count || making} onClick={() => void make()} data-testid="ai-prob-make">
          {t("inference.prob.make")}
        </button>
      </div>
      <div style={muted}>{t("inference.prob.footnote", { name, value })}</div>
    </div>
  );
}
