/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 塗りの ROI を AI のクライアントに指させるための符号（`m1` …）と、輪郭化の取り消しの記録。
 *
 * <p>内部の ID は外へ出さない。符号は (塗り, segment) ごとに 2D 窓の寿命の間で固定し、使い回さない
 * （一覧の後に塗りが増減しても、別の塗りを指さない）。
 */
export interface ContourUndo {
  uids: string[];
  maskId: string;
  segIndex: number;
  wasVisible: boolean;
}

export interface PaintedHandles {
  handleOf(maskId: string, segIndex: number): string;
  keepUndo(record: ContourUndo): string;
  takeUndo(token: string): ContourUndo | undefined;
  /** 点の ROI の符号（`p1` …）。 */
  pointHandleOf(uid: string): string;
  keepRestore(restore: () => void): string;
  takeRestore(token: string): (() => void) | undefined;
}

export function createPaintedHandles(): PaintedHandles {
  const handles = new Map<string, string>();
  const undos = new Map<string, ContourUndo>();
  let nextUndo = 0;
  const points = new Map<string, string>();
  const restores = new Map<string, () => void>();
  let nextRestore = 0;
  return {
    pointHandleOf(uid) {
      let h = points.get(uid);
      if (!h) {
        h = `p${points.size + 1}`;
        points.set(uid, h);
      }
      return h;
    },
    keepRestore(restore) {
      const token = `r${++nextRestore}`;
      restores.set(token, restore);
      return token;
    },
    takeRestore(token) {
      const r = restores.get(token);
      restores.delete(token);
      return r;
    },
    handleOf(maskId, segIndex) {
      const key = `${segIndex}:${maskId}`;
      let h = handles.get(key);
      if (!h) {
        h = `m${handles.size + 1}`;
        handles.set(key, h);
      }
      return h;
    },
    keepUndo(record) {
      const token = `u${++nextUndo}`;
      undos.set(token, record);
      return token;
    },
    takeUndo(token) {
      const r = undos.get(token);
      undos.delete(token);
      return r;
    },
  };
}
