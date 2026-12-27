/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class GspsExportServiceTest {

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setString(Tag.PatientID, VR.LO, "P1");
        t.setString(Tag.PatientName, VR.PN, "TEST^PATIENT");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        t.setString(Tag.StudyDate, VR.DA, "20260101");
        t.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        t.setInt(Tag.SeriesNumber, VR.IS, 2);
        t.setInt(Tag.Rows, VR.US, 512);
        t.setInt(Tag.Columns, VR.US, 640);
        return t;
    }

    private static GspsExportRequest req(List<GspsExportRequest.Graphic> g, List<GspsExportRequest.Text> t) {
        return new GspsExportRequest("1.2.3", "1.2.3.4", "arrow", g, t);
    }

    /** 書き出して読み戻す（メモリ上の値ではなく、バイト列を経由した値を見る）。 */
    private static Attributes roundTrip(Attributes a) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (DicomOutputStream dos = new DicomOutputStream(bo, UID.ExplicitVRLittleEndian)) {
            dos.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(bo.toByteArray()))) {
            return in.readDataset();
        }
    }

    @Test
    void buildsGspsWithPerImageAnnotationsAndExactCoordinates() throws Exception {
        var g1 = new GspsExportRequest.Graphic("1.9.1", null, "POLYLINE", new double[] { 10.5, 20.25, 30, 40 });
        var g2 = new GspsExportRequest.Graphic("1.9.2", 3, "POINT", new double[] { 5.5, 6.5 });
        var t1 = new GspsExportRequest.Text("1.9.1", null, "病変 😀", 30, 40);
        Attributes a = roundTrip(GspsExportService.build(template(), req(List.of(g1, g2), List.of(t1))));

        assertEquals(UID.GrayscaleSoftcopyPresentationStateStorage, a.getString(Tag.SOPClassUID));
        assertEquals("PR", a.getString(Tag.Modality));
        assertEquals("ISO_IR 192", a.getString(Tag.SpecificCharacterSet));
        assertEquals("P1", a.getString(Tag.PatientID));
        assertEquals("1.2.3", a.getString(Tag.StudyInstanceUID));
        assertEquals(2 + GspsExportService.SERIES_NUMBER_OFFSET, a.getInt(Tag.SeriesNumber, -1));
        assertEquals("IDENTITY", a.getString(Tag.PresentationLUTShape));
        assertEquals("ARROW", a.getString(Tag.ContentLabel));

        // 参照: 1 シリーズに 2 画像（SOP 1.9.1 と、フレーム 3 の 1.9.2）
        Attributes rs = a.getSequence(Tag.ReferencedSeriesSequence).get(0);
        assertEquals("1.2.3.4", rs.getString(Tag.SeriesInstanceUID));
        Sequence ri = rs.getSequence(Tag.ReferencedImageSequence);
        assertEquals(2, ri.size());
        assertEquals(UID.CTImageStorage, ri.get(0).getString(Tag.ReferencedSOPClassUID));
        assertEquals(3, ri.get(1).getInt(Tag.ReferencedFrameNumber, -1));

        // Displayed Area は元画像の大きさ
        Attributes da = a.getSequence(Tag.DisplayedAreaSelectionSequence).get(0);
        assertArrayEquals(new int[] { 640, 512 }, da.getInts(Tag.DisplayedAreaBottomRightHandCorner));

        // 画像ごとに 1 項目、各項目が自分の画像だけを参照する
        Sequence ga = a.getSequence(Tag.GraphicAnnotationSequence);
        assertEquals(2, ga.size());
        Attributes first = ga.get(0);
        assertEquals("1.9.1", first.getSequence(Tag.ReferencedImageSequence).get(0).getString(Tag.ReferencedSOPInstanceUID));
        Attributes go = first.getSequence(Tag.GraphicObjectSequence).get(0);
        assertEquals("POLYLINE", go.getString(Tag.GraphicType));
        assertEquals("PIXEL", go.getString(Tag.GraphicAnnotationUnits));
        assertEquals(2, go.getInt(Tag.NumberOfGraphicPoints, -1));
        // 座標は渡されたまま（半画素を足さない）
        assertArrayEquals(new float[] { 10.5f, 20.25f, 30f, 40f }, go.getFloats(Tag.GraphicData));
        Attributes to = first.getSequence(Tag.TextObjectSequence).get(0);
        assertEquals("病変 😀", to.getString(Tag.UnformattedTextValue));
        assertArrayEquals(new float[] { 30f, 40f }, to.getFloats(Tag.AnchorPoint));
        Attributes second = ga.get(1);
        assertEquals(3, second.getSequence(Tag.ReferencedImageSequence).get(0).getInt(Tag.ReferencedFrameNumber, -1));
        assertEquals("POINT", second.getSequence(Tag.GraphicObjectSequence).get(0).getString(Tag.GraphicType));
        assertNull(second.getSequence(Tag.TextObjectSequence));
    }

    @Test
    void sameSopDifferentFramesStaySeparate() {
        var g1 = new GspsExportRequest.Graphic("1.9.1", 1, "POINT", new double[] { 1, 1 });
        var g2 = new GspsExportRequest.Graphic("1.9.1", 2, "POINT", new double[] { 2, 2 });
        Attributes a = GspsExportService.build(template(), req(List.of(g1, g2), List.of()));
        assertEquals(2, a.getSequence(Tag.GraphicAnnotationSequence).size());
    }

    @Test
    void writesTheCommonEquipmentIdentity() {
        var g = new GspsExportRequest.Graphic("1.9.1", 1, "POINT", new double[] { 1, 1 });
        Attributes a = GspsExportService.build(template(), req(List.of(g), List.of()));
        assertEquals("Visionary Imaging Services, Inc.", a.getString(Tag.Manufacturer));
        assertEquals("GRAPHY-Next", a.getString(Tag.ManufacturerModelName));
        assertFalse(a.getString(Tag.SoftwareVersions, "").isBlank());
    }

    @Test
    void validateRejectsBadInput() {
        var ok = new GspsExportRequest.Graphic("1.9.1", null, "POLYLINE", new double[] { 0, 0, 1, 1 });
        assertDoesNotThrow(() -> GspsExportService.validate(req(List.of(ok), List.of())));
        // 空
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(List.of(), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(null, null)));
        // 参照 SOP なし
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic(" ", null, "POINT", new double[] { 1, 1 })), List.of())));
        // 点の数
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", null, "POLYLINE", new double[] { 1, 1 })), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", null, "POINT", new double[] { 1, 1, 2, 2 })), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", null, "POLYLINE", new double[] { 1, 1, 2 })), List.of())));
        // 種類・非有限・フレーム 0・空の文字
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", null, "CIRCLE", new double[] { 1, 1, 2, 2 })), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", null, "POINT", new double[] { Double.NaN, 1 })), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(new GspsExportRequest.Graphic("1.9.1", 0, "POINT", new double[] { 1, 1 })), List.of())));
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.validate(req(
                List.of(), List.of(new GspsExportRequest.Text("1.9.1", null, "  ", 1, 1)))));
    }

    @Test
    void missingImageSizeFailsInsteadOfFakingIt() {
        Attributes t = template();
        t.remove(Tag.Rows);
        var g = new GspsExportRequest.Graphic("1.9.1", null, "POINT", new double[] { 1, 1 });
        assertThrows(IllegalArgumentException.class, () -> GspsExportService.build(t, req(List.of(g), List.of())));
    }

    @Test
    void contentLabelIsUppercaseAlnumAtMost16() {
        assertEquals("GRAPHY_PR", GspsExportService.toContentLabel(null));
        assertEquals("ROI_1", GspsExportService.toContentLabel("roi 1"));
        assertEquals(16, GspsExportService.toContentLabel("abcdefghijklmnopqrstuvwxyz").length());
    }
}
