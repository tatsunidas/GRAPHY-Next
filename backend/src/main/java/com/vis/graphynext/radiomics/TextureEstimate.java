/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

/**
 * テクスチャマップの実行前見積もり。
 *
 * @param windows         計算する窓の数（マスク内で stride ごとに数えた画素数。全スライス）
 * @param slices          計算に使うスライス数
 * @param sampleWindows   試し計算に使った窓の数
 * @param estimatedMs     見積もり所要時間（ms。読み込み＋スライスごとの固定分＋窓数×窓あたり）
 */
public record TextureEstimate(long windows, int slices, int sampleWindows, long estimatedMs) {

    /**
     * 見積もりの式。本番と同じ呼び出しで測った 2 枚のスライスから、1 枚の時間 = 固定分 a + 窓数 × 窓あたり b を出す。
     * <ul>
     *   <li>{@code heavyWindows}/{@code heavyMs}: 窓がいちばん多いスライス</li>
     *   <li>{@code lightWindows}/{@code lightMs}: 窓が最も少ない（0 でない）スライス。測れなければ 0（窓あたり = heavyMs/heavyWindows、固定分 0）</li>
     *   <li>{@code emptyMs}: 窓が 0 のスライス 1 枚の時間。無ければ負（空のスライスは固定分 a を使う）</li>
     * </ul>
     * b は測定の揺れで負になったら 0、a も 0 未満は 0 に丸める（時間が負になる見積もりは無い）。
     */
    static long estimateMs(double loadMs, long[] windowsPerSlice, long heavyWindows, double heavyMs,
                           long lightWindows, double lightMs, double emptyMs) {
        long total = 0;
        for (long n : windowsPerSlice) total += n;
        if (total <= 0 || heavyWindows <= 0) {
            return 0;
        }
        double b;
        double a;
        if (lightWindows > 0 && lightWindows != heavyWindows) {
            b = Math.max(0.0, (heavyMs - lightMs) / (heavyWindows - lightWindows));
            a = Math.max(0.0, heavyMs - b * heavyWindows);
        } else {
            b = heavyMs / heavyWindows;
            a = 0.0;
        }
        double sum = loadMs;
        for (long n : windowsPerSlice) {
            sum += n > 0 ? a + b * n : (emptyMs >= 0 ? emptyMs : a);
        }
        return Math.round(sum);
    }
}
