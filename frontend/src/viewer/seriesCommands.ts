/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * シリーズ（SeriesViewer）レベルのコマンドレジストリ（グローバル）。
 *
 * <p>`viewerCommands`（Viewer2D=描画面の Fit/回転/LUT…）とは別レイヤ。ZCT インデックスの
 * 並べ替えなど「シリーズ管理コントローラ」に属する操作を、画面メニュー/ツールバーから対象
 * タイル群（選択 or 全）へ送出するための薄い仲介。キーは tileId（= Viewer2D の commandKey）。
 */
import { type SortMode } from "./seriesSort";
import type { SlabProjection } from "./slabPresets";
import type { ReformatBlockReason, ReformatOrientation } from "./reformat";
import type { KeyImageRef } from "./keyImageStore";
import type { NavigatorReason } from "./navigatorMatrix";
import type { MovieSource } from "./movieExport";

/** 断面の向きの現在の状態（読み取り）。`orientation` は**実際に表示している**向き。 */
export interface OrientationState {
  /** 表示している向き（構築中は原画像のまま）。 */
  orientation: ReformatOrientation;
  /** 断面の構築中か。 */
  loading: boolean;
  /** 向きの切替が使えるか。使えないときの理由。 */
  available: boolean;
  reason?: ReformatBlockReason;
  /** 表示中の向きの枚数（原画像のときは原画像の枚数）。 */
  sliceCount: number;
  /** 方位ラベルの表記（人／四足）。文字の表記だけで、画素・幾何は変わらない。 */
  labelScheme?: "biped" | "quadruped";
}

export interface SeriesCommands {
  /** Z 並べ替えを適用（動画/IPP 不在などは実装側でブロック＋トースト）。 */
  setSortMode(mode: SortMode): void;
  /**
   * 表示位置（Z / C / T）を移動する。範囲外は端に丸める。
   *
   * <p>プラグイン host API の「表示の遷移」に使う（結果の行から該当スライスへ飛ぶ等）。
   * **読み出し（getPixelData）とは別**にしてある: 読むたびに画面が動くのは事故のもと。
   */
  goTo(dims: { z?: number; c?: number; t?: number }): void;
  /**
   * Slab 投影（ThickSlab の MIP/MinIP/AvgIP）を切替える。null で OFF（Original）。
   * 投影方式の既定厚（slabPresets.defaultSlabThickness）で ON にする。
   */
  setSlab(projection: SlabProjection | null): void;
  /**
   * 断面の向き（原画像・軸位・冠状・矢状）を切り替える。使えない形式・排他のときは何もせず理由を toast で出す。
   * `interactive=false`（AI クライアント経由）は、メモリの予算を超えるボリュームを**確認なしで拒否**する。
   */
  setOrientation(orientation: ReformatOrientation, opts?: { interactive?: boolean }): void;
  /** 断面の向きの状態を読む（表示は変えない）。 */
  getOrientationState(): OrientationState;
  /**
   * キー画像の登録に使う「いま表示中の画像」の参照。動画・断面再構成・ThickSlab 中など、
   * 1 枚の実画像に決まらないときは null（登録しない）。表示は変えない。
   */
  currentKeyRef(): KeyImageRef | null;
  /**
   * 表示中のシリーズの次（1）・前（-1）のキー画像へスライスを移す。他のシリーズのキー画像へは移らない
   * （他シリーズへ進むかは呼び出し側が結果を見て決める）。通知も出さない。
   * `moved`＝動いた／`end`＝このシリーズには次（前）が無いが、シリーズ内にキー画像はある／
   * `none`＝このシリーズにキー画像が無い／`unavailable`＝動画・断面再構成・ThickSlab 中で使えない。
   */
  goToKeyImage(dir: 1 | -1): "moved" | "end" | "none" | "unavailable";
  /**
   * 4D ナビゲータ（時相 × スライスの行列）を開閉する。`c` は開くときに見るチャンネル（省略は今のまま）。
   * 使えない（時相が 1 つ・動画）ときは理由を返し、何も変えない。
   */
  setNavigator(open: boolean, c?: number): "ok" | NavigatorReason;
  /** 4D ナビゲータの状態を読む（表示は変えない）。`missing` は固定した C での欠けた (t, z)。 */
  getNavigator(): NavigatorState;
  /** 動画の書き出しに使う、いまの並び（表示は変えない）。 */
  getMovieSource(): MovieSource;
}

export interface NavigatorState {
  available: boolean;
  reason?: NavigatorReason;
  open: boolean;
  nT: number;
  nZ: number;
  nC: number;
  c: number;
  missing: Array<{ t: number; z: number }>;
  /** 時間連結のシリーズ名など。患者情報になりうるので、MCP へは許可があるときだけ渡す。 */
  labels?: string[];
}

const registry = new Map<string, SeriesCommands>();

/** tileId をキーにコマンドを登録。返り値で解除。 */
export function registerSeriesCommands(key: string, cmds: SeriesCommands): () => void {
  registry.set(key, cmds);
  return () => {
    if (registry.get(key) === cmds) registry.delete(key);
  };
}

/** 登録済みのコマンドを 1 つ取り出す（読み取り用）。無ければ null。 */
export function getSeriesCommands(key: string): SeriesCommands | null {
  return registry.get(key) ?? null;
}

/** 対象 tileId 群へ同一コマンドを送出する（未登録キーは無視）。 */
export function runSeriesCommand(keys: string[], fn: (c: SeriesCommands) => void): void {
  for (const k of keys) {
    const c = registry.get(k);
    if (!c) continue;
    try {
      fn(c);
    } catch {
      /* ビューポート破棄途中などは無視 */
    }
  }
}
