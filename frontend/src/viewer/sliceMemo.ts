/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * スライスごとの集計の控え。**内容が前回と同じスライスは、集計し直さない。**
 * 変わったかは画素の内容を比べて決める（書き込みの通知が番号を正しく伝えるとは限らないため）。
 */
type Pixels = ArrayLike<number> & { slice(): ArrayLike<number> };

export class SliceMemo<T> {
  private readonly entries = new WeakMap<object, { copy: ArrayLike<number>; results: Map<string, T> }>();

  /** `owner`（ラベル画像）の現在の画素 `data` に対する結果。`key` は集計の条件（番号など）。 */
  get(owner: object, data: Pixels, key: string, compute: () => T): T {
    let e = this.entries.get(owner);
    if (!e || !samePixels(e.copy, data)) {
      e = { copy: data.slice(), results: new Map() };
      this.entries.set(owner, e);
    }
    let r = e.results.get(key);
    if (r === undefined) e.results.set(key, (r = compute()));
    return r;
  }
}

function samePixels(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
