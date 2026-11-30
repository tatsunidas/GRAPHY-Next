/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useEffect, useRef } from "react";

/**
 * 重ねて出す窓が Esc を受け取る。アプリ全体の「Esc で窓を閉じる」（下の窓ごと閉じる）には渡さない。
 * capture の段階で受けて止めるので、親の窓が閉じて実行中の表示が失われることが無い。
 *
 * @param onEscape この窓がすること。実行中で閉じてはいけないときは何もしない関数を渡す
 */
export function useModalEscape(onEscape: () => void): void {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      handler.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
