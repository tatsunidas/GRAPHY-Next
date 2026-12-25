/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** LUT 詳細設定の画面と、ROI を読む側（2D・3D）の間の形。 */
import type { LutRoiResult, LutRoiTarget } from "./lutRoiHistogramCore";

export interface LutRoiChoice {
  id: string;
  name: string;
}

export interface LutRoiRequest {
  target: LutRoiTarget;
  scope: "slice" | "series";
  groupId: string | null;
  lo: number;
  hi: number;
  /** 全画素のヒストグラムを作ったときの単位。 */
  unit: string;
  isStale: () => boolean;
}

export interface LutRoiSource {
  targets: ReadonlyArray<LutRoiTarget>;
  /** 結果や選択肢が変わりうる出来事を聞く。 */
  subscribe(listener: () => void): () => void;
  /** 打ち切ったら null。 */
  compute(request: LutRoiRequest): Promise<LutRoiResult | null>;
  /** 表示中のスライスにあるグループ（2D）。 */
  groups?(): LutRoiChoice[];
  /** 画面の中で ROI を選ぶ欄（3D。ダイアログが右の一覧を隠すため）。 */
  rois?(): { items: LutRoiChoice[]; selectedId: string | null };
  selectRoi?(id: string | null): void;
}
