/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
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
        when(web.seriesMetadata("1.2.3.4", "1.2.3.4.9")).thenReturn(List.of(meta()));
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
        verify(storage, never()).ingest(any(java.nio.file.Path.class), org.mockito.ArgumentMatchers.anyBoolean());
        verify(storage, never()).resolveFiles(any(), any());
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
