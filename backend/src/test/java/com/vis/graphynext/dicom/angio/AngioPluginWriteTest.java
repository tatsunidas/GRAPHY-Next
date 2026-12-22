/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.angio;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * プラグイン経路（H37 / H38）で作った SR・GSPS が、<b>本体経路と同じ writer を通り、
 * かつ出所が刻まれている</b>ことを見る。
 *
 * <p>ここが崩れると「プラグインが出した SR だけ構造が違う」または
 * 「誰が計算したか分からない DICOM が保管庫に増える」のどちらかになる。
 */
class AngioPluginWriteTest {

    private static final AngioPluginSrRequest.Producer P =
            new AngioPluginSrRequest.Producer("angio-quant", "Angio Quant", "0.1.0");

    private static Attributes template() {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, UID.XRayAngiographicImageStorage);
        ds.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        ds.setString(Tag.PatientID, VR.LO, "P001");
        ds.setInt(Tag.Rows, VR.US, 512);
        ds.setInt(Tag.Columns, VR.US, 512);
        return ds;
    }

    @Test
    void qcaSrKeepsBodyStructureAndGainsProvenance() {
        QcaSrRequest req = new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", 12, "mm",
                "カテーテル 6Fr / 0.208 mm/px", "LAD proximal", null, "densitometric",
                1.47, 3.00, 51.0, 76.0, 6.2, null, null);

        // 本体経路（出所なし）とプラグイン経路（出所あり）を同じ writer で作る。
        Attributes body = QcaSrWriter.build(template(), req).dataset();
        Attributes plugin = QcaSrWriter.build(template(), req).dataset();
        AngioSrProvenance.stamp(plugin, P);

        // 構造は同じ（内容ツリーの項目数が変わらない）。
        assertEquals(body.getSequence(Tag.ContentSequence).size(),
                plugin.getSequence(Tag.ContentSequence).size(), "内容ツリーは同じ");
        assertEquals(body.getString(Tag.SOPClassUID), plugin.getString(Tag.SOPClassUID));

        // 違うのは出所だけ。
        assertEquals("QCA", body.getString(Tag.SeriesDescription));
        assertEquals("[Plugin] QCA", plugin.getString(Tag.SeriesDescription));
        assertNotNull(plugin.getNestedDataset(Tag.ContributingEquipmentSequence));
        assertTrue(body.getSequence(Tag.ContributingEquipmentSequence) == null,
                "本体経路には出所を付けない（付けると『本体が書いた』の意味が薄れる）");
    }

    @Test
    void presentationStateGainsProvenanceAndStaysXaGsps() {
        AngioPresentationRequest ps = new AngioPresentationRequest(
                "1.2.3", "1.2.3.9", "1.2.3.10", List.of(1, 2, 3), "PLUGIN", "desc", "plugin",
                new AngioPresentationRequest.Voi(0.1, 0.5), Boolean.FALSE, 0, Boolean.FALSE,
                new AngioPresentationRequest.Mask(List.of(1), 0.5, -0.25, "AVG_SUB"),
                new AngioPresentationRequest.Calibration(0.21, 0.21, "FIDUCIAL", "6Fr catheter"),
                List.of(), List.of());

        Attributes ds = XaPresentationStateWriter.build(template(), ps, 512, 512).dataset();
        AngioSrProvenance.stamp(ds, P);

        // XA/XRF GSPS（11.5）のままであること——DSA のマスクを保存できるのはこれだけ。
        assertEquals(UID.XAXRFGrayscaleSoftcopyPresentationStateStorage, ds.getString(Tag.SOPClassUID));
        assertTrue(ds.getString(Tag.SeriesDescription).startsWith("[Plugin] "));
        Attributes eq = ds.getNestedDataset(Tag.ContributingEquipmentSequence);
        assertNotNull(eq);
        assertEquals("Angio Quant", eq.getString(Tag.ManufacturerModelName));
    }

    // ───────────────── 病変の一覧（検査と保管） ─────────────────

    private static QcaLesion lesion(int no, boolean primary, double mld, double pds, double pas, double col0,
            double col1, double colMin) {
        return new QcaLesion(no, primary, primary ? "significant" : "reference", "Automatic", false, "mm",
                mld, 4.0, pds, pas, 7.6,
                new QcaLesion.Mark(8.2, col0, 45), new QcaLesion.Mark(15.8, col1, 45),
                new QcaLesion.Mark(12.0, colMin, 45), null, null);
    }

    private static QcaSrRequest qcaWith(List<QcaLesion> lesions) {
        return new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", 12, "mm", "0.2 mm/px", "LAD", null, null,
                2.0, 4.0, 50.0, 75.0, 7.6, lesions, null);
    }

    private static List<QcaLesion> good() {
        return List.of(lesion(1, true, 2.0, 50.0, 75.0, 41, 79, 60), lesion(2, false, 2.8, 30.0, 51.0, 121, 159, 140));
    }

    @SuppressWarnings("unchecked")
    private static ObjectProvider<WebDicomDataService> provider(WebDicomDataService web) {
        ObjectProvider<WebDicomDataService> p = mock(ObjectProvider.class);
        when(p.getIfAvailable()).thenReturn(web);
        return p;
    }

    @Test
    void pluginQcaSrWithLesionsIsStoredWithProvenanceAndLesionList() throws IOException {
        DicomStorageService storage = mock(DicomStorageService.class);
        WebDicomDataService web = mock(WebDicomDataService.class);
        AngioStoreService svc = new AngioStoreService(storage, provider(web));
        svc.createPluginSr(new AngioPluginSrRequest("qca", P, qcaWith(good()), null, null));
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<Attributes>> cap = ArgumentCaptor.forClass(List.class);
        verify(web).storeDatasets(cap.capture());
        Attributes ds = cap.getValue().get(0);
        assertEquals("[Plugin] QCA", ds.getString(Tag.SeriesDescription));
        assertEquals(3, ds.getSequence(Tag.ContentSequence).size());
    }

    @Test
    void pluginQcaSrWithBadLesionsIsRejectedAndNothingIsStored() throws IOException {
        DicomStorageService storage = mock(DicomStorageService.class);
        WebDicomDataService web = mock(WebDicomDataService.class);
        AngioStoreService svc = new AngioStoreService(storage, provider(web));
        List<List<QcaLesion>> bad = List.of(
                // 主病変 0 個
                List.of(lesion(1, false, 2.0, 50.0, 75.0, 41, 79, 60), lesion(2, false, 2.8, 30.0, 51.0, 121, 159, 140)),
                // 主病変 2 個
                List.of(lesion(1, true, 2.0, 50.0, 75.0, 41, 79, 60), lesion(2, true, 2.8, 30.0, 51.0, 121, 159, 140)),
                // 主病変の MLD が QCA の枠と違う
                List.of(lesion(1, true, 2.5, 50.0, 75.0, 41, 79, 60), lesion(2, false, 2.8, 30.0, 51.0, 121, 159, 140)),
                // 番号が連番でない
                List.of(lesion(1, true, 2.0, 50.0, 75.0, 41, 79, 60), lesion(3, false, 2.8, 30.0, 51.0, 121, 159, 140)));
        for (List<QcaLesion> lesions : bad) {
            assertThrows(IllegalArgumentException.class,
                    () -> svc.createPluginSr(new AngioPluginSrRequest("qca", P, qcaWith(lesions), null, null)));
            assertThrows(IllegalArgumentException.class, () -> svc.createQcaSr(qcaWith(lesions)));
        }
        verify(web, never()).storeDatasets(any());
        verify(storage, never()).ingest(any(Path.class), anyBoolean());
    }

    @Test
    void lesionsSurviveJsonToRecordPath() throws Exception {
        String json = """
                {"kind":"qca","producer":{"id":"angio-quant","name":"Angio Quant","version":"0.1.0"},
                 "qca":{"studyInstanceUid":"1.2.3","seriesInstanceUid":"1.2.3.9","sopInstanceUid":"1.2.3.10",
                  "frameNumber":12,"unit":"mm","mld":2.0,"rvd":4.0,"percentDiameterStenosis":50.0,
                  "percentAreaStenosis":75.0,"lesionLength":7.6,
                  "lesionDetection":{"alpha":0.5,"threshold":0.3,"n":3,"dist":1.0,"removedByUser":0},
                  "lesions":[{"number":1,"primary":true,"significance":"significant","origin":"Automatic",
                   "touchesEnd":false,"unit":"mm","mld":2.0,"rvd":4.0,"pds":50.0,"pas":75.0,"lesionLength":7.6,
                   "proximal":{"position":8.2,"column":41,"row":45},"distal":{"position":15.8,"column":79,"row":45},
                   "minimum":{"position":12.0,"column":60,"row":45},"minimumSource":null,"manualCorrection":null}]}}
                """;
        AngioPluginSrRequest req = new com.fasterxml.jackson.databind.ObjectMapper()
                .readValue(json, AngioPluginSrRequest.class);
        assertEquals(1, req.qca().lesions().size());
        assertEquals(60.0, req.qca().lesions().get(0).minimum().column());
        assertEquals(3, req.qca().lesionDetection().n());
        QcaSrWriter.validateLesions(req.qca());
        // lesions の無い JSON（古い呼び出し側）も読める。
        AngioPluginSrRequest old = new com.fasterxml.jackson.databind.ObjectMapper().readValue(
                "{\"kind\":\"qca\",\"producer\":{\"id\":\"x\"},\"qca\":{\"sopInstanceUid\":\"1.2.3.10\","
                        + "\"unit\":\"mm\",\"mld\":2.0,\"rvd\":4.0,\"percentDiameterStenosis\":50.0,"
                        + "\"percentAreaStenosis\":75.0,\"lesionLength\":7.6}}",
                AngioPluginSrRequest.class);
        assertTrue(old.qca().lesions() == null);
    }
}
