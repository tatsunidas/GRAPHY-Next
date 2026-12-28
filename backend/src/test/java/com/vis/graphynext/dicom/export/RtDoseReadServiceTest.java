/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.function.Consumer;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** RTDOSE の読み込み。入力は書き出しを通さず、タグを直接組む（書き出しと読み込みが同じ誤りを持つと往復では見つからない）。 */
class RtDoseReadServiceTest {

    private static final int ROWS = 3;
    private static final int COLUMNS = 4;
    private static final int FRAMES = 2;

    private static Attributes dose(int bits, long[] stored, double scaling) {
        Attributes a = new Attributes();
        a.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.9");
        a.setString(Tag.SOPClassUID, VR.UI, UID.RTDoseStorage);
        a.setString(Tag.Modality, VR.CS, "RTDOSE");
        a.setString(Tag.FrameOfReferenceUID, VR.UI, "1.2.3.100");
        a.setInt(Tag.Rows, VR.US, ROWS);
        a.setInt(Tag.Columns, VR.US, COLUMNS);
        a.setInt(Tag.NumberOfFrames, VR.IS, FRAMES);
        a.setInt(Tag.SamplesPerPixel, VR.US, 1);
        a.setInt(Tag.BitsAllocated, VR.US, bits);
        a.setInt(Tag.BitsStored, VR.US, bits);
        a.setInt(Tag.PixelRepresentation, VR.US, 0);
        a.setDouble(Tag.ImageOrientationPatient, VR.DS, 0.8, 0.6, 0, -0.6, 0.8, 0);
        a.setDouble(Tag.ImagePositionPatient, VR.DS, -10, 20, 30);
        a.setDouble(Tag.PixelSpacing, VR.DS, 2.5, 3.0);
        a.setDouble(Tag.GridFrameOffsetVector, VR.DS, 0, -2);
        a.setString(Tag.DoseUnits, VR.CS, "GY");
        a.setString(Tag.DoseType, VR.CS, "PHYSICAL");
        a.setString(Tag.DoseSummationType, VR.CS, "PLAN");
        a.setDouble(Tag.DoseGridScaling, VR.DS, scaling);
        ByteBuffer px = ByteBuffer.allocate(stored.length * bits / 8).order(ByteOrder.LITTLE_ENDIAN);
        for (long v : stored) {
            if (bits == 16) {
                px.putShort((short) v);
            } else {
                px.putInt((int) v);
            }
        }
        a.setBytes(Tag.PixelData, VR.OW, px.array());
        return a;
    }

    private static long[] ramp(long first, long step) {
        long[] v = new long[ROWS * COLUMNS * FRAMES];
        for (int i = 0; i < v.length; i++) {
            v[i] = first + step * i;
        }
        return v;
    }

    private static float[] values(RtDoseReadService.Grid g) {
        ByteBuffer b = ByteBuffer.wrap(Base64.getDecoder().decode(g.values())).order(ByteOrder.LITTLE_ENDIAN);
        float[] out = new float[b.remaining() / 4];
        for (int i = 0; i < out.length; i++) {
            out[i] = b.getFloat();
        }
        return out;
    }

    /** 16 bit と 32 bit。符号なしの上限側（符号ありで読むと負になる値）を含める。 */
    @Test
    void storedValueTimesScaling() throws IOException {
        for (int[] c : new int[][] {{16}, {32}}) {
            int bits = c[0];
            long top = (1L << bits) - 1;
            long[] stored = ramp(0, 7);
            stored[stored.length - 1] = top;
            double scaling = bits == 16 ? 1.25e-3 : 3.5e-8;
            RtDoseReadService.Grid g = RtDoseReadService.parse(dose(bits, stored, scaling));
            float[] v = values(g);
            assertEquals(stored.length, v.length);
            for (int i = 0; i < v.length; i++) {
                assertEquals((float) (stored[i] * scaling), v[i], "voxel " + i);
            }
            assertEquals((float) (top * scaling), (float) g.maxDose());
        }
    }

    @Test
    void geometryAndHeaderAreCarried() throws IOException {
        RtDoseReadService.Grid g = RtDoseReadService.parse(dose(16, ramp(0, 1), 0.001));
        assertEquals(ROWS, g.rows());
        assertEquals(COLUMNS, g.columns());
        assertEquals(FRAMES, g.frames());
        assertArrayEquals(new double[] {0.8, 0.6, 0, -0.6, 0.8, 0}, g.imageOrientationPatient());
        assertArrayEquals(new double[] {-10, 20, 30}, g.imagePositionPatient());
        assertArrayEquals(new double[] {2.5, 3.0}, g.pixelSpacing());
        assertArrayEquals(new double[] {0, -2}, g.frameOffsets());
        assertEquals("1.2.3.100", g.frameOfReferenceUid());
        assertEquals("GY", g.summary().doseUnits());
        assertEquals("PLAN", g.summary().summationType());
    }

    @Test
    void relativeStaysRelative() throws IOException {
        Attributes a = dose(16, ramp(0, 1), 0.01);
        a.setString(Tag.DoseUnits, VR.CS, "RELATIVE");
        assertEquals("RELATIVE", RtDoseReadService.parse(a).summary().doseUnits());
    }

    private static String reason(Consumer<Attributes> change) {
        Attributes a = dose(16, ramp(0, 1), 0.001);
        change.accept(a);
        return assertThrows(RtDoseReadService.Unreadable.class, () -> RtDoseReadService.parse(a)).code();
    }

    @Test
    void unreadableFilesAreRefusedWithAReason() {
        List<String> got = new ArrayList<>();
        got.add(reason(a -> a.remove(Tag.DoseGridScaling)));
        got.add(reason(a -> a.setDouble(Tag.DoseGridScaling, VR.DS, 0)));
        got.add(reason(a -> a.setDouble(Tag.DoseGridScaling, VR.DS, -0.001)));
        got.add(reason(a -> a.remove(Tag.GridFrameOffsetVector)));
        got.add(reason(a -> a.setDouble(Tag.GridFrameOffsetVector, VR.DS, 5, 7)));
        got.add(reason(a -> a.setDouble(Tag.GridFrameOffsetVector, VR.DS, 0, 0)));
        got.add(reason(a -> a.setDouble(Tag.ImageOrientationPatient, VR.DS, 0.8, 0.6, 0, -0.6, 0.79, 0)));
        got.add(reason(a -> a.setDouble(Tag.ImageOrientationPatient, VR.DS, 1, 0, 0, 0.001, 0.9999995, 0)));
        got.add(reason(a -> a.remove(Tag.FrameOfReferenceUID)));
        got.add(reason(a -> a.setString(Tag.DoseUnits, VR.CS, "CGY")));
        got.add(reason(a -> a.setBytes(Tag.PixelData, VR.OW, new byte[10])));
        got.add(reason(a -> a.setInt(Tag.BitsStored, VR.US, 12)));
        assertEquals(List.of("rtdose.scaling", "rtdose.scaling", "rtdose.scaling", "rtdose.frameOffsets",
                "rtdose.frameOffsetsAbsolute", "rtdose.frameOffsets", "rtdose.orientation", "rtdose.orientation",
                "rtdose.frameOfReference", "rtdose.units", "rtdose.pixels", "rtdose.pixels"), got);
    }

    @Test
    void unevenFramesAreRefused() {
        Attributes a = dose(16, new long[ROWS * COLUMNS * 3], 0.001);
        a.setInt(Tag.NumberOfFrames, VR.IS, 3);
        a.setDouble(Tag.GridFrameOffsetVector, VR.DS, 0, 2, 4.01);
        assertEquals("rtdose.unevenFrames",
                assertThrows(RtDoseReadService.Unreadable.class, () -> RtDoseReadService.parse(a)).code());
    }
}
