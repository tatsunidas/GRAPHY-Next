/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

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
import java.util.zip.GZIPInputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 幾何が機能グループにある Enhanced 画像の npz・NIfTI（本物の匿名化を通す）。画素間隔 0.5×0.8 mm・斜めの向きで、
 * 番号（フレーム）の順は位置の順の逆。同じ幾何を根に持つ普通の CT を対照にする。
 */
class EnhancedGeometryTest {

    private static final String SERIES = "1.2.3.100.8";

    /** 行（列番号が増える向き）・列・法線。z 軸まわりに 20 度、x 軸まわりに 15 度。 */
    private static final double[] ROW = {Math.cos(Math.toRadians(20)), Math.sin(Math.toRadians(20)), 0};
    private static final double[] COL = {
            -Math.sin(Math.toRadians(20)) * Math.cos(Math.toRadians(15)),
            Math.cos(Math.toRadians(20)) * Math.cos(Math.toRadians(15)),
            Math.sin(Math.toRadians(15))};
    private static final double[] NORMAL = {
            ROW[1] * COL[2] - ROW[2] * COL[1], ROW[2] * COL[0] - ROW[0] * COL[2], ROW[0] * COL[1] - ROW[1] * COL[0]};
    private static final double[] ORIGIN = {-30, -40, 10};
    private static final double ROW_MM = 0.5;
    private static final double COL_MM = 0.8;

    private enum Kind { CLASSIC, SINGLE, MULTI }

    /** 1 枚の位置（法線方向の mm）・向き・画素間隔と、画素値。 */
    private record P(double along, double[] row, double[] col, double rowMm, int value) {
    }

    @TempDir
    Path dir;

    private DatasetFixture fx;

    @BeforeEach
    void setUp() {
        fx = new DatasetFixture(dir);
    }

    private static P at(double along, int value) {
        return new P(along, ROW, COL, ROW_MM, value);
    }

    /** 番号の順は位置の逆: 1 枚目が法線方向に一番遠い。 */
    private static P[] reversed() {
        return new P[]{at(15, 40), at(10, 30), at(5, 20), at(0, 10)};
    }

    private static double[] position(double along) {
        return new double[]{ORIGIN[0] + NORMAL[0] * along, ORIGIN[1] + NORMAL[1] * along, ORIGIN[2] + NORMAL[2] * along};
    }

    private static void seq(Attributes parent, int tag, Attributes item) {
        parent.newSequence(tag, 1).add(item);
    }

    private static void putPosition(Attributes a, P p) {
        a.setDouble(Tag.ImagePositionPatient, VR.DS, position(p.along));
    }

    private static void putOrientation(Attributes a, P p) {
        a.setDouble(Tag.ImageOrientationPatient, VR.DS, p.row[0], p.row[1], p.row[2], p.col[0], p.col[1], p.col[2]);
    }

    private static void putMeasures(Attributes a, P p) {
        a.setDouble(Tag.PixelSpacing, VR.DS, p.rowMm, COL_MM);
        a.setDouble(Tag.SliceThickness, VR.DS, 5);
    }

    private static Attributes nested(java.util.function.BiConsumer<Attributes, P> put, P p) {
        Attributes a = new Attributes();
        put.accept(a, p);
        return a;
    }

    private void write(Kind kind, P... planes) throws IOException {
        boolean sameOrientation = java.util.Arrays.stream(planes).allMatch(p -> p.row == planes[0].row);
        boolean sameSpacing = java.util.Arrays.stream(planes).allMatch(p -> p.rowMm == planes[0].rowMm);
        int files = kind == Kind.MULTI ? 1 : planes.length;
        for (int n = 0; n < files; n++) {
            String sop = SERIES + "." + (n + 1);
            String sopClass = kind == Kind.CLASSIC ? UID.CTImageStorage : UID.EnhancedCTImageStorage;
            int frames = kind == Kind.MULTI ? planes.length : 1;
            Attributes ds = new Attributes();
            ds.setString(Tag.SOPClassUID, VR.UI, sopClass);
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
            ByteBuffer px = ByteBuffer.allocate(frames * 4 * 2).order(ByteOrder.LITTLE_ENDIAN);
            if (kind == Kind.CLASSIC) {
                putPosition(ds, planes[n]);
                putOrientation(ds, planes[n]);
                putMeasures(ds, planes[n]);
            } else {
                // 全フレームで同じ値は共有に、違う値はフレームごとに置く
                Attributes shared = new Attributes();
                if (sameOrientation) {
                    seq(shared, Tag.PlaneOrientationSequence, nested(EnhancedGeometryTest::putOrientation, planes[n]));
                }
                if (sameSpacing) {
                    seq(shared, Tag.PixelMeasuresSequence, nested(EnhancedGeometryTest::putMeasures, planes[n]));
                }
                seq(ds, Tag.SharedFunctionalGroupsSequence, shared);
                ds.setInt(Tag.NumberOfFrames, VR.IS, frames);
                Sequence per = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, frames);
                for (int i = 0; i < frames; i++) {
                    P p = planes[kind == Kind.MULTI ? i : n];
                    Attributes item = new Attributes();
                    seq(item, Tag.PlanePositionSequence, nested(EnhancedGeometryTest::putPosition, p));
                    if (!sameOrientation) {
                        seq(item, Tag.PlaneOrientationSequence, nested(EnhancedGeometryTest::putOrientation, p));
                    }
                    if (!sameSpacing) {
                        seq(item, Tag.PixelMeasuresSequence, nested(EnhancedGeometryTest::putMeasures, p));
                    }
                    per.add(item);
                }
            }
            for (int i = 0; i < frames; i++) {
                for (int k = 0; k < 4; k++) {
                    px.putShort((short) planes[kind == Kind.MULTI ? i : n].value);
                }
            }
            ds.setBytes(Tag.PixelData, VR.OW, px.array());
            Path file = dir.resolve("g" + n + ".dcm");
            try (DicomOutputStream out = new DicomOutputStream(file.toFile())) {
                out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
            }
            fx.index(SERIES, sop, file, "CT", sopClass);
        }
    }

    private record Npz(float[] slices, double[] spacing, double[] origin, double[] direction, String order) {
    }

    private Path dataset(ComputeDatasetService.Format format) {
        return fx.service().create(DatasetFixture.STUDY, SERIES, format).file();
    }

    private static ByteBuffer npy(byte[] b) {
        int hlen = (b[8] & 0xff) | ((b[9] & 0xff) << 8);
        return ByteBuffer.wrap(b, 10 + hlen, b.length - 10 - hlen).slice().order(ByteOrder.LITTLE_ENDIAN);
    }

    private static double[] doubles(byte[] b) {
        ByteBuffer d = npy(b);
        double[] out = new double[d.remaining() / 8];
        for (int i = 0; i < out.length; i++) {
            out[i] = d.getDouble(i * 8);
        }
        return out;
    }

    private Npz npz() throws IOException {
        Map<String, byte[]> files = new LinkedHashMap<>();
        try (ZipInputStream in = new ZipInputStream(Files.newInputStream(dataset(ComputeDatasetService.Format.NPZ)))) {
            for (ZipEntry e; (e = in.getNextEntry()) != null; ) {
                files.put(e.getName(), in.readAllBytes());
            }
        }
        ByteBuffer v = npy(files.get("volume.npy"));
        float[] slices = new float[v.remaining() / 16];
        for (int i = 0; i < slices.length; i++) {
            slices[i] = v.getFloat(i * 16);
        }
        return new Npz(slices, doubles(files.get("spacing.npy")), doubles(files.get("origin.npy")),
                doubles(files.get("direction.npy")),
                fx.mapper.readTree(files.get("meta.json")).path("order").asText());
    }

    private void assertNpzGeometry() throws IOException {
        Npz n = npz();
        assertEquals("position", n.order);
        assertArrayEquals(new float[]{10, 20, 30, 40}, n.slices);
        assertArrayEquals(new double[]{5, ROW_MM, COL_MM}, n.spacing, 1e-6);
        assertArrayEquals(ORIGIN, n.origin, 1e-6);
        assertArrayEquals(new double[]{ROW[0], ROW[1], ROW[2], COL[0], COL[1], COL[2], NORMAL[0], NORMAL[1], NORMAL[2]},
                n.direction, 1e-6);
    }

    /** NIfTI の sform が LPS の真値の x・y を反転したもの。 */
    private void assertNiftiGeometry() throws IOException {
        ByteBuffer h;
        try (GZIPInputStream in = new GZIPInputStream(Files.newInputStream(dataset(ComputeDatasetService.Format.NIFTI)))) {
            h = ByteBuffer.wrap(in.readAllBytes()).order(ByteOrder.LITTLE_ENDIAN);
        }
        assertEquals(4, h.getShort(46));
        assertEquals(COL_MM, h.getFloat(80), 1e-5);
        assertEquals(ROW_MM, h.getFloat(84), 1e-5);
        assertEquals(5, h.getFloat(88), 1e-5);
        for (int r = 0; r < 3; r++) {
            double sign = r < 2 ? -1 : 1;
            double[] want = {sign * ROW[r] * COL_MM, sign * COL[r] * ROW_MM, sign * NORMAL[r] * 5, sign * ORIGIN[r]};
            for (int c = 0; c < 4; c++) {
                assertEquals(want[c], h.getFloat(280 + r * 16 + c * 4), 1e-4, "srow " + r + " " + c);
            }
        }
        assertEquals(10f, h.getFloat((int) h.getFloat(108)), 0); // 先頭の画素は位置が最初のスライス
    }

    private String niftiRefusal() {
        return assertThrows(ComputeDatasetService.DatasetRefused.class,
                () -> dataset(ComputeDatasetService.Format.NIFTI)).reason();
    }

    /** 幾何を推定で埋めずに、フレーム順・番号順の npz にする。 */
    private void assertNpzWithoutPositions(String order, float... slices) throws IOException {
        Npz n = npz();
        assertEquals(order, n.order);
        assertArrayEquals(slices, n.slices);
        assertTrue(Double.isNaN(n.spacing[0]) && Double.isNaN(n.origin[0]));
    }

    @Test
    void classicControl() throws Exception {
        write(Kind.CLASSIC, reversed());
        assertNpzGeometry();
        assertNiftiGeometry();
    }

    @Test
    void singleFrameFiles() throws Exception {
        write(Kind.SINGLE, reversed());
        assertNpzGeometry();
        assertNiftiGeometry();
    }

    @Test
    void multiFrame() throws Exception {
        write(Kind.MULTI, reversed());
        assertNpzGeometry();
        assertNiftiGeometry();
    }

    @Test
    void mixedOrientationsAreRefusedForNifti() throws Exception {
        double[] x = {1, 0, 0};
        double[] y = {0, 1, 0};
        write(Kind.MULTI, at(0, 10), new P(5, x, y, ROW_MM, 20));
        assertEquals("npz-mixed-geometry", niftiRefusal());
        assertNpzWithoutPositions("frame", 10, 20);
    }

    @Test
    void mixedSpacingIsRefusedForNifti() throws Exception {
        write(Kind.SINGLE, at(0, 10), new P(5, ROW, COL, 0.7, 20));
        assertEquals("npz-mixed-geometry", niftiRefusal());
        assertNpzWithoutPositions("instance-number", 10, 20);
    }

    @Test
    void unevenPositionsAreRefusedForNifti() throws Exception {
        write(Kind.MULTI, at(0, 10), at(5, 20), at(17, 30));
        assertEquals("npz-uneven-spacing", niftiRefusal());
        assertNpzWithoutPositions("frame", 10, 20, 30);
    }

    @Test
    void repeatedPositionsAreRefusedForNifti() throws Exception {
        write(Kind.MULTI, at(0, 10), at(5, 20), at(0, 30), at(5, 40));
        assertEquals("npz-duplicate-positions", niftiRefusal());
        assertNpzWithoutPositions("frame", 10, 20, 30, 40);
    }
}
