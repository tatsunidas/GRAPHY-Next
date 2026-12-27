/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "histogram." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "histogram.title": "Histogram",
  "histogram.noImage": "No image at Z={{z}} C={{c}} T={{t}}",
  "histogram.computing": "Computing…",
  "histogram.scope.slice": "Slice",
  "histogram.scope.stack": "Stack (all Z)",
  "histogram.bin.width": "Bin width",
  "histogram.bin.count": "Bin count",
  "histogram.bin.value": "Value",
  "histogram.stat.count": "Count",
  "histogram.stat.min": "Min",
  "histogram.stat.max": "Max",
  "histogram.stat.mean": "Mean",
  "histogram.stat.stdDev": "StdDev",
  "histogram.stat.variance": "Variance",
  "histogram.stat.mode": "Mode",
  "histogram.stat.median": "Median",
  "histogram.stat.skewness": "Skewness",
  "histogram.stat.kurtosis": "Kurtosis",
  "histogram.stat.entropy": "Entropy",
  "histogram.stat.bins": "Bins",
  "histogram.stat.selected": "Selected bin",
};
export default dict;
