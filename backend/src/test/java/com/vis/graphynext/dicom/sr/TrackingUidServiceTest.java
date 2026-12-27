/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.export.SegExportRequest;
import com.vis.graphynext.dicom.export.SegExportService;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.tracking.TrackingIdentityRepository;
import com.vis.graphynext.dicom.tracking.TrackingUidService;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.SrContentReader.Node;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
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
 * 追跡 UID: 同じ検査・出所・追跡 ID なら、SR と SEG を何度書き出しても同じ値。出所や検査が違えば別の値。
 * 記録はデータベースに残るので、サービスを作り直しても（アプリを再起動しても）同じ値になる。
 */
@DataJpaTest(properties = {"spring.jpa.hibernate.ddl-auto=create-drop"})
@org.springframework.transaction.annotation.Transactional(propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
class TrackingUidServiceTest {

    private static final String STUDY = "1.2.3.4";
    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);

    @Autowired
    TrackingIdentityRepository repo;

    @TempDir
    Path dir;

    @org.junit.jupiter.api.BeforeEach
    void clean() {
        repo.deleteAll(); // このクラスは各テストを同じ DB で走らせる。前のテストの行を持ち越さない
    }

    // ---- サービス単体 ----

    @Test
    void 同じ組なら同じ値_追跡_ID_検査_出所のどれかが違えば別の値() {
        TrackingUidService s = new TrackingUidService(repo);
        String a = s.resolve(STUDY, "core", "L1", null);
        assertEquals(a, s.resolve(STUDY, "core", "L1", null));
        assertEquals(a, s.resolve(STUDY, null, "L1", null), "出所の省略は core");
        assertEquals(a, s.resolve(STUDY, " ", "L1", null), "空の出所も core");
        assertNotEquals(a, s.resolve(STUDY, "core", "L2", null), "追跡 ID が違う");
        assertNotEquals(a, s.resolve("1.2.3.5", "core", "L1", null), "検査が違う");
        assertNotEquals(a, s.resolve(STUDY, "plugin-x", "L1", null), "出所が違う");
        assertTrue(a.matches("[0-9.]+") && a.length() <= 64);
    }

    @Test
    void サービスを作り直しても同じ値_記録はメモリでなく表にある() {
        String a = new TrackingUidService(repo).resolve(STUDY, "core", "L1", null);
        assertEquals(a, new TrackingUidService(repo).resolve(STUDY, "core", "L1", null));
        assertEquals(1, repo.count());
    }

    @Test
    void 明示された値は使い_記録が無ければ記録し_記録があれば書き換えない() {
        TrackingUidService s = new TrackingUidService(repo);
        assertEquals("1.9.9", s.resolve(STUDY, "core", "E1", "1.9.9"));
        assertEquals("1.9.9", s.resolve(STUDY, "core", "E1", null), "明示した値が記録されている");
        assertEquals("1.8.8", s.resolve(STUDY, "core", "E1", "1.8.8"), "別の明示値はその 1 回だけ使う");
        assertEquals("1.9.9", s.resolve(STUDY, "core", "E1", null), "記録は書き換わらない");
    }

    @Test
    void 同時に採番しても_全員が同じ値になり_行は1つだけ() throws Exception {
        TrackingUidService s = new TrackingUidService(repo);
        var pool = Executors.newFixedThreadPool(8);
        try {
            Set<String> got = new CopyOnWriteArraySet<>();
            List<Future<?>> fs = new ArrayList<>();
            for (int i = 0; i < 16; i++) {
                fs.add(pool.submit(() -> got.add(s.resolve(STUDY, "core", "RACE", null))));
            }
            for (Future<?> f : fs) {
                f.get();
            }
            assertEquals(1, got.size(), got.toString());
            assertEquals(1, repo.findAll().stream().filter(t -> t.getTrackingUid().equals(got.iterator().next())).count());
        } finally {
            pool.shutdownNow();
        }
    }

    // ---- SR と SEG ----

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "P");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Tracking");
        t.setString(Tag.StudyInstanceUID, VR.UI, STUDY);
        return t;
    }

    private static String srTrackingUid(Attributes sr, String trackingId) {
        List<Node> out = new ArrayList<>();
        collect(SrContentReader.read(sr).root(), out);
        // 追跡 ID（TEXT）の次の UIDREF（追跡 UID）を、測定グループの並びから拾う。
        String uid = null;
        boolean seen = false;
        for (Node n : out) {
            if ("TEXT".equals(n.valueType()) && trackingId.equals(n.text())) {
                seen = true;
            } else if (seen && "UIDREF".equals(n.valueType())) {
                uid = n.uid();
                break;
            }
        }
        return uid;
    }

    private static void collect(Node n, List<Node> out) {
        out.add(n);
        for (Node c : n.children()) {
            collect(c, out);
        }
    }

    private Attributes buildSr(TrackingUidService tracking, String study, String producerId, String trackingId) {
        MeasurementReportService svc = new MeasurementReportService(null, null, tracking);
        MeasurementReportRequest.Producer p = producerId == null ? null
                : new MeasurementReportRequest.Producer(producerId, producerId, "1");
        MeasurementReportRequest req = new MeasurementReportRequest(study, "t", "t", null,
                List.of(new MeasurementGroup(trackingId, null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                        List.of(new Measurement("meanValue", 1.0, "HU")))), null, p);
        return svc.build(template(), req, NOW, SrTestRefs.singleFrameCt(req));
    }

    private Attributes exportSeg(TrackingUidService tracking, String study, String producerId, String trackingId,
                                 boolean viaLabelPlanes, String file) throws Exception {
        Attributes src = new Attributes();
        src.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        src.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.9");
        src.setString(Tag.PatientID, VR.LO, "P");
        src.setString(Tag.StudyInstanceUID, VR.UI, study);
        Path header = dir.resolve("src-" + file + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(header.toFile())) {
            out.writeDataset(src.createFileMetaInformation(UID.ExplicitVRLittleEndian), src);
        }
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(header));
        Path stored = dir.resolve(file + ".dcm");
        doAnswer(inv -> {
            Files.copy((Path) inv.getArgument(0), stored);
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> web = mock(ObjectProvider.class);
        SegExportRequest.Producer prod = producerId == null ? null : new SegExportRequest.Producer(producerId, producerId, "1");
        SegExportRequest req;
        if (viaLabelPlanes) {
            var lp = new SegExportRequest.LabelPlanes(1,
                    List.of(new SegExportRequest.Label(1, "a", null, null, trackingId, null)),
                    List.of(new SegExportRequest.Plane("1.2.3.9", new double[] {0, 0, 0},
                            Base64.getEncoder().encodeToString(new byte[] {1, 0, 0, 0, 0, 0}))));
            req = new SegExportRequest(study, "1.2.3.4", 2, 3, new double[] {1, 0, 0, 0, 1, 0},
                    new double[] {0.5, 0.5}, 2.0, null, "m", List.of(), prod, lp);
        } else {
            var frame = new SegExportRequest.Frame("1.2.3.9", new double[] {0, 0, 0},
                    Base64.getEncoder().encodeToString(new byte[] {1, 0, 0, 0, 0, 0}));
            req = new SegExportRequest(study, "1.2.3.4", 2, 3, new double[] {1, 0, 0, 0, 1, 0},
                    new double[] {0.5, 0.5}, 2.0, null, "m",
                    List.of(new SegExportRequest.Segment(1, "a", null, null, List.of(frame), trackingId, null)), prod);
        }
        new SegExportService(storage, web, tracking).export(req);
        try (DicomInputStream in = new DicomInputStream(stored.toFile())) {
            return in.readDataset();
        }
    }

    private static Attributes segment(Attributes seg) {
        return seg.getSequence(Tag.SegmentSequence).get(0);
    }

    @Test
    void SR_と_SEG_は同じ追跡_ID_なら同じ追跡_UID_を何度書いても保つ() throws Exception {
        TrackingUidService t = new TrackingUidService(repo);
        String sr1 = srTrackingUid(buildSr(t, STUDY, null, "L1"), "L1");
        assertTrue(sr1 != null && sr1.startsWith("2.25."), String.valueOf(sr1));
        Attributes seg = segment(exportSeg(t, STUDY, null, "L1", false, "a"));
        assertEquals("L1", seg.getString(Tag.TrackingID));
        assertEquals(sr1, seg.getString(Tag.TrackingUID), "SEG は SR と同じ追跡 UID");
        // もう一度（作り直したサービスで）書き出しても同じ。
        TrackingUidService t2 = new TrackingUidService(repo);
        assertEquals(sr1, srTrackingUid(buildSr(t2, STUDY, null, "L1"), "L1"));
        assertEquals(sr1, segment(exportSeg(t2, STUDY, null, "L1", true, "b")).getString(Tag.TrackingUID),
                "ラベル平面の経路でも同じ");
    }

    @Test
    void SEG_は共通の名乗りを書き_元の装置の名乗りを持たない() throws Exception {
        Attributes seg = exportSeg(new TrackingUidService(repo), STUDY, null, "L1", false, "id");
        assertEquals("Visionary Imaging Services, Inc.", seg.getString(Tag.Manufacturer));
        assertEquals("GRAPHY-Next", seg.getString(Tag.ManufacturerModelName));
        assertFalse(seg.getString(Tag.SoftwareVersions, "").isBlank());
        assertEquals("GRAPHY-NEXT", seg.getString(Tag.DeviceSerialNumber)); // Enhanced の Type 1
    }

    @Test
    void SR_も共通の名乗りを書く() {
        Attributes sr = buildSr(new TrackingUidService(repo), STUDY, null, "L1");
        assertEquals("Visionary Imaging Services, Inc.", sr.getString(Tag.Manufacturer));
        assertEquals("GRAPHY-Next", sr.getString(Tag.ManufacturerModelName));
        assertFalse(sr.getString(Tag.SoftwareVersions, "").isBlank());
        assertFalse(sr.contains(Tag.DeviceSerialNumber));
    }

    @Test
    void 負例_出所や検査が違えば別の追跡_UID() throws Exception {
        TrackingUidService t = new TrackingUidService(repo);
        String core = srTrackingUid(buildSr(t, STUDY, null, "L1"), "L1");
        String plug = srTrackingUid(buildSr(t, STUDY, "plugin-x", "L1"), "L1");
        String other = srTrackingUid(buildSr(t, "1.2.3.5", null, "L1"), "L1");
        assertEquals(3, Set.of(core, plug, other).size(), core + " " + plug + " " + other);
        assertEquals(plug, segment(exportSeg(t, STUDY, "plugin-x", "L1", false, "c")).getString(Tag.TrackingUID));
        assertNotEquals(core, segment(exportSeg(t, STUDY, "plugin-x", "L1", false, "d")).getString(Tag.TrackingUID));
    }

    @Test
    void 追跡_ID_が無いセグメントには追跡_ID_も_UID_も書かない() throws Exception {
        Attributes seg = segment(exportSeg(new TrackingUidService(repo), STUDY, null, null, false, "e"));
        assertFalse(seg.contains(Tag.TrackingID));
        assertFalse(seg.contains(Tag.TrackingUID));
    }

    @Test
    void 負例_64_文字を超える追跡_ID_は断る() {
        String longId = "x".repeat(65);
        assertThrows(IllegalArgumentException.class,
                () -> exportSeg(new TrackingUidService(repo), STUDY, null, longId, false, "f"));
    }
}
