/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

/** 解析が読む画素の値は、BitsStored と PixelRepresentation に従う（8 bit も 16 bit も同じ）。 */
class StoredPixelDecodeTest {

    @Test
    void signed8() {
        check(8, 8, 1, new int[] {0x80, 0xFF, 0x00, 0x7F}, -128, -1, 0, 127);
    }

    @Test
    void unsigned8() {
        check(8, 8, 0, new int[] {0x00, 0x01, 0x80, 0xFF}, 0, 1, 128, 255);
    }

    @Test
    void signed7in8() {
        check(8, 7, 1, new int[] {0x40, 0x7F, 0x00, 0x3F}, -64, -1, 0, 63);
        // BitsStored より上のビットは値に含めない
        check(8, 7, 1, new int[] {0xC0, 0xFF, 0x80, 0xBF}, -64, -1, 0, 63);
    }

    @Test
    void unsigned7in8() {
        check(8, 7, 0, new int[] {0x80, 0x81, 0x7F, 0xFF}, 0, 1, 127, 127);
    }

    @Test
    void sixteenBit() {
        check(16, 16, 1, new int[] {0xF830, 0xFFFF, 0x0000, 0x03E8}, -2000, -1, 0, 1000);
        check(16, 16, 0, new int[] {0x0000, 0x03E8, 0x9C40, 0xFFFF}, 0, 1000, 40000, 65535);
        check(16, 12, 1, new int[] {0x0800, 0x0FFF, 0xF000, 0x07FF}, -2048, -1, 0, 2047);
        check(16, 12, 0, new int[] {0x0800, 0x0FFF, 0xF000, 0x07FF}, 2048, 4095, 0, 2047);
    }

    /** 格納値は slope 2・intercept -10 を通して比べる。 */
    private static void check(int allocated, int stored, int representation, int[] cells, int... want) {
        Attributes ds = new Attributes();
        ds.setInt(Tag.Rows, VR.US, 2);
        ds.setInt(Tag.Columns, VR.US, 2);
        ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
        ds.setInt(Tag.BitsAllocated, VR.US, allocated);
        ds.setInt(Tag.BitsStored, VR.US, stored);
        ds.setInt(Tag.HighBit, VR.US, stored - 1);
        ds.setInt(Tag.PixelRepresentation, VR.US, representation);
        ds.setDouble(Tag.RescaleSlope, VR.DS, 2);
        ds.setDouble(Tag.RescaleIntercept, VR.DS, -10);
        int bytes = allocated / 8;
        byte[] px = new byte[cells.length * bytes];
        for (int i = 0; i < cells.length; i++) {
            for (int b = 0; b < bytes; b++) {
                px[i * bytes + b] = (byte) (cells[i] >> (8 * b));
            }
        }
        RadiomicsMapEngine.Loaded loaded = RadiomicsMapEngine.processorFrom(ds, "1.2.3", px, false);
        assertNotNull(loaded);
        float[] expected = new float[want.length];
        for (int i = 0; i < want.length; i++) {
            expected[i] = want[i] * 2 - 10;
        }
        assertArrayEquals(expected, (float[]) loaded.ip().getPixels());
    }
}
