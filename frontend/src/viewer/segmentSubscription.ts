/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** マスク（labelmap のセグメント）の変更を 1 本の通知にまとめる。ブラシは 1 回の操作で何度もイベントを出す。 */

export const SEGMENT_NOTIFY_MS = 100;

export function subscribeSegmentChanges(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  eventNames: ReadonlyArray<string | undefined>,
  subscribeMeta: (listener: () => void) => () => void,
  listener: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      try {
        listener();
      } catch {
        /* プラグインの例外で本体を巻き込まない */
      }
    }, SEGMENT_NOTIFY_MS);
  };
  const names = eventNames.filter((n): n is string => !!n);
  for (const n of names) target.addEventListener(n, fire);
  const offMeta = subscribeMeta(fire);
  return () => {
    for (const n of names) target.removeEventListener(n, fire);
    offMeta();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}
