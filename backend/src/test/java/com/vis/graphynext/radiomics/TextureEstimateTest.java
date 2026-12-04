/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import ij.ImagePlus;
import ij.ImageStack;
import ij.measure.Calibration;
import ij.process.ByteProcessor;
import ij.process.FloatProcessor;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/** 実行前の見積もり: 式・窓数・空マスク・ロック中。 */
class TextureEstimateTest {

    private static final int W = 40, H = 40, D = 5;

    @Test
    void formulaTwoPointFit() {
        // heavy 1000 窓 120 ms、light 200 窓 40 ms → b=0.1 ms、a=20 ms。スライス [1000, 200, 0]、空は 5 ms と測った。
        // load 100 + (20+100) + (20+20) + 5 = 265
        assertEquals(265, TextureEstimate.estimateMs(100, new long[] {1000, 200, 0}, 1000, 120, 200, 40, 5));
    }

    @Test
    void formulaOnePointAndNoEmptyMeasurement() {
        // light が無い: b = 120/1000、a = 0。空のスライスは測っていないので a(=0) を使う。100 + 0.12*1000 = 220
        assertEquals(220, TextureEstimate.estimateMs(100, new long[] {1000, 0}, 1000, 120, 0, 0, -1));
    }

    @Test
    void formulaNeverNegativeAndZeroWindowsIsZero() {
        // light の方が遅い（揺れ）: b は 0 に丸め、a = heavyMs。load 0 + 50 + 50 = 100
        assertEquals(100, TextureEstimate.estimateMs(0, new long[] {1000, 200}, 1000, 50, 200, 80, -1));
        assertEquals(0, TextureEstimate.estimateMs(100, new long[] {0, 0}, 0, 0, 0, 0, -1));
    }

    private static ImagePlus img() {
        ImageStack st = new ImageStack(W, H);
        long s = 7;
        for (int z = 0; z < D; z++) {
            FloatProcessor ip = new FloatProcessor(W, H);
            for (int i = 0; i < W * H; i++) {
                s = s * 6364136223846793005L + 1442695040888963407L;
                ip.setf(i % W, i / W, (int) Math.floorMod(s >> 33, 12) * 100f);
            }
            st.addSlice(ip);
        }
        ImagePlus imp = new ImagePlus("p", st);
        Calibration c = imp.getCalibration();
        c.pixelWidth = 1d; c.pixelHeight = 1d; c.pixelDepth = 1d;
        return imp;
    }

    private static ImagePlus mask(int x0, int x1, boolean any) {
        ImageStack st = new ImageStack(W, H);
        for (int z = 0; z < D; z++) {
            ByteProcessor ip = new ByteProcessor(W, H);
            if (any) for (int y = 10; y < 30; y++) for (int x = x0; x < x1; x++) ip.set(x, y, 1);
            st.addSlice(ip);
        }
        return new ImagePlus("m", st);
    }

    private static RadiomicsMapEngine.LoadedVolume vol(ImagePlus mask) {
        ImagePlus im = img();
        return new RadiomicsMapEngine.LoadedVolume(im, mask, W, H, D, 1, true, im.getCalibration(),
                null, 1d, 1d, new HashMap<>(), new String[D], null, null, false);
    }

    private static TextureSeriesRequest req(int stride) {
        Map<String, String> settings = new HashMap<>();
        settings.put("MASK_LABEL_INT", "1");
        return new TextureSeriesRequest("1.2", "1.2.9", "1.2.8", 0, "GLCM_JointEntropy", 5, stride, false, 0, 0,
                settings, null, null, null);
    }

    private static RadiomicsMapEngine engine() {
        return new RadiomicsMapEngine(null, null, null);
    }

    @Test
    void windowCountMatchesMaskPixelsAndStride() {
        // マスクは 10..29 × 8..31 ＝ 20 × 24 = 480 画素 × 5 スライス
        TextureEstimate e1 = engine().estimateFrom(req(1), vol(mask(8, 32, true)), 0);
        assertEquals(480L * D, e1.windows());
        assertEquals(D, e1.slices());
        assertTrue(e1.sampleWindows() > 0);
        assertTrue(e1.estimatedMs() > 0);
        // stride 2 は x,y とも偶数だけ: 10 行（10..28 の偶数）× 12 列（8..30 の偶数）
        TextureEstimate e2 = engine().estimateFrom(req(2), vol(mask(8, 32, true)), 0);
        assertEquals(10L * 12 * D, e2.windows());
    }

    @Test
    void emptyMaskIsZeroWindowsAndZeroTime() {
        TextureEstimate e = engine().estimateFrom(req(1), vol(mask(0, 0, false)), 0);
        assertEquals(0, e.windows());
        assertEquals(0, e.estimatedMs());
    }

    @Test
    void busyWhenAnotherComputationHoldsTheLock() throws Exception {
        java.util.concurrent.CountDownLatch held = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        Thread t = new Thread(() -> RadiomicsLock.get(() -> {
            held.countDown();
            try { release.await(); } catch (InterruptedException ignore) { }
            return null;
        }));
        t.start();
        held.await();
        try {
            assertThrows(RadiomicsMapEngine.EstimateBusyException.class,
                    () -> engine().estimateFrom(req(1), vol(mask(8, 32, true)), 0));
        } finally {
            release.countDown();
            t.join();
        }
    }
}
