/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.MeasurementReportService.Predecessor;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 改訂版 SR: 前版は変えず、新しい SOP インスタンスとして前版に繋ぐ。検証フラグは常に UNVERIFIED。 */
class MeasurementReportRevisionTest {

    private static final String STUDY = "1.2.3.4";
    private static final String PRED_SOP = "1.2.3.4.7.1";
    private static final String PRED_SERIES = "1.2.3.4.7";
    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);

    private final MeasurementReportService service = new MeasurementReportService(null);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "P");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Revision");
        t.setString(Tag.StudyInstanceUID, VR.UI, STUDY);
        return t;
    }

    private static MeasurementReportRequest request(double mean) {
        return new MeasurementReportRequest(STUDY, "r", "r", null,
                List.of(new MeasurementGroup("L1", null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                        List.of(new Measurement("meanValue", mean, "HU")))), null, null);
    }

    private Attributes build(double mean, Predecessor pred) {
        MeasurementReportRequest req = request(mean);
        return service.build(template(), req, NOW, SrTestRefs.singleFrameCt(req), pred);
    }

    private static final Predecessor PRED =
            new Predecessor(STUDY, PRED_SERIES, UID.ComprehensiveSRStorage, PRED_SOP);

    @Test
    void 改訂版は新しい_SOP_UID_で前版を_Predecessor_で指す() {
        Attributes original = build(10.0, null);
        Attributes revised = build(12.5, PRED);
        assertFalse(original.contains(Tag.PredecessorDocumentsSequence), "通常の SR には前版が無い");
        assertNotEquals(PRED_SOP, revised.getString(Tag.SOPInstanceUID));
        assertNotEquals(original.getString(Tag.SOPInstanceUID), revised.getString(Tag.SOPInstanceUID));

        Attributes p = revised.getSequence(Tag.PredecessorDocumentsSequence).get(0);
        assertEquals(STUDY, p.getString(Tag.StudyInstanceUID));
        Attributes series = p.getSequence(Tag.ReferencedSeriesSequence).get(0);
        assertEquals(PRED_SERIES, series.getString(Tag.SeriesInstanceUID));
        Attributes sop = series.getSequence(Tag.ReferencedSOPSequence).get(0);
        assertEquals(UID.ComprehensiveSRStorage, sop.getString(Tag.ReferencedSOPClassUID));
        assertEquals(PRED_SOP, sop.getString(Tag.ReferencedSOPInstanceUID));
    }

    @Test
    void 改訂版は常に_UNVERIFIED_で_VERIFIED_にならない() {
        assertEquals("UNVERIFIED", build(12.5, PRED).getString(Tag.VerificationFlag));
        assertFalse(build(12.5, PRED).contains(Tag.VerifyingObserverSequence));
    }

    @Test
    void 読む側は前版の参照を返し_通常の_SR_では空() {
        var doc = SrContentReader.read(build(12.5, PRED));
        assertEquals(1, doc.header().predecessors().size());
        var p = doc.header().predecessors().get(0);
        assertEquals(PRED_SOP, p.sopInstanceUid());
        assertEquals(PRED_SERIES, p.seriesInstanceUid());
        assertEquals(STUDY, p.studyInstanceUid());
        assertEquals(UID.ComprehensiveSRStorage, p.sopClassUid());
        assertTrue(SrContentReader.read(build(10.0, null)).header().predecessors().isEmpty());
    }

    @Test
    void 値だけが差し替わり_追跡_UID_は引き継がれる_既定は前版と同じ構造() {
        // 追跡 UID を明示して、前版と改訂版で同じ病変に同じ UID が付くことを確かめる。
        MeasurementReportRequest a = new MeasurementReportRequest(STUDY, "r", "r", null,
                List.of(new MeasurementGroup("L1", "1.2.3.9.9", null, "1.2.3.4.9", "1.2.3.4.9.1",
                        List.of(new Measurement("meanValue", 10.0, "HU")))), null, null);
        MeasurementReportRequest b = new MeasurementReportRequest(STUDY, "r", "r", null,
                List.of(new MeasurementGroup("L1", "1.2.3.9.9", null, "1.2.3.4.9", "1.2.3.4.9.1",
                        List.of(new Measurement("meanValue", 12.5, "HU")))), null, null);
        String s1 = SrContentReader.read(service.build(template(), a, NOW, SrTestRefs.singleFrameCt(a), null)).root().toString();
        String s2 = SrContentReader.read(service.build(template(), b, NOW, SrTestRefs.singleFrameCt(b), PRED)).root().toString();
        assertTrue(s1.contains("1.2.3.9.9") && s2.contains("1.2.3.9.9"));
        assertTrue(s2.contains("12.50") && !s2.contains("10.00"));
    }

    // ---- 前版の探索 ----

    private static DicomStorageService storageWith(String sop, String sopClass, String series) {
        DicomStorageService storage = mock(DicomStorageService.class);
        DicomInstance inst = new DicomInstance(sop);
        inst.setSopClassUid(sopClass);
        inst.setSeriesInstanceUid(series);
        when(storage.findMatches(null, STUDY, null, sop)).thenReturn(List.of(inst));
        when(storage.findMatches(null, STUDY, null, "9.9.9")).thenReturn(List.of());
        return storage;
    }

    @Test
    void 前版は同じ検査の_SR_から引く() {
        MeasurementReportService svc = new MeasurementReportService(
                storageWith(PRED_SOP, UID.ComprehensiveSRStorage, PRED_SERIES));
        Predecessor p = svc.localPredecessor(STUDY, PRED_SOP);
        assertEquals(PRED, p);
    }

    @Test
    void 負例_前版が無い_または_SR_でないときは断る() {
        MeasurementReportService svc = new MeasurementReportService(
                storageWith(PRED_SOP, UID.CTImageStorage, PRED_SERIES));
        assertThrows(IllegalArgumentException.class, () -> svc.localPredecessor(STUDY, "9.9.9"), "検査に無い");
        assertThrows(IllegalArgumentException.class, () -> svc.localPredecessor(STUDY, PRED_SOP), "画像は前版にできない");
        assertThrows(IllegalArgumentException.class, () -> svc.localPredecessor("1.2.3.99", PRED_SOP), "別の検査");
    }

    @Test
    void 負例_前版の_UID_が空なら_revise_は断る() {
        MeasurementReportService svc = new MeasurementReportService(null);
        for (String bad : new String[] {null, "", " "}) {
            assertThrows(IllegalArgumentException.class, () -> svc.revise(bad, null, request(1.0)));
        }
    }
}
