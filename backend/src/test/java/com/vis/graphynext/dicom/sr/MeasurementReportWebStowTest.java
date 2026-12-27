/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Finding;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Producer;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import java.util.List;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;

/** web では保管庫に画像が無い。SR は PACS から雛形を取り、STOW-RS で書く（保管庫へは入れない）。 */
class MeasurementReportWebStowTest {

    @SuppressWarnings("unchecked")
    private static ObjectProvider<WebDicomDataService> provider(WebDicomDataService web) {
        ObjectProvider<WebDicomDataService> p = mock(ObjectProvider.class);
        when(p.getIfAvailable()).thenReturn(web);
        return p;
    }

    private static MeasurementReportRequest request() {
        return new MeasurementReportRequest("1.2.3.4", "RECIST 1.1", "report", "Op^Erator",
                List.of(new MeasurementGroup("1", null, "Target lesion", "1.2.3.4.9", "1.2.3.4.9.1",
                        List.of(new Measurement("longAxis", 12.0, "mm")))),
                List.<Finding>of(), new Producer("p", "P", "0.1"));
    }

    private static Attributes seriesLevel(String uid) {
        Attributes a = new Attributes();
        a.setString(Tag.SeriesInstanceUID, VR.UI, uid);
        return a;
    }

    /** 参照される画像（Enhanced MR・5 フレーム）のメタデータ。WADO-RS /metadata が返す形。 */
    private static Attributes referencedInstance() {
        Attributes a = new Attributes();
        a.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4.9.1");
        a.setString(Tag.SOPClassUID, VR.UI, org.dcm4che3.data.UID.EnhancedMRImageStorage);
        a.setInt(Tag.NumberOfFrames, VR.IS, 5);
        return a;
    }

    private static Attributes meta() {
        Attributes t = new Attributes();
        t.setString(Tag.PatientID, VR.LO, "WEB-PAT");
        t.setString(Tag.PatientName, VR.PN, "Web^Patient");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        t.setString(Tag.Modality, VR.CS, "CT");
        return t;
    }

    @Test
    void webでは_PACSの雛形でSRを作りSTOWで書く_保管庫へは入れない() throws Exception {
        WebDicomDataService web = mock(WebDicomDataService.class);
        when(web.searchSeries(any(), any())).thenReturn(List.of(seriesLevel("1.2.3.4.9")));
        when(web.seriesMetadata("1.2.3.4", "1.2.3.4.9")).thenReturn(List.of(meta(), referencedInstance()));
        DicomStorageService storage = mock(DicomStorageService.class);

        MeasurementReportService.Result r = new MeasurementReportService(storage, provider(web)).create(request());

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<Attributes>> cap = ArgumentCaptor.forClass(List.class);
        verify(web).storeDatasets(cap.capture());
        assertEquals(1, cap.getValue().size());
        Attributes sr = cap.getValue().get(0);
        assertEquals("WEB-PAT", sr.getString(Tag.PatientID));
        assertEquals("1.2.3.4", sr.getString(Tag.StudyInstanceUID));
        assertEquals(r.sopInstanceUid(), sr.getString(Tag.SOPInstanceUID));
        // 参照は PACS から引いた実際の SOP クラス（Secondary Capture 固定ではない）。
        assertEquals(org.dcm4che3.data.UID.EnhancedMRImageStorage,
                sr.getNestedDataset(Tag.CurrentRequestedProcedureEvidenceSequence)
                        .getNestedDataset(Tag.ReferencedSeriesSequence)
                        .getNestedDataset(Tag.ReferencedSOPSequence)
                        .getString(Tag.ReferencedSOPClassUID));
        verify(storage, never()).ingest(any(java.nio.file.Path.class), org.mockito.ArgumentMatchers.anyBoolean());
        verify(storage, never()).resolveFiles(any(), any());
    }

    @Test
    void 負例_webで参照する画像を_PACSから引けなければ_STOWせず断る() {
        WebDicomDataService web = mock(WebDicomDataService.class);
        when(web.searchSeries(any(), any())).thenReturn(List.of(seriesLevel("1.2.3.4.9")));
        when(web.seriesMetadata("1.2.3.4", "1.2.3.4.9")).thenReturn(List.of(meta())); // 参照先が無い
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> new MeasurementReportService(mock(DicomStorageService.class), provider(web)).create(request()));
        assertTrue(e.getMessage().contains("1.2.3.4.9.1"));
        verify(web, never()).storeDatasets(anyList());
    }

    @Test
    void 負例_webで参照する画像のシリーズ_UID_が無ければ断る() {
        WebDicomDataService web = mock(WebDicomDataService.class);
        when(web.searchSeries(any(), any())).thenReturn(List.of(seriesLevel("1.2.3.4.9")));
        when(web.seriesMetadata("1.2.3.4", "1.2.3.4.9")).thenReturn(List.of(meta(), referencedInstance()));
        MeasurementReportRequest noSeries = new MeasurementReportRequest("1.2.3.4", "x", "x", null,
                List.of(new MeasurementGroup("1", null, null, null, "1.2.3.4.9.1",
                        List.of(new Measurement("longAxis", 12.0, "mm")))), List.<Finding>of(), null);
        assertThrows(IllegalArgumentException.class,
                () -> new MeasurementReportService(mock(DicomStorageService.class), provider(web)).create(noSeries));
        verify(web, never()).storeDatasets(anyList());
    }

    @Test
    void webでスタディが見つからなければ_STOWせず失敗する() {
        WebDicomDataService web = mock(WebDicomDataService.class);
        when(web.searchSeries(any(), any())).thenReturn(List.of());
        assertThrows(IllegalArgumentException.class,
                () -> new MeasurementReportService(mock(DicomStorageService.class), provider(web)).create(request()));
        verify(web, never()).storeDatasets(anyList());
    }
}
