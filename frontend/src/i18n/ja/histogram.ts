/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "histogram." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "histogram.title": "ヒストグラム",
  "histogram.noImage": "画像がありません（Z={{z}} C={{c}} T={{t}}）",
  "histogram.computing": "計算中…",
  "histogram.scope.slice": "スライス",
  "histogram.scope.stack": "スタック（全 Z）",
  "histogram.bin.width": "ビン幅",
  "histogram.bin.count": "ビン数",
  "histogram.bin.value": "値",
  "histogram.stat.count": "度数",
  "histogram.stat.min": "最小",
  "histogram.stat.max": "最大",
  "histogram.stat.mean": "平均",
  "histogram.stat.stdDev": "標準偏差",
  "histogram.stat.variance": "分散",
  "histogram.stat.mode": "最頻値",
  "histogram.stat.median": "中央値",
  "histogram.stat.skewness": "歪度",
  "histogram.stat.kurtosis": "尖度",
  "histogram.stat.entropy": "エントロピー",
  "histogram.stat.bins": "ビン",
  "histogram.stat.selected": "選択ビン",
};
export default dict;
