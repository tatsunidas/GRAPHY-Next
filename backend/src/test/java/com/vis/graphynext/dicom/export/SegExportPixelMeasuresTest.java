/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * SEG の Pixel Measures: SliceThickness は公称の厚み、SpacingBetweenSlices は隣接スライスの中心間距離で、
 * 間隔が一様でないとき（{@code spacingBetweenSlices = 0}）は書かない。
 */
class SegExportPixelMeasuresTest {

    @TempDir
    Path dir;

    private Attributes pixelMeasuresOf(SegExportRequest req) throws Exception {
        return segOf(req).getSequence(Tag.SharedFunctionalGroupsSequence).get(0)
                .getSequence(Tag.PixelMeasuresSequence).get(0);
    }

    private Attributes segOf(SegExportRequest req) throws Exception {
        Attributes src = new Attributes();
        src.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        src.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.9");
        src.setString(Tag.PatientID, VR.LO, "P");
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        Path header = dir.resolve("src.dcm");
        try (DicomOutputStream out = new DicomOutputStream(header.toFile())) {
            out.writeDataset(src.createFileMetaInformation(UID.ExplicitVRLittleEndian), src);
        }
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(header));
        Path stored = dir.resolve("seg.dcm");
        Files.deleteIfExists(stored);
        doAnswer(inv -> {
            Files.copy((Path) inv.getArgument(0), stored);
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> web = mock(ObjectProvider.class);
        new SegExportService(storage, web).export(req);
        try (DicomInputStream in = new DicomInputStream(stored.toFile())) {
            return in.readDataset();
        }
    }

    private static final double[] AXIAL = {1, 0, 0, 0, 1, 0};
    private static final double[] TILTED = {1, 0, 0, 0, 0.98, 0.199};

    /** 2 面の SEG。2 面目の幾何だけを指定する（null なら 1 面目と同じ）。 */
    private static SegExportRequest twoFrames(SegExportRequest.Geometry second, String format) {
        String mask = Base64.getEncoder().encodeToString(new byte[]{1, 0, 0, 0, 0, 0});
        List<SegExportRequest.Frame> frames = List.of(
                new SegExportRequest.Frame("1.2.3.4.1", new double[]{0, 0, 0}, mask),
                new SegExportRequest.Frame("1.2.3.4.2", new double[]{0, 0, 2}, mask, null, null, second));
        return new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, AXIAL, new double[]{0.4, 0.7}, 2.0, null, "m",
                List.of(new SegExportRequest.Segment(1, "a", null, null, frames)), null, null, 2.0, format, null);
    }

    private static Attributes sharedGroup(Attributes seg) {
        return seg.getSequence(Tag.SharedFunctionalGroupsSequence).get(0);
    }

    private static Attributes frameGroup(Attributes seg, int i) {
        return seg.getSequence(Tag.PerFrameFunctionalGroupsSequence).get(i);
    }

    private static double[] spacingOf(Attributes group) {
        return group.getSequence(Tag.PixelMeasuresSequence).get(0).getDoubles(Tag.PixelSpacing);
    }

    private static double[] orientationOf(Attributes group) {
        return group.getSequence(Tag.PlaneOrientationSequence).get(0).getDoubles(Tag.ImageOrientationPatient);
    }

    @Test
    void sameGeometryIsSharedOnce() throws Exception {
        for (String format : new String[]{null, SegExportRequest.FORMAT_LABELMAP}) {
            Attributes seg = segOf(twoFrames(new SegExportRequest.Geometry(AXIAL, new double[]{0.4, 0.7}, 2.0), format));
            assertArrayEquals(new double[]{0.4, 0.7}, spacingOf(sharedGroup(seg)), 1e-9);
            assertArrayEquals(AXIAL, orientationOf(sharedGroup(seg)), 1e-9);
            assertFalse(frameGroup(seg, 1).contains(Tag.PixelMeasuresSequence));
            assertFalse(frameGroup(seg, 1).contains(Tag.PlaneOrientationSequence));
        }
    }

    @Test
    void differingSpacingIsWrittenPerFrame() throws Exception {
        for (String format : new String[]{null, SegExportRequest.FORMAT_LABELMAP}) {
            Attributes seg = segOf(twoFrames(new SegExportRequest.Geometry(AXIAL, new double[]{0.8, 0.6}, 2.0), format));
            assertFalse(sharedGroup(seg).contains(Tag.PixelMeasuresSequence), "違う値は共有の欄に書かない");
            assertArrayEquals(new double[]{0.4, 0.7}, spacingOf(frameGroup(seg, 0)), 1e-9);
            assertArrayEquals(new double[]{0.8, 0.6}, spacingOf(frameGroup(seg, 1)), 1e-9);
            assertTrue(sharedGroup(seg).contains(Tag.PlaneOrientationSequence), "向きは同じなので共有のまま");
        }
    }

    @Test
    void differingThicknessAndOrientationAreWrittenPerFrame() throws Exception {
        Attributes seg = segOf(twoFrames(new SegExportRequest.Geometry(TILTED, new double[]{0.4, 0.7}, 5.0), null));
        assertFalse(sharedGroup(seg).contains(Tag.PlaneOrientationSequence));
        assertFalse(sharedGroup(seg).contains(Tag.PixelMeasuresSequence));
        assertArrayEquals(AXIAL, orientationOf(frameGroup(seg, 0)), 1e-9);
        assertArrayEquals(TILTED, orientationOf(frameGroup(seg, 1)), 1e-9);
        assertEquals(5.0, frameGroup(seg, 1).getSequence(Tag.PixelMeasuresSequence).get(0)
                .getDouble(Tag.SliceThickness, 0), 1e-9);
    }

    @Test
    void refusesMissingPixelSpacing() {
        SegExportRequest zero = new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, AXIAL, new double[]{0, 0}, 2.0, null,
                "m", twoFrames(null, null).segments(), null);
        assertThrows(IllegalArgumentException.class, () -> segOf(zero));
        assertThrows(IllegalArgumentException.class,
                () -> segOf(twoFrames(new SegExportRequest.Geometry(AXIAL, new double[]{0.4, 0}, 2.0), null)));
    }

    private static SegExportRequest request(double thickness, double spacingBetweenSlices) {
        SegExportRequest.LabelPlanes lp = new SegExportRequest.LabelPlanes(1,
                List.of(new SegExportRequest.Label(1, "a", null, null)),
                List.of(new SegExportRequest.Plane("1.2.3.4.1", new double[]{0, 0, 0},
                        Base64.getEncoder().encodeToString(new byte[]{1, 0, 0, 0, 0, 0}))));
        return new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, new double[]{1, 0, 0, 0, 1, 0},
                new double[]{0.5, 0.5}, thickness, null, "m", List.of(), null, lp, spacingBetweenSlices);
    }

    @Test
    void writesThicknessAndSpacingSeparately_whenUniform() throws Exception {
        Attributes pm = pixelMeasuresOf(request(5.0, 2.5));
        assertEquals(5.0, pm.getDouble(Tag.SliceThickness, 0), 1e-9, "公称の厚み");
        assertEquals(2.5, pm.getDouble(Tag.SpacingBetweenSlices, 0), 1e-9, "中心間距離");
    }

    @Test
    void omitsSpacingBetweenSlices_whenNotUniform() throws Exception {
        Attributes pm = pixelMeasuresOf(request(2.0, 0));
        assertEquals(2.0, pm.getDouble(Tag.SliceThickness, 0), 1e-9);
        assertFalse(pm.contains(Tag.SpacingBetweenSlices), "一様でない間隔に 1 つの値は書かない");
    }

    @Test
    void legacyConstructorKeepsUsingThicknessAsSpacing() throws Exception {
        // ラベルの平面を渡す従来の呼び出し（格子が一様な呼び出し側）は、従来どおり両方に同じ値を書く。
        SegExportRequest.LabelPlanes lp = new SegExportRequest.LabelPlanes(1,
                List.of(new SegExportRequest.Label(1, "a", null, null)),
                List.of(new SegExportRequest.Plane("1.2.3.4.1", new double[]{0, 0, 0},
                        Base64.getEncoder().encodeToString(new byte[]{1, 0, 0, 0, 0, 0}))));
        SegExportRequest legacy = new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, new double[]{1, 0, 0, 0, 1, 0},
                new double[]{0.5, 0.5}, 2.0, null, "m", List.of(), null, lp);
        Attributes pm = pixelMeasuresOf(legacy);
        assertEquals(2.0, pm.getDouble(Tag.SliceThickness, 0), 1e-9);
        assertTrue(pm.contains(Tag.SpacingBetweenSlices));
        assertEquals(2.0, pm.getDouble(Tag.SpacingBetweenSlices, 0), 1e-9);
    }
}
