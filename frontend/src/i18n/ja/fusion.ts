/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "fusion." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "fusion.blend.name.difference": "差分",
  "fusion.blend.name.multiply": "乗算",
  "fusion.blend": "重ね方",
  "fusion.blend.normal": "通常",
  "fusion.blend.difference": "差分（表示）",
  "fusion.blend.multiply": "乗算（表示）",
  "fusion.blend.help": "表示上の合成です（W/L・LUT を通した見た目どうしの差・積）。画素値（HU・SUV など）の引き算ではありません。",
  "fusion.blend.info": "表示上の合成です。画素値は元の背景画像のままで、値は変わりません。",
  "fusion.blend.info.detail": "W/L・LUT を通した見た目どうしの差・積を重ねて表示しています。背景・前景の画素値（HU・SUV など）は書き換わらず、状態バーの値も元のままです。不透明度は合成の効きの強さです（0% で背景のみ）。窓の下限以下の前景は透明で、乗算でも黒くならず背景のまま見えます。値どうしの演算結果を画像として残すには［画像として保存…］を使います。",
  "fusion.blend.saveImage": "画像として保存…",
  "fusion.blend.saveImage.title": "前景を背景の格子へ位置合わせ込みでリサンプルし、画素値どうしの演算結果を新規シリーズとして保存します。",
  "fusion.blend.saveImage.unavailable": "位置情報（IOP/IPP）が無いシリーズの組では、画素値の演算はできません。",
};
export default dict;
