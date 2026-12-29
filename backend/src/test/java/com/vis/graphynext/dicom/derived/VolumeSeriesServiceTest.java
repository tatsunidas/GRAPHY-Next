/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.vis.graphynext.dicom.AiAlgorithm;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;

class VolumeSeriesServiceTest {

    // 30 度回した向き（軸に平行でない格子でも値が保たれることを見る）
    private static final double C = Math.cos(Math.PI / 6);
    private static final double S = Math.sin(Math.PI / 6);
    private static final double[] IOP = {C, S, 0, -S, C, 0};

    private final VolumeSeriesService service =
            new VolumeSeriesService(new DerivedSeriesService(null, null), null, null);

    private static Attributes source(String modality, String sopClass) {
        Attributes t = new Attributes();
        t.setString(Tag.SOPClassUID, VR.UI, sopClass);
        t.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4");
        t.setString(Tag.Modality, VR.CS, modality);
        t.setString(Tag.PatientID, VR.LO, "P001");
        t.setString(Tag.PatientName, VR.PN, "Test^Patient");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        t.setString(Tag.FrameOfReferenceUID, VR.UI, "1.2.3.9");
        return t;
    }

    private static Attributes pet() {
        Attributes t = source("PT", UID.PositronEmissionTomographyImageStorage);
        t.setString(Tag.Units, VR.CS, "BQML");
        t.setString(Tag.PatientWeight, VR.DS, "70");
        Attributes rad = new Attributes();
        rad.setString(Tag.RadionuclideTotalDose, VR.DS, "3.7E8");
        rad.setString(Tag.RadionuclideHalfLife, VR.DS, "6586");
        rad.setString(Tag.RadiopharmaceuticalStartTime, VR.TM, "090000");
        t.newSequence(Tag.RadiopharmaceuticalInformationSequence, 1).add(rad);
        return t;
    }

    private static String floats(float... v) {
        ByteBuffer b = ByteBuffer.allocate(v.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        for (float f : v) b.putFloat(f);
        return Base64.getEncoder().encodeToString(b.array());
    }

    private static String shorts(int... v) {
        ByteBuffer b = ByteBuffer.allocate(v.length * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int f : v) b.putShort((short) f);
        return Base64.getEncoder().encodeToString(b.array());
    }

    /** 2 列 × 3 行 × 2 枚。位置は法線 (0,0,1) に 2.5 mm ずつ。 */
    private static class Req {
        String study = "1.2.3";
        String series = "1.2.4";
        String modality;
        boolean sameFrame;
        double[] iop = IOP;
        double[] pixelSpacing = {1.5, 0.5};
        double spacing = 2.5;
        double secondZ = 32.5;
        String unit;
        DerivedSeriesRequest.ParametricMap pm;
        DerivedSeriesRequest.Producer producer = new DerivedSeriesRequest.Producer("p", "P", "1.0",
                new AiAlgorithm("AUTOMATIC", "net", "2", null, null));
        String pixels0;
        String pixels1;

        VolumeSeriesRequest build() {
            String p0 = pixels0 != null ? pixels0 : pm != null ? floats(0.125f, 0.5f, Float.NaN, 1f, 0f, 1e-7f) : shorts(1, 2, 3, 4, 5, 6);
            String p1 = pixels1 != null ? pixels1 : pm != null ? floats(1, 2, 3, 4, 5, 6) : shorts(-1, -2, -3, -4, -5, -6);
            return new VolumeSeriesRequest(modality, sameFrame, new DerivedSeriesRequest(study, series, "確率マップ", null, 3, 2,
                    pixelSpacing, 2.5, spacing, iop, "1.2.999", null, 0.5, 10.0, unit, null, null, null, null, null,
                    producer, pm, List.of(
                            new DerivedSeriesRequest.Frame(1, new double[] {10, -20, 30}, p0),
                            new DerivedSeriesRequest.Frame(2, new double[] {10, -20, secondZ}, p1))));
        }
    }

    private static Attributes roundTrip(Attributes a) throws Exception {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (DicomOutputStream dos = new DicomOutputStream(bo, UID.ExplicitVRLittleEndian)) {
            dos.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(bo.toByteArray()))) {
            return in.readDataset();
        }
    }

    private List<Attributes> build(Attributes source, Req r) throws Exception {
        List<Attributes> out = new ArrayList<>();
        for (Attributes a : service.build(source, r.build(), 1003).instances()) out.add(roundTrip(a));
        return out;
    }

    @Test
    void writesNewGridAndReadsBackGeometryAndPixels() throws Exception {
        Req r = new Req();
        r.sameFrame = true;
        r.unit = "HU";
        List<Attributes> out = build(source("CT", UID.CTImageStorage), r);

        Attributes a = out.get(1);
        assertEquals(UID.CTImageStorage, a.getString(Tag.SOPClassUID));
        assertEquals("P001", a.getString(Tag.PatientID));
        assertEquals("1.2.3", a.getString(Tag.StudyInstanceUID));
        // 要求の frameOfReferenceUid は使わない
        assertEquals("1.2.3.9", a.getString(Tag.FrameOfReferenceUID));
        double[] iop = a.getDoubles(Tag.ImageOrientationPatient);
        for (int i = 0; i < 6; i++) assertEquals(IOP[i], iop[i], 1e-9);
        assertArrayEquals(new double[] {10, -20, 32.5}, a.getDoubles(Tag.ImagePositionPatient), 1e-9);
        assertArrayEquals(new double[] {1.5, 0.5}, a.getDoubles(Tag.PixelSpacing), 1e-9);
        assertEquals(2.5, a.getDouble(Tag.SpacingBetweenSlices, 0), 1e-9);
        assertEquals(3, a.getInt(Tag.Rows, 0));
        assertEquals(2, a.getInt(Tag.Columns, 0));
        assertArrayEquals(Base64.getDecoder().decode(shorts(-1, -2, -3, -4, -5, -6)), a.getBytes(Tag.PixelData));
        assertEquals(0.5, a.getDouble(Tag.RescaleSlope, 0), 0);
        assertEquals("[Plugin] 確率マップ", a.getString(Tag.SeriesDescription));
        assertEquals(2, a.getSequence(Tag.ContributingEquipmentSequence).size());
        assertTrue(a.contains(Tag.SourceImageSequence));
        assertNotEquals(out.get(0).getString(Tag.SOPInstanceUID), a.getString(Tag.SOPInstanceUID));
    }

    @Test
    void differentFrameOfReferenceUnlessDeclaredSame() throws Exception {
        Attributes a = build(source("CT", UID.CTImageStorage), new Req()).get(0);
        assertNotEquals("1.2.3.9", a.getString(Tag.FrameOfReferenceUID));
        assertFalse(a.contains(Tag.SourceImageSequence));
    }

    @Test
    void parametricMapKeepsFloatsAndUsesCallerLabel() throws Exception {
        Req r = new Req();
        r.pm = new DerivedSeriesRequest.ParametricMap("LESION_PROB", "病変の確率", "1", "probability");
        Attributes a = build(source("CT", UID.CTImageStorage), r).get(0);
        assertEquals(UID.ParametricMapStorage, a.getString(Tag.SOPClassUID));
        assertEquals("LESION_PROB", a.getString(Tag.ContentLabel));
        assertEquals("病変の確率", a.getString(Tag.ContentDescription));
        assertArrayEquals(Base64.getDecoder().decode(floats(0.125f, 0.5f, Float.NaN, 1f, 0f, 1e-7f)),
                a.getBytes(Tag.FloatPixelData));
    }

    @Test
    void phantomBecomesNewStudy() throws Exception {
        Req r = new Req();
        r.study = null;
        r.series = null;
        r.modality = "OT";
        var built = service.build(null, r.build(), 1);
        Attributes a = roundTrip(built.instances().get(0));
        assertEquals("PHANTOM", a.getString(Tag.PatientID));
        assertEquals(built.studyInstanceUid(), a.getString(Tag.StudyInstanceUID));
        assertEquals(UID.SecondaryCaptureImageStorage, a.getString(Tag.SOPClassUID));
        assertEquals("SYN", a.getString(Tag.ConversionType));
        assertFalse(a.contains(Tag.SourceImageSequence));
        assertNotEquals(built.studyInstanceUid(), service.build(null, r.build(), 1).studyInstanceUid());
    }

    @Test
    void petNeedsQuantitativeAttributesInTheReference() throws Exception {
        Req r = new Req();
        r.unit = "BQML";
        assertEquals("BQML", build(pet(), r).get(0).getString(Tag.Units));
        Attributes noWeight = pet();
        noWeight.remove(Tag.PatientWeight);
        assertThrows(IllegalArgumentException.class, () -> service.build(noWeight, r.build(), 1));
        // Units が無い参照に単位を指定しても通さない
        Attributes noUnits = pet();
        noUnits.remove(Tag.Units);
        assertThrows(IllegalArgumentException.class, () -> service.build(noUnits, r.build(), 1));
        // CT を参照して PT は作れない
        r.modality = "PT";
        assertThrows(IllegalArgumentException.class,
                () -> service.build(source("CT", UID.CTImageStorage), r.build(), 1));
        r.study = null;
        r.series = null;
        assertThrows(IllegalArgumentException.class, () -> service.build(null, r.build(), 1));
    }

    private void refused(java.util.function.Consumer<Req> change) {
        Req r = new Req();
        change.accept(r);
        assertThrows(IllegalArgumentException.class, () -> service.build(source("CT", UID.CTImageStorage), r.build(), 1));
    }

    @Test
    void refusesBadRequests() throws Exception {
        build(source("CT", UID.CTImageStorage), new Req()); // 変更前は通る
        refused(r -> r.iop = new double[] {1, 0, 0, 1, 0, 0});
        refused(r -> r.iop = new double[] {2, 0, 0, 0, 1, 0});
        refused(r -> r.iop = new double[] {Double.NaN, 0, 0, 0, 1, 0});
        refused(r -> r.pixelSpacing = new double[] {0, 1});
        refused(r -> r.pixelSpacing = new double[] {1, -1});
        refused(r -> r.spacing = 0);
        refused(r -> r.secondZ = 33);
        refused(r -> r.secondZ = 30);
        refused(r -> r.pixels1 = shorts(1, 2, 3));
        refused(r -> r.producer = null);
        refused(r -> r.series = null);
        refused(r -> r.modality = "XX");
    }
}
