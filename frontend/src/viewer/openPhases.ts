/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 複数のシリーズを「時相」として 3D Viewer で開くときの、起動コンテキストの組み立てと窓の起動。
 * 入口（2D のタイル・2D の左一覧・メイン画面のシリーズ一覧）が同じ部品を使う。
 * 時相の検査と並べ替えは {@link checkTemporal}・{@link orderPhases}（OpenConcatDialog の時相モード）が済ませた
 * 結果（{@link ConcatOpened}）を受ける。3D 側は `phaseParts` が 2 件以上あれば時相を出す。
 */
import { desktop } from "../desktopBridge";
import type { Series, Study } from "../api";
import { phaseLaunchContext } from "./temporalConcat";
import type { ConcatOpened } from "./virtualLayout";

export interface PhasesContext {
  study: Study;
  series: Series;
  c: number;
  t: number;
  phase: { index: number; total: number; label: string };
  phaseParts: Array<{ study: Study; series: Series; label: string }>;
  ts: number;
}

/** 時相の並び（先頭の時相から開く）。2 件未満なら null。 */
export function buildPhasesContext(opened: Pick<ConcatOpened, "parts" | "labels">, ts: number): PhasesContext | null {
  if (opened.parts.length < 2) return null;
  const ph = phaseLaunchContext(opened, 0);
  if (!ph) return null;
  return {
    study: ph.study,
    series: ph.series,
    c: 0,
    t: 0,
    phase: ph.phase,
    phaseParts: opened.parts.map((p, i) => ({ study: p.study, series: p.series, label: opened.labels[i] ?? "" })),
    ts,
  };
}

/** 3D Viewer の窓を、時相つきの起動コンテキストで開く（デスクトップは別窓、web はハッシュ）。 */
export function launchViewer3dPhases(opened: Pick<ConcatOpened, "parts" | "labels">): boolean {
  const ctx = buildPhasesContext(opened, Date.now());
  if (!ctx) return false;
  localStorage.setItem("graphy-viewer3d-ctx", JSON.stringify(ctx));
  const d = desktop();
  if (d?.openViewer) void d.openViewer("viewer3d");
  else window.open(`${window.location.pathname}#viewer3d`, "graphy-viewer3d");
  return true;
}
