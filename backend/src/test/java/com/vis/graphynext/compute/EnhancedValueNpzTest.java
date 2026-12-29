/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.JsonNode;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** 値の変換と窓が機能グループにある Enhanced 画像の npz（本物の匿名化を通す）。 */
class EnhancedValueNpzTest {

    private static final String SERIES = "1.2.3.100.7";

    @TempDir
    Path dir;

    private DatasetFixture fx;

    @BeforeEach
    void setUp() {
        fx = new DatasetFixture(dir);
    }

    /** 1 フレーム分の値の変換・窓と、そのフレームの画素（全画素が同じ値）。 */
    private record F(double slope, double intercept, String unit, double center, double width, int stored) {
    }

    private record Npz(float[] firstOfEachFrame, JsonNode meta) {
    }

    private static Attributes pvt(F f) {
        Attributes a = new Attributes();
        a.setDouble(Tag.RescaleSlope, VR.DS, f.slope);
        a.setDouble(Tag.RescaleIntercept, VR.DS, f.intercept);
        a.setString(Tag.RescaleType, VR.LO, f.unit);
        return a;
    }

    private static Attributes voi(F f) {
        Attributes a = new Attributes();
        a.setDouble(Tag.WindowCenter, VR.DS, f.center);
        a.setDouble(Tag.WindowWidth, VR.DS, f.width);
        return a;
    }

    private static void seq(Attributes parent, int tag, Attributes item) {
        parent.newSequence(tag, 1).add(item);
    }

    /** {@code files} 個のファイルに frames を等分して書く。root があれば根にも書く。 */
    private void write(boolean sharedOnly, F root, int files, F... frames) throws IOException {
        int perFile = frames.length / files;
        for (int n = 0; n < files; n++) {
            String sop = SERIES + "." + (n + 1);
            Attributes ds = new Attributes();
            ds.setString(Tag.SOPClassUID, VR.UI, UID.EnhancedCTImageStorage);
            ds.setString(Tag.SOPInstanceUID, VR.UI, sop);
            ds.setString(Tag.StudyInstanceUID, VR.UI, DatasetFixture.STUDY);
            ds.setString(Tag.SeriesInstanceUID, VR.UI, SERIES);
            ds.setString(Tag.PatientName, VR.PN, DatasetFixture.PHI_NAME);
            ds.setString(Tag.PatientID, VR.LO, DatasetFixture.PHI_ID);
            ds.setString(Tag.Modality, VR.CS, "CT");
            ds.setInt(Tag.InstanceNumber, VR.IS, n + 1);
            ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
            ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
            ds.setInt(Tag.Rows, VR.US, 2);
            ds.setInt(Tag.Columns, VR.US, 2);
            ds.setInt(Tag.BitsAllocated, VR.US, 16);
            ds.setInt(Tag.BitsStored, VR.US, 16);
            ds.setInt(Tag.HighBit, VR.US, 15);
            ds.setInt(Tag.PixelRepresentation, VR.US, 0);
            ds.setInt(Tag.NumberOfFrames, VR.IS, perFile);
            Attributes shared = new Attributes();
            if (sharedOnly) {
                seq(shared, Tag.PixelValueTransformationSequence, pvt(frames[n * perFile]));
                seq(shared, Tag.FrameVOILUTSequence, voi(frames[n * perFile]));
            }
            seq(ds, Tag.SharedFunctionalGroupsSequence, shared);
            Sequence per = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, perFile);
            ByteBuffer px = ByteBuffer.allocate(perFile * 4 * 2).order(ByteOrder.LITTLE_ENDIAN);
            for (int i = 0; i < perFile; i++) {
                F f = frames[n * perFile + i];
                Attributes item = new Attributes();
                if (!sharedOnly) {
                    seq(item, Tag.PixelValueTransformationSequence, pvt(f));
                    seq(item, Tag.FrameVOILUTSequence, voi(f));
                }
                per.add(item);
                for (int k = 0; k < 4; k++) {
                    px.putShort((short) f.stored);
                }
            }
            if (root != null) {
                ds.addAll(pvt(root));
                ds.addAll(voi(root));
            }
            ds.setBytes(Tag.PixelData, VR.OW, px.array());
            Path file = dir.resolve("e" + n + ".dcm");
            try (DicomOutputStream out = new DicomOutputStream(file.toFile())) {
                out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
            }
            fx.index(SERIES, sop, file, "CT", UID.EnhancedCTImageStorage);
        }
    }

    private Npz npz() throws IOException {
        ComputeDatasetService.Dataset d = fx.service().create(DatasetFixture.STUDY, SERIES, ComputeDatasetService.Format.NPZ);
        Map<String, byte[]> files = new LinkedHashMap<>();
        try (ZipInputStream in = new ZipInputStream(Files.newInputStream(d.file()))) {
            for (ZipEntry e; (e = in.getNextEntry()) != null; ) {
                files.put(e.getName(), in.readAllBytes());
            }
        }
        byte[] b = files.get("volume.npy");
        int hlen = (b[8] & 0xff) | ((b[9] & 0xff) << 8);
        ByteBuffer data = ByteBuffer.wrap(b, 10 + hlen, b.length - 10 - hlen).slice().order(ByteOrder.LITTLE_ENDIAN);
        float[] first = new float[data.remaining() / 16];
        for (int i = 0; i < first.length; i++) {
            first[i] = data.getFloat(i * 16);
        }
        return new Npz(first, fx.mapper.readTree(files.get("meta.json")));
    }

    private static void assertValues(Npz n, String unit, double center, double width, float... values) {
        assertEquals(values.length, n.firstOfEachFrame.length);
        for (int i = 0; i < values.length; i++) {
            assertEquals(values[i], n.firstOfEachFrame[i], 0, "frame " + i);
        }
        assertEquals(unit, n.meta.path("valueUnit").asText());
        assertEquals(center, n.meta.path("windowCenter").path(0).asDouble(), 0, "windowCenter");
        assertEquals(width, n.meta.path("windowWidth").path(0).asDouble(), 0, "windowWidth");
    }

    @Test
    void sharedOnly() throws Exception {
        write(true, null, 1, new F(1, -1024, "HU", 40, 400, 1064), new F(1, -1024, "HU", 40, 400, 1074));
        assertValues(npz(), "HU", 40, 400, 40, 50);
    }

    @Test
    void perFrame() throws Exception {
        write(false, null, 1, new F(1, -1024, "HU", 40, 400, 1064), new F(2, -2048, "HU", 60, 500, 1054),
                new F(0.5, -500, "HU", 80, 600, 1160));
        // meta の窓は先頭インスタンスの先頭フレーム
        assertValues(npz(), "HU", 40, 400, 40, 60, 80);
    }

    @Test
    void rootWinsWhenPresent() throws Exception {
        F root = new F(1, -1000, "HU", 50, 350, 0);
        write(true, root, 1, new F(2, 0, "HU", 999, 999, 1040), new F(2, 0, "HU", 999, 999, 1050));
        assertValues(npz(), "HU", 50, 350, 40, 50);
    }

    @Test
    void singleFrameFiles() throws Exception {
        write(true, null, 2, new F(1, -1024, "HU", 40, 400, 1064), new F(1, -1024, "HU", 40, 400, 1074));
        assertValues(npz(), "HU", 40, 400, 40, 50);
    }

    @Test
    void fractionAndBeyond32767() throws Exception {
        write(true, null, 1, new F(2.5, 0.25, "US", 75000, 160000, 60000));
        assertValues(npz(), "US", 75000, 160000, 150000.25f);
    }

    @Test
    void mixedUnitsAreRefused() throws Exception {
        write(false, null, 1, new F(1, 0, "MGML", 500, 1000, 500), new F(1, 0, "MS", 500, 1000, 501));
        ComputeDatasetService.DatasetRefused e = assertThrows(ComputeDatasetService.DatasetRefused.class, this::npz);
        assertEquals("npz-mixed-units", e.reason());
    }
}
