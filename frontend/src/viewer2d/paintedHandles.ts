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
}

export function createPaintedHandles(): PaintedHandles {
  const handles = new Map<string, string>();
  const undos = new Map<string, ContourUndo>();
  let nextUndo = 0;
  return {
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
