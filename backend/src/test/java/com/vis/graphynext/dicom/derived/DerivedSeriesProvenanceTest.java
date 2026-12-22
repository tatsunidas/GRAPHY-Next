/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.vis.graphynext.dicom.CharsetFixtures;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** 派生シリーズの出所の書き方: 画像の種類・元インスタンスの参照・非可逆圧縮の印・Enhanced の元。 */
class DerivedSeriesProvenanceTest {

    private static final double[] IOP = {1, 0, 0, 0, 1, 0};

    private final DerivedSeriesService service = new DerivedSeriesService(null, null);

    private static Attributes source(String sopClass) {
        Attributes t = new Attributes();
        t.setString(Tag.Modality, VR.CS, "CT");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        t.setString(Tag.SOPClassUID, VR.UI, sopClass);
        t.setString(Tag.SOPInstanceUID, VR.UI, "1.2.4.1");
        return t;
    }

    private static DerivedSeriesRequest request(List<String> imageType, DerivedSeriesRequest.Frame frame) {
        return new DerivedSeriesRequest("1.2.3", "1.2.4", "x", null, 2, 2, new double[] {1, 1}, 1, 1, IOP,
                null, null, null, null, null, null, null, null, null, imageType, null, null, List.of(frame));
    }

    private static DerivedSeriesRequest.Frame frame(String sop, String sopClass, Integer frameNumber) {
        return new DerivedSeriesRequest.Frame(1, new double[] {0, 0, 0}, "", sop, sopClass, frameNumber);
    }

    private Attributes build(Attributes tmpl, DerivedSeriesRequest r) {
        return CharsetFixtures.roundTrip(
                service.buildInstance(tmpl, r, "1.2.9", 1001, "CT", r.frames().get(0), new byte[8]));
    }

    @Test
    void requestedImageTypeIsWritten() {
        Attributes out = build(source(UID.CTImageStorage),
                request(List.of("DERIVED", "SECONDARY", "AXIAL"), frame(null, null, null)));
        assertArrayEquals(new String[] {"DERIVED", "SECONDARY", "AXIAL"}, out.getStrings(Tag.ImageType));
    }

    @Test
    void withoutImageTypeAPlanarDerivationStaysAReslice() {
        Attributes out = build(source(UID.CTImageStorage), request(null, frame(null, null, null)));
        assertArrayEquals(new String[] {"DERIVED", "SECONDARY", "RESLICE"}, out.getStrings(Tag.ImageType));
    }

    @Test
    void malformedImageTypeIsRejected() {
        List<List<String>> bad = List.of(
                List.of("DERIVED"),
                List.of("FOO", "SECONDARY"),
                List.of("DERIVED", "OTHER"),
                List.of("DERIVED", "SECONDARY", "axial"),
                List.of("DERIVED", "SECONDARY", "ABCDEFGHIJKLMNOPQ"),
                List.of("DERIVED", "SECONDARY", "A\\B"));
        for (List<String> v : bad) {
            assertThrows(IllegalArgumentException.class,
                    () -> service.validate(request(v, frame(null, null, null))), v.toString());
        }
        service.validate(request(List.of("DERIVED", "SECONDARY", "MPR"), frame(null, null, null)));
    }

    @Test
    void eachFrameCanPointAtItsOwnSource() {
        Attributes ref = build(source(UID.EnhancedCTImageStorage),
                request(null, frame("1.2.4.7", UID.EnhancedCTImageStorage, 7)))
                .getNestedDataset(Tag.SourceImageSequence);
        assertEquals("1.2.4.7", ref.getString(Tag.ReferencedSOPInstanceUID));
        assertEquals(UID.EnhancedCTImageStorage, ref.getString(Tag.ReferencedSOPClassUID));
        assertEquals(7, ref.getInt(Tag.ReferencedFrameNumber, 0));
    }

    @Test
    void withoutAFrameSourceTheTemplateIsReferenced() {
        Attributes ref = build(source(UID.CTImageStorage), request(null, frame(null, null, null)))
                .getNestedDataset(Tag.SourceImageSequence);
        assertEquals("1.2.4.1", ref.getString(Tag.ReferencedSOPInstanceUID));
        assertFalse(ref.contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void lossyHistoryIsKept() {
        Attributes t = source(UID.CTImageStorage);
        t.setString(Tag.LossyImageCompression, VR.CS, "01");
        t.setString(Tag.LossyImageCompressionRatio, VR.DS, "10");
        t.setString(Tag.LossyImageCompressionMethod, VR.CS, "ISO_10918_1");
        Attributes out = build(t, request(null, frame(null, null, null)));
        assertEquals("01", out.getString(Tag.LossyImageCompression));
        assertEquals("10", out.getString(Tag.LossyImageCompressionRatio));
        assertEquals("ISO_10918_1", out.getString(Tag.LossyImageCompressionMethod));
    }

    @Test
    void losslessSourceGetsNoLossyAttribute() {
        assertFalse(build(source(UID.CTImageStorage), request(null, frame(null, null, null)))
                .contains(Tag.LossyImageCompression));
    }

    @Test
    void enhancedSourceGivesAnOrdinarySingleFrameInstance() {
        Attributes t = source(UID.EnhancedCTImageStorage);
        t.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(new Attributes());
        t.newSequence(Tag.PerFrameFunctionalGroupsSequence, 1).add(new Attributes());
        t.setInt(Tag.NumberOfFrames, VR.IS, 3);
        Attributes out = build(t, request(null, frame(null, null, null)));
        assertEquals(UID.CTImageStorage, out.getString(Tag.SOPClassUID));
        assertFalse(out.contains(Tag.SharedFunctionalGroupsSequence));
        assertFalse(out.contains(Tag.PerFrameFunctionalGroupsSequence));
        assertFalse(out.contains(Tag.NumberOfFrames));
    }
}
