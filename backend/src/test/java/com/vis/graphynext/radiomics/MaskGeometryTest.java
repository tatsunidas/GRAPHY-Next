/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class MaskGeometryTest {

    private static final double[] AXIAL = {1, 0, 0, 0, 1, 0};

    private static MaskGeometry.Plane plane(double[] iop, double dx, double dy, double x, double y, double z) {
        return new MaskGeometry.Plane(iop, dx, dy, new double[] {x, y, z});
    }

    /** (cx, cy) 周りの 3×3 を 1 にした w×h のマスク。 */
    private static byte[] blob(int w, int h, int cx, int cy) {
        byte[] b = new byte[w * h];
        for (int y = cy - 1; y <= cy + 1; y++)
            for (int x = cx - 1; x <= cx + 1; x++) b[y * w + x] = 1;
        return b;
    }

    private static int[] centroid(byte[] b, int w) {
        long sx = 0, sy = 0, n = 0;
        for (int i = 0; i < b.length; i++) if (b[i] != 0) { sx += i % w; sy += i / w; n++; }
        return n == 0 ? null : new int[] {(int) (sx / n), (int) (sy / n), (int) n};
    }

    @Test
    void sameGrid_isIdentity() {
        byte[] m = blob(32, 24, 10, 8);
        var p = plane(AXIAL, 0.7, 0.7, -100, -80, 5);
        byte[] out = MaskGeometry.resample(m, 32, 24, p, p, 32, 24, (byte) 1);
        assertArrayEquals(m, out);
    }

    @Test
    void sameGrid_withFloatNoise_staysIdentity() {
        byte[] m = blob(32, 24, 10, 8);
        var t = plane(AXIAL, 0.7, 0.7, -100, -80, 5);
        var s = plane(new double[] {1, 1e-9, 0, -1e-9, 1, 0}, 0.7, 0.7, -100 + 1e-7, -80 - 1e-7, 5);
        assertArrayEquals(m, MaskGeometry.resample(m, 32, 24, s, t, 32, 24, (byte) 1));
    }

    @Test
    void maskOriginShifted_movesTheMaskByTheIppDifference() {
        // マスクの原点が対象より +3 画素分（x 方向に 2.1 mm）進んでいる → 対象の格子では x が 3 小さい所に出る。
        byte[] m = blob(32, 24, 10, 8);
        var t = plane(AXIAL, 0.7, 0.7, 0, 0, 0);
        var s = plane(AXIAL, 0.7, 0.7, 2.1, 0, 0);
        int[] c = centroid(MaskGeometry.resample(m, 32, 24, s, t, 32, 24, (byte) 1), 32);
        assertEquals(13, c[0]);
        assertEquals(8, c[1]);
        assertEquals(9, c[2]);
        // 負例: ずれを無視した（従来の）結果とは一致しない
        assertFalse(java.util.Arrays.equals(m, MaskGeometry.resample(m, 32, 24, s, t, 32, 24, (byte) 1)));
    }

    @Test
    void coarserMask_isNearestNeighbour() {
        // マスクの間隔が対象の 2 倍（1.4mm）。マスクの 1 画素が対象の 2×2 を覆う。
        byte[] m = new byte[8 * 8];
        m[3 * 8 + 3] = 1;
        var t = plane(AXIAL, 0.7, 0.7, 0, 0, 0);
        var s = plane(AXIAL, 1.4, 1.4, 0, 0, 0);
        byte[] out = MaskGeometry.resample(m, 8, 8, s, t, 16, 16, (byte) 1);
        int[] c = centroid(out, 16);
        assertEquals(4, c[2]); // 2×2（u=3 の最近傍は対象の 5.5..7.5 に当たる 6・7 のうち境界の 5 を含む場合あり）
        assertEquals(1, out[6 * 16 + 6]);
    }

    @Test
    void halfPixelShift_rounding_isFixed() {
        byte[] m = new byte[16 * 16];
        m[5 * 16 + 5] = 1;
        var t = plane(AXIAL, 1, 1, 0, 0, 0);
        // 0.4 画素のずれは同じ画素、0.6 画素のずれは 1 画素ずれる（最近傍）
        assertEquals(1, MaskGeometry.resample(m, 16, 16, plane(AXIAL, 1, 1, 0.4, 0, 0), t, 16, 16, (byte) 1)[5 * 16 + 5 - 0]);
        byte[] o = MaskGeometry.resample(m, 16, 16, plane(AXIAL, 1, 1, 0.6, 0, 0), t, 16, 16, (byte) 1);
        assertEquals(1, o[5 * 16 + 6]); // マスクの原点が +0.6 → 患者座標で 5.6 → 対象の画素 6
        assertEquals(0, o[5 * 16 + 5]);
    }

    @Test
    void outsideTheMask_isZero() {
        byte[] m = blob(8, 8, 4, 4);
        var t = plane(AXIAL, 1, 1, 0, 0, 0);
        var s = plane(AXIAL, 1, 1, 100, 0, 0); // マスクは遠く
        assertNull(centroid(MaskGeometry.resample(m, 8, 8, s, t, 8, 8, (byte) 1), 8));
    }

    @Test
    void flippedMaskAxes_followThePatientCoordinates() {
        // マスクの行方向が反転（-x）。マスクの画素 u の患者の x は ipp.x - u。
        byte[] m = new byte[8 * 8];
        m[2 * 8 + 1] = 1; // u=1, v=2 → 患者 x = 7 - 1 = 6, y = 2
        var s = plane(new double[] {-1, 0, 0, 0, 1, 0}, 1, 1, 7, 0, 0);
        var t = plane(AXIAL, 1, 1, 0, 0, 0);
        byte[] out = MaskGeometry.resample(m, 8, 8, s, t, 8, 8, (byte) 7);
        assertEquals(7, out[2 * 8 + 6]);
        assertEquals(1, centroid(out, 8)[2]);
    }

    @Test
    void rotatedMask_swapsRowAndColumn() {
        // マスクの行方向が +y、列方向が +x（転置）。マスクの (u=1, v=3) → 患者 x=3, y=1。
        byte[] m = new byte[8 * 8];
        m[3 * 8 + 1] = 1;
        var s = plane(new double[] {0, 1, 0, 1, 0, 0}, 1, 1, 0, 0, 0);
        var t = plane(AXIAL, 1, 1, 0, 0, 0);
        byte[] out = MaskGeometry.resample(m, 8, 8, s, t, 8, 8, (byte) 1);
        assertEquals(1, out[1 * 8 + 3]);
        assertEquals(1, centroid(out, 8)[2]);
    }

    @Test
    void sameGrid_detection() {
        var a = plane(AXIAL, 0.7, 0.7, 1, 2, 3);
        assertTrue(MaskGeometry.sameGrid(a, 10, 10, plane(AXIAL, 0.7, 0.7, 1, 2, 3.5), 10, 10)); // z は見ない（面内の格子）
        assertFalse(MaskGeometry.sameGrid(a, 10, 10, plane(AXIAL, 0.7, 0.7, 4, 2, 3), 10, 10));
        assertFalse(MaskGeometry.sameGrid(a, 10, 10, a, 10, 12));
    }
}
