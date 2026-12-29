/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

/**
 * 送った画像の格子（患者座標 LPS・mm）。{@code dims} は [列, 行, スライス]、値の並びは z が最も遅い。
 * フロントの保存の口（{@code PluginExportGrid}）と同じ形。
 */
public record InferenceGrid(int[] dims, double[] spacing, double[] ipp, double[] iop, double[] sliceStep) {

    int voxels() {
        return Math.multiplyExact(Math.multiplyExact(dims[0], dims[1]), dims[2]);
    }

    /** 患者座標の点 → 連続の添字 [i(列), j(行), k(スライス)]（整数が画素の中心）。画像の外は断る。 */
    double[] continuousIndexOf(double[] lps) {
        if (lps == null || lps.length != 3) {
            throw new InferenceException("bad-request", "point");
        }
        double[] v = {lps[0] - ipp[0], lps[1] - ipp[1], lps[2] - ipp[2]};
        double i = (v[0] * iop[0] + v[1] * iop[1] + v[2] * iop[2]) / spacing[0];
        double j = (v[0] * iop[3] + v[1] * iop[4] + v[2] * iop[5]) / spacing[1];
        double k = (v[0] * sliceStep[0] + v[1] * sliceStep[1] + v[2] * sliceStep[2])
                / (sliceStep[0] * sliceStep[0] + sliceStep[1] * sliceStep[1] + sliceStep[2] * sliceStep[2]);
        double[] ijk = {i, j, k};
        for (int a = 0; a < 3; a++) {
            // NaN もここで外れる
            if (!(ijk[a] >= -0.5 && ijk[a] <= dims[a] - 0.5)) {
                throw new InferenceException("point-outside");
            }
        }
        return ijk;
    }

    /** 患者座標の点 → いちばん近い画素の添字 [i, j, k]。画像の外は断る。 */
    int[] indexOf(double[] lps) {
        double[] c = continuousIndexOf(lps);
        int[] out = new int[3];
        for (int a = 0; a < 3; a++) {
            out[a] = Math.min(dims[a] - 1, Math.max(0, (int) Math.round(c[a])));
        }
        return out;
    }
}
