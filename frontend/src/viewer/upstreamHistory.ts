/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Cornerstone が内部の履歴（`DefaultHistoryMemo`）へ積む「形の ROI の作成・変更」と「ブラシ・はさみの塗り」を、
 * 本体の編集履歴（{@link ./editHistory}）にも載せる。拡大・移動の記録（operationType が無い）は載せない。
 */
import { pushEdit } from "./editHistory";

interface Memo {
  operationType?: string;
  id?: string;
  segmentationId?: string;
  restoreMemo: (isUndo?: boolean) => void;
}
export interface MemoStore {
  push: (item: unknown) => unknown;
}

const hooked = new WeakSet<MemoStore>();

export interface SideEffect {
  undo: () => void;
  redo: () => void;
}

export function installUpstreamHistory(store: MemoStore, sideEffects: () => SideEffect | null = () => null): void {
  if (hooked.has(store)) return;
  hooked.add(store);
  const original = store.push.bind(store);
  store.push = (item: unknown) => {
    const memo = original(item) as Memo | undefined;
    const source = item as Memo | undefined;
    const side = source?.operationType === "labelmap" ? sideEffects() : null;
    if (memo?.operationType === "annotation" || memo?.operationType === "labelmap") {
      pushEdit({
        kind: memo.operationType === "annotation" ? "shape" : "paint",
        targetId: (memo.operationType === "annotation" ? memo.id : memo.segmentationId) ?? "",
        undo: () => {
          memo.restoreMemo(true);
          side?.undo();
        },
        redo: () => {
          memo.restoreMemo(false);
          side?.redo();
        },
      });
    } else if (side) {
      // 塗り先は変わらず、ほかの塗りだけが変わった操作（消しゴム「すべて」など）。
      pushEdit({ kind: "paint", targetId: source?.segmentationId ?? "", undo: side.undo, redo: side.redo });
    }
    return memo;
  };
}
