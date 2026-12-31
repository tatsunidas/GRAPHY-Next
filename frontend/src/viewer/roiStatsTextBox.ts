/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Cornerstone の計測 ROI に GRAPHY の統計を表示させるための繋ぎ（`fw/roi-stats-design.md` §5.3）。
 *
 * <p>各ツールは描画のたびに `this.configuration.getTextLines(data, targetId)` を呼ぶ。
 * ここをまとめて差し替えることで、**10 種のツール全部が同じ統計・同じ整形**で表示される。
 * ツールごとの `defaultGetTextLines` に任せると、矩形だけ詳しく・ポリゴンは面積だけ・
 * ポリゴンラインは何も出ない、という現状に戻る。
 *
 * <p>⚠ **設定はツール登録時にしか渡せない**（`roiContourTools.ts` に既述:
 * Cornerstone は 2 度目の `addTool` を警告して無視する）。`Viewer2D.wireTools()` の
 * `tg.addTool(name, measureToolConfig(name))` が唯一の適用点。
 */
import { proposerName, reviewOf } from "./roiProposal";
import { eventTarget } from "@cornerstonejs/core";
import { annotation as csAnnotation, ArrowAnnotateTool, Enums as csToolsEnums, LabelTool } from "@cornerstonejs/tools";
import { tOutsideReact } from "../i18n/i18n";
import { contourToolConfig, renderAnnotations } from "./roiContourTools";
import { getRoiMaskMeta, subscribeRoiMaskChanged } from "./roiMaskStore";
import { isStatsOff } from "./roiRead";
import { getRoiStatsDisplay, nameToShow, subscribeRoiStatsDisplay } from "./roiStatsDisplay";
import { getRoiStatsByData, getRoiUidByData, scheduleRoiStatsSweep } from "./roiStatsStore";
import { pickSampleKind, type RoiStatsResult } from "./roiStats";
import { roiStatsTextLines } from "./roiStatsText";

/** 文字を持つ注釈ツール（Label・ArrowAnnotate）。統計の表示設定とは無関係に文字を出す。 */
const TEXT_TOOL_NAMES: string[] = [LabelTool.toolName, ArrowAnnotateTool.toolName];

/**
 * ROI 脇に出す行。**描画ループから毎フレーム呼ばれる**ので、ここでは計算しない。
 *
 * <p>キャッシュを外したときは掃除を予約して空を返す（次のフレームで出る）。掃除は結果が
 * 出せなかった場合も `warnings` 付きで必ず書き込むので、「毎フレーム外して毎フレーム予約する」
 * ループにはならない。
 */
export function graphyGetTextLines(data: unknown): string[] {
  const display = getRoiStatsDisplay();
  // `corner`（右下一覧）では ROI 脇に出さない。`off` も同じ。
  if (display.placement !== "beside") return [];
  const stats = getRoiStatsByData(data);
  if (!stats) {
    scheduleRoiStatsSweep();
    return [];
  }
  if (!canPlaceTextBox(data, stats)) return [];
  const lines = roiStatsTextLines(stats, display.detail, tOutsideReact, nameFor(data, display));
  const uid = getRoiUidByData(data);
  const custom = uid ? getRoiMaskMeta(uid)?.custom : undefined;
  return reviewOf(custom) === "proposed" ? [tOutsideReact("roiMgr.proposal.tag", { name: proposerName(custom) ?? "" }), ...lines] : lines;
}

/**
 * ROI 脇に足す名前。出すのは `nameOnly` か「ROI 名を表示」が ON のときだけ。
 * `getTextLines` に UID は渡らない（§4.6）ので、統計ストアの data → UID の対応で引く。
 */
function nameFor(data: unknown, display: { placement: "off" | "beside" | "corner"; detail: "compact" | "full" | "nameOnly"; showName: boolean }): string | undefined {
  const uid = getRoiUidByData(data);
  return uid ? nameToShow(display, getRoiMaskMeta(uid)?.label) : undefined;
}

/**
 * **いまの `data` に textBox を置けるか。** 純関数。
 *
 * <p>🚨 上流の `_renderStats` は「`getTextLines` が空でない」ときだけ textBox の位置計算へ進み、
 * そこで `data.contour.polyline` の**先頭 2 点**を使う（`getTextBoxCoordsCanvas`）。
 * 輪郭を描いている最中は polyline が**空や 1 点になる瞬間**があり、そこへ行を返すと
 * `Cannot read properties of undefined (reading '1')` で落ちる（実機で踏んだ・2026-08-27）。
 *
 * <p>上流の既定実装は「統計がまだ無いので空を返す」ことで**偶然**これを避けていた。
 * こちらは**キャッシュから返す**（`data` の中身は描画のたびに変わるのにキャッシュは残る）ので、
 * **描画時点の頂点数を必ず見る**必要がある。
 *
 * <p>プローブ（1 点）は別経路（`drawTextBox` をハンドル位置に描く）なので 1 点で足りる。
 */
export function canPlaceTextBox(data: unknown, stats: RoiStatsResult): boolean {
  const d = data as
    | { contour?: { polyline?: unknown[] }; handles?: { points?: unknown[] } }
    | null
    | undefined;
  const n = d?.contour?.polyline?.length ?? d?.handles?.points?.length ?? 0;
  return stats.geometry.kind === "point" ? n >= 1 : n >= 2;
}

/**
 * この統計エンジンが値を出せるツールか。純関数。
 *
 * <p>🔴 **出せないツールの `getTextLines` は差し替えない。** Angle や Bidirectional は
 * 統計エンジンの対象外（折れ線・交差する 2 線分に画素統計の意味が無い）なので、
 * 差し替えると**角度や L/W のラベルごと消える**——改善のつもりで既存の計測を壊す。
 * 表示の ON/OFF は `textBoxVisibility` 側で効くので、そちらは全ツール共通に掛かる。
 */
export function isMeasurableTool(toolName: string): boolean {
  return pickSampleKind(toolName, undefined) !== "none";
}

/**
 * ツールを ToolGroup へ登録するときの設定。**輪郭系の既存設定に統計表示を足したもの。**
 * 純関数（`getTextLines` は同一の関数参照を返す）。
 */
export function measureToolConfig(toolName: string): Record<string, unknown> {
  const base = contourToolConfig(toolName);
  return isMeasurableTool(toolName) ? { ...base, getTextLines: graphyGetTextLines } : base;
}

/**
 * 「どの ROI に統計を出すか」を注釈スタイルへ反映する。
 *
 * <p>`getTextLines` には annotationUID が渡ってこない（§4.6）ので、**どの ROI に出すかは
 * `textBoxVisibility` で決める**。Cornerstone の各ツールは `_renderStats` の冒頭で
 * `options.visibility` を見るため、これを落とせば textBox ごと消える。
 *
 * <p>既定スタイル（全体）と注釈ごとのスタイルの両方を張る。既定だけだと、選択中のみ表示の
 * 切り替えが効かない。注釈ごとだけだと、これから描く ROI が一瞬だけ表示されてしまう。
 */
export function applyTextBoxVisibility(): void {
  const { placement, selectedOnly } = getRoiStatsDisplay();
  const on = placement === "beside";
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cfg = csAnnotation.config.style as any;
    // 上流は既定の `global` だけを読む（最上位へ書いても効かない）。
    const cur = cfg.getDefaultToolStyles?.() ?? {};
    // 文字注釈（矢印付きは文字を textBoxVisibility で出す）は、統計の表示設定に関係なく常に出す。
    // ツール名の既定は global より優先される。
    const textTools = Object.fromEntries(TEXT_TOOL_NAMES.map((n) => [n, { ...(cur[n] ?? {}), textBoxVisibility: true }]));
    cfg.setDefaultToolStyles?.({ ...cur, ...textTools, global: { ...(cur.global ?? {}), textBoxVisibility: on } });
  } catch {
    /* 既定のまま */
  }

  let selected = new Set<string>();
  if (on && selectedOnly) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      selected = new Set((csAnnotation.selection as any).getAnnotationsSelected?.() ?? []);
    } catch {
      /* 選択が取れないなら「消さない」側へ倒す（黙って消えるより良い） */
      selectedOnlyFallback(on);
      return;
    }
  }
  for (const uid of allAnnotationUids()) {
    const visible = on && !statsOff(uid) && (!selectedOnly || selected.has(uid));
    setTextBoxVisible(uid, visible);
  }
}

function selectedOnlyFallback(on: boolean): void {
  for (const uid of allAnnotationUids()) setTextBoxVisible(uid, on && !statsOff(uid));
}

/** プラグインが `createRoi({ showStats: false })` で付けた印がある ROI か（文字は常に出さない）。 */
function statsOff(uid: string): boolean {
  return isStatsOff(getRoiMaskMeta(uid)?.custom);
}

function setTextBoxVisible(uid: string, visible: boolean): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tool = (csAnnotation.state as any).getAnnotation?.(uid)?.metadata?.toolName as string | undefined;
    if (tool && TEXT_TOOL_NAMES.includes(tool)) visible = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const style = csAnnotation.config.style as any;
    // setAnnotationStyles は置き換えなので、色・線幅を引き継ぐ。
    style.setAnnotationStyles(uid, { ...style.getAnnotationToolStyles?.(uid), textBoxVisibility: visible });
  } catch {
    /* 消えた ROI は無視 */
  }
}

function allAnnotationUids(): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const all = (csAnnotation.state as any).getAllAnnotations?.() ?? [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (all as any[]).map((a) => a?.annotationUID).filter((v): v is string => !!v);
  } catch {
    return [];
  }
}

/** いま名前を枠に出すモードか（名前の変更で再描画が要るか）。 */
function namesShown(): boolean {
  const d = getRoiStatsDisplay();
  return d.detail === "nameOnly" || d.showName;
}

let watching = false;

/**
 * 表示モード・選択・ROI 追加に追従して {@link applyTextBoxVisibility} を掛け直す。
 * アプリ（2D Viewer 画面）から 1 度だけ呼ぶ。
 */
export function installRoiStatsDisplayWatcher(): () => void {
  if (watching) return () => undefined;
  watching = true;
  const apply = () => {
    applyTextBoxVisibility();
    renderAnnotations();
  };
  const offDisplay = subscribeRoiStatsDisplay(apply);
  // ANNOTATION_ADDED は注釈の追加の最中に飛び、ROI の出自の印（custom）はその直後に入る（復元・createRoi）。
  // 追加の時点では印が読めないので、印が入ったときに、その ROI だけ消し直す。
  const offMeta = subscribeRoiMaskChanged((uid) => {
    if (statsOff(uid)) setTextBoxVisible(uid, false);
    else if (!namesShown()) return;
    // 名前を出しているときは、名前の変更を枠へ即時に反映する。
    renderAnnotations();
  });
  const E = csToolsEnums.Events;
  eventTarget.addEventListener(E.ANNOTATION_SELECTION_CHANGE, apply);
  eventTarget.addEventListener(E.ANNOTATION_ADDED, apply);
  apply();
  return () => {
    offDisplay();
    offMeta();
    eventTarget.removeEventListener(E.ANNOTATION_SELECTION_CHANGE, apply);
    eventTarget.removeEventListener(E.ANNOTATION_ADDED, apply);
    watching = false;
  };
}
