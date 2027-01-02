/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.nio.ByteBuffer;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;

/** NIfTI・npz の書き出しと推論に渡す値は、BitsStored と PixelRepresentation に従う。 */
class VolumeAssemblerStoredValueTest {

    @Test
    void signedAndUnsigned() throws Exception {
        check(8, 8, 1, new int[] {0x80, 0xFF, 0x00, 0x7F}, -128, -1, 0, 127);
        check(8, 8, 0, new int[] {0x00, 0x01, 0x80, 0xFF}, 0, 1, 128, 255);
        check(8, 7, 1, new int[] {0x40, 0x7F, 0x00, 0x3F}, -64, -1, 0, 63);
        check(16, 12, 1, new int[] {0x0800, 0x0FFF, 0x0000, 0x07FF}, -2048, -1, 0, 2047);
        check(16, 16, 1, new int[] {0xF830, 0xFFFF, 0x0000, 0x03E8}, -2000, -1, 0, 1000);
        check(16, 16, 0, new int[] {0x0000, 0x03E8, 0x9C40, 0xFFFF}, 0, 1000, 40000, 65535);
    }

    private static void check(int allocated, int stored, int representation, int[] cells, float... want)
            throws Exception {
        Attributes ds = new Attributes();
        ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
        ds.setInt(Tag.Rows, VR.US, 2);
        ds.setInt(Tag.Columns, VR.US, 2);
        ds.setInt(Tag.BitsAllocated, VR.US, allocated);
        ds.setInt(Tag.BitsStored, VR.US, stored);
        ds.setInt(Tag.HighBit, VR.US, stored - 1);
        ds.setInt(Tag.PixelRepresentation, VR.US, representation);
        int bytes = allocated / 8;
        byte[] px = new byte[cells.length * bytes];
        for (int i = 0; i < cells.length; i++) {
            for (int b = 0; b < bytes; b++) {
                px[i * bytes + b] = (byte) (cells[i] >> (8 * b));
            }
        }
        ds.setBytes(Tag.PixelData, allocated > 8 ? VR.OW : VR.OB, px);
        VolumeAssembler va = new VolumeAssembler(null);
        va.accept(ds, UID.ExplicitVRLittleEndian);
        ByteBuffer out = ByteBuffer.allocate(16);
        va.putFloats(va.assemble().sorted().get(0), out);
        out.flip();
        float[] got = new float[4];
        out.asFloatBuffer().get(got);
        assertArrayEquals(want, got);
    }
}
