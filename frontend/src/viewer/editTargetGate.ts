/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */

/**
 * 塗り系ツール（ブラシ・消しゴム・Wand・Level Sets・Scissors）を、このタイルで使ってよいか。
 *
 * ROI マネージャの○（編集対象）は全体で 1 つだが、ブラシが塗るのは**タイルごとの**アクティブなマスク。
 * ○が別のタイルにあるのに塗れてしまうのを防ぐため、○を載せているタイルでだけ許す。
 *
 * @param targetViewportIds ○のマスクを載せているタイルの一覧。○が無い・消えている場合は null。
 * 　○がどのタイルにも載っていない（空）ときも許す（塗り先は従来どおりツール選択時に用意される）。
 */
export function isEditAllowedOnViewport(targetViewportIds: readonly string[] | null, viewportId: string): boolean {
  if (!targetViewportIds || targetViewportIds.length === 0) return true;
  return targetViewportIds.includes(viewportId);
}

/** 塗り系ツールで左ボタンを押したときの扱い。 */
export type PaintStart =
  /** 塗り先を用意（無ければ作る）してから、そのまま描かせる。 */
  | "paint"
  /** 消す操作。塗り先が無ければ何もしない。 */
  | "erase"
  /** ツール自身がクリックの処理で塗り先を用意する（Wand・Level Sets）。 */
  | "self";

export function paintStartOf(kind: "brush" | "eraser" | "wand" | "levelset" | "scissors", scissorsOp: "fill" | "erase"): PaintStart {
  if (kind === "wand" || kind === "levelset") return "self";
  if (kind === "eraser" || (kind === "scissors" && scissorsOp === "erase")) return "erase";
  return "paint";
}
