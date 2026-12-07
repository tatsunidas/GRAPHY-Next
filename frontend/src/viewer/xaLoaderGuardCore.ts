/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * `&frame=N` の imageId（多フレーム XA・Enhanced）を、dataSet がキャッシュ済みになってから読ませる入口。
 *
 * <p>🚨 dicom-image-loader の wadouri は、dataSet が**未キャッシュ**のときだけ 1 始まりの `frame` を 0 始まりの添字に渡す
 * （キャッシュ済みなら `frame-1` で正しい）。そのため**未キャッシュで最初に読んだ 1 フレーム**だけ、1 つ後ろのフレームの画素が
 * 画像キャッシュに載り続ける（表示も ROI の信号もずれる）。実データ並みの大きさ（20MB）では dataSet の取得が遅く、先頭フレームを読む呼び出しが
 * 先に走って必ず当たる（`automator/src/spike/frameIndexProbe.ts`）。実測した最初の呼び出し元は `SeriesViewer` の
 * 方位表記用の先頭画像の読み込み（プリウォーム前）だった。
 *
 * <p>呼び出し元ごとに待たせると見落としが再発するので、ローダーの入口で塞ぐ。`&frame=` を持たない imageId（CT/MR・単フレーム）には触れない。
 * dataSet の取得に失敗したら、従来どおり元のローダーへ委譲する（何も映らなくしない）。
 */
export interface LoadObject {
  promise: Promise<unknown>;
  cancelFn?: () => void;
}
export type WadouriLoader = (imageId: string, options?: unknown) => LoadObject;

/** 純ロジック（テスト用に依存を引数にしてある）。 */
export function guardWadouriLoader(
  orig: WadouriLoader,
  isReady: (imageId: string) => boolean,
  prewarm: (imageId: string) => Promise<void>,
): WadouriLoader {
  return (imageId, options) => {
    if (!imageId.includes("frame=") || isReady(imageId)) return orig(imageId, options);
    let inner: LoadObject | null = null;
    const promise = prewarm(imageId)
      .catch(() => undefined)
      .then(() => {
        inner = orig(imageId, options);
        return inner.promise;
      });
    return {
      promise,
      cancelFn: () => inner?.cancelFn?.(),
    };
  };
}

