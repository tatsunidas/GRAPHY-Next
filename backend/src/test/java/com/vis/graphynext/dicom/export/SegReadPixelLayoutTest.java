/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.SegPixelLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;

import static com.vis.graphynext.dicom.export.SegTestData.*;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** SEG の画素の並び（長さから判定する）。画素数が 8 の倍数でない 206×206 で確かめる。 */
class SegReadPixelLayoutTest {

    @TempDir
    Path dir;

    private static final byte[][] PLANES = { plane(0), plane(1), plane(2) };

    private Attributes dataset(byte[] px) {
        return seg("1.2.3", "1.2.3.5", PLANES.length, px, null);
    }

    private void assertPlanes(Attributes ds) throws Exception {
        SegImportResult r = service(write(dir, ds)).read("1.2.3", "1.2.3.5");
        List<SegImportResult.Frame> frames = r.segments().get(0).frames();
        assertEquals(3, frames.size());
        for (int k = 0; k < 3; k++) {
            assertArrayEquals(PLANES[k], Base64.getDecoder().decode(frames.get(k).mask()), "frame " + k);
        }
    }

    /** スライス表示の経路（1 フレームを 8 ビットに展開する）。 */
    private static byte[] shown(Attributes ds, int frame) throws Exception {
        byte[] dcm = SegFrameExpander.extractFrame(ds, frame);
        if (dcm == null) return null;
        try (var in = new org.dcm4che3.io.DicomInputStream(new ByteArrayInputStream(dcm))) {
            byte[] px = in.readDataset().getBytes(Tag.PixelData);
            for (int i = 0; i < px.length; i++) px[i] = (byte) (px[i] != 0 ? 1 : 0);
            return Arrays.copyOf(px, FRAME);
        }
    }

    @Test
    void contiguousBits() throws Exception {
        Attributes ds = dataset(contiguous(PLANES));
        assertPlanes(ds);
        assertArrayEquals(PLANES[2], shown(ds, 2));
    }

    @Test
    void frameAlignedBits() throws Exception {
        Attributes ds = dataset(frameAligned(PLANES));
        assertPlanes(ds);
        assertArrayEquals(PLANES[2], shown(ds, 2));
    }

    @Test
    void oneBytePerPixel() throws Exception {
        Attributes ds = dataset(bytePerPixel(PLANES));
        assertPlanes(ds);
        assertArrayEquals(PLANES[2], shown(ds, 2));
    }

    @Test
    void shortPixelDataIsRefused() throws Exception {
        byte[] full = contiguous(PLANES);
        Attributes ds = dataset(Arrays.copyOf(full, full.length * 2 / 3));
        SegReadService s = service(write(dir, ds));
        assertThrows(IllegalArgumentException.class, () -> s.read("1.2.3", "1.2.3.5"));
        assertThrows(IllegalArgumentException.class, () -> s.readSegments("1.2.3", "1.2.3.5"));
        assertNull(shown(ds, 2), "欠けたフレームは表示の経路でも作らない");
    }

    @Test
    void lengthMatchingNoLayoutIsRefused() throws Exception {
        Attributes ds = dataset(Arrays.copyOf(contiguous(PLANES), contiguous(PLANES).length + 40));
        assertThrows(IllegalArgumentException.class, () -> service(write(dir, ds)).read("1.2.3", "1.2.3.5"));
    }

    /** 206×206 の 1 フレームは 5,305 バイトで、偶数長の 5,306 バイトで書かれる。 */
    @Test
    void oneTrailingPadByteIsAccepted() throws Exception {
        byte[] one = contiguous(PLANES[0]);
        assertEquals(5305, one.length);
        Attributes ds = seg("1.2.3", "1.2.3.5", 1, Arrays.copyOf(one, 5306), null);
        List<SegImportResult.Frame> frames = service(write(dir, ds)).read("1.2.3", "1.2.3.5").segments().get(0).frames();
        assertArrayEquals(PLANES[0], Base64.getDecoder().decode(frames.get(0).mask()));
    }

    /** 2 フレームは、連続の並び（偶数長へ切り上げ）とそろえた並びが同じ長さになる。中身で決める。 */
    @Test
    void sameLengthLayoutsAreToldApartByTheTrailingBits() {
        byte[] c = Arrays.copyOf(contiguous(PLANES[0], PLANES[1]), 10610);
        byte[] a = frameAligned(PLANES[0], PLANES[1]);
        assertEquals(c.length, a.length);
        for (byte[] px : List.of(c, a)) {
            SegPixelLayout layout = SegPixelLayout.detect(px, FRAME, 2, 1);
            assertArrayEquals(PLANES[1], layout.plane01(px, 1, FRAME));
        }
    }

    @Test
    void refusalCarriesTheLengths() throws Exception {
        byte[] full = contiguous(PLANES);
        Attributes ds = dataset(Arrays.copyOf(full, 1000));
        SegRejectedException e = assertThrows(SegRejectedException.class,
                () -> service(write(dir, ds)).read("1.2.3", "1.2.3.5"));
        assertEquals(SegRejectedException.PIXEL_LENGTH, e.code());
        assertEquals(15914, e.expectedBytes());
        assertEquals(1000, e.actualBytes());
    }

    @Test
    void shortEightBitSegIsRefused() throws Exception {
        Attributes ds = dataset(Arrays.copyOf(bytePerPixel(PLANES), FRAME * 2));
        ds.setInt(Tag.BitsAllocated, VR.US, 8);
        ds.setInt(Tag.BitsStored, VR.US, 8);
        ds.setInt(Tag.HighBit, VR.US, 7);
        assertThrows(IllegalArgumentException.class, () -> service(write(dir, ds)).read("1.2.3", "1.2.3.5"));
    }
}
