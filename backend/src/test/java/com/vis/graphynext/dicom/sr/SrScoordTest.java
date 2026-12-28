/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Shape;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 座標変換の性質を実装と同じ入力で確かめる。性質は Dafny で証明してある
 * （roadmap の verification/proofs/sr_scoord.dfy。実数での証明なので、float32 の丸めはここで見る）。
 */
class SrScoordTest {

    @Test
    void 往復で元の値に戻る() {
        for (double i : new double[] {-0.5, 0, 0.25, 1, 255.5, 511, 4095, 16383}) {
            assertEquals(i, SrScoord.toPixelIndex(SrScoord.toSr(i)), 0.0, "i=" + i);
        }
    }

    @Test
    void 整数の画素の中心はその画素の内側に入る() {
        for (int k = 0; k <= 16384; k += 7) {
            double c = SrScoord.toSr(k);
            assertTrue(k < c && c < k + 1, "k=" + k);
            assertEquals(k, (int) Math.floor(c)); // 画素 k を指す
        }
    }

    @Test
    void 画像の左上の角が境界() {
        assertEquals(0.0, SrScoord.toSr(-0.5), 0.0);
        SrScoord.validate(new Shape("POINT", List.of(-0.5, -0.5)));
        for (double v : new double[] {-0.5000001, -1, -100}) {
            final double bad = v;
            org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                    () -> SrScoord.validate(new Shape("POINT", List.of(bad, 0.0))), "v=" + v);
        }
    }

    @Test
    void 距離は変わらない() {
        double a = 12.0;
        double b = 40.75;
        assertEquals(b - a, SrScoord.toSr(b) - SrScoord.toSr(a), 0.0);
    }

    @Test
    void 多角形の閉じ方は証明した性質どおり() {
        List<Double> open = List.of(1.0, 2.0, 5.0, 2.0, 5.0, 8.0);
        float[] g = SrScoord.graphicData(new Shape("POLYGON", open));
        assertEquals(open.size() + 2, g.length); // 閉じていなければ始点を 1 点足す
        assertEquals(g[0], g[g.length - 2]);
        assertEquals(g[1], g[g.length - 1]);
        for (int k = 0; k < open.size(); k++) {
            assertEquals(open.get(k) + 0.5, g[k], 0.0); // 先頭から同じ並びで +0.5
        }

        List<Double> closed = new ArrayList<>(open);
        closed.add(1.0);
        closed.add(2.0);
        float[] g2 = SrScoord.graphicData(new Shape("POLYGON", closed));
        assertEquals(closed.size(), g2.length); // すでに閉じていれば足さない

        // 多角形でなければ点を足さない。
        float[] g3 = SrScoord.graphicData(new Shape("POLYLINE", open));
        assertEquals(open.size(), g3.length);
        assertFalse(g3[0] == g3[g3.length - 2] && g3[1] == g3[g3.length - 1]);
    }
}
