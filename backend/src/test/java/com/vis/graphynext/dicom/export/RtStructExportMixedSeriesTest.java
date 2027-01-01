/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.importer.ImportService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * CT と MR の 2 シリーズに ROI があるとき、保存した RTSTRUCT の参照が、どれも取り込んだ画像の実物
 * （SOP → SOP クラス・シリーズ）と合うこと。要求は画面が送る JSON の形で渡し、保管庫のファイルを読み直して見る。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:rtssmixed;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@org.springframework.test.context.ActiveProfiles("standalone")
class RtStructExportMixedSeriesTest {

    private static final String STUDY = "1.2.826.0.1.7700.88";
    private static final String CT = STUDY + ".1";
    private static final String MR = STUDY + ".2";
    private static final String FOR = STUDY + ".9";

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    DicomExportController controller;
    @Autowired
    DicomStorageService storage;
    @Autowired
    ObjectMapper mapper;

    private record Image(String sopClass, String series) {
    }

    private final Map<String, Image> truth = new HashMap<>();

    private void image(Path dir, String sopClass, String modality, String series) throws IOException {
        String sop = series + ".0";
        Attributes ds = DicomPhantomFactory.scImage("PID88", STUDY, series, sop);
        ds.setString(Tag.SOPClassUID, VR.UI, sopClass);
        ds.setString(Tag.Modality, VR.CS, modality);
        ds.setString(Tag.FrameOfReferenceUID, VR.UI, FOR);
        DicomPhantomFactory.writeFile(dir.resolve(sop + ".dcm"), ds, UID.ExplicitVRLittleEndian);
        truth.put(sop, new Image(sopClass, series));
    }

    private static String roi(int number, String series) {
        return """
                {"number":%d,"name":"R%d","color":null,"type":"ORGAN","contours":[{"sopInstanceUid":"%s.0",
                 "seriesInstanceUid":"%s","points":[0,0,0,1,0,0,1,1,0],"geometricType":"CLOSED_PLANAR"}]}"""
                .formatted(number, number, series, series);
    }

    @Test
    void everyReferenceMatchesTheImageItPointsTo() throws Exception {
        Path src = Files.createDirectories(tmp.resolve("src"));
        image(src, UID.CTImageStorage, "CT", CT);
        image(src, UID.MRImageStorage, "MR", MR);
        importService.importPaths(List.of(src.toString()));

        String json = """
                {"studyInstanceUid":"%s","seriesInstanceUid":"%s","frameOfReferenceUID":"%s","structureSetLabel":"ROI","rois":[%s,%s]}"""
                .formatted(STUDY, CT, FOR, roi(1, CT), roi(2, MR));
        RtStructExportService.Result result = controller.exportRtStruct(mapper.readValue(json, RtStructExportRequest.class));

        List<Path> files = storage.resolveFiles(STUDY, List.of(result.seriesInstanceUid()));
        assertEquals(1, files.size());
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(files.get(0).toFile())) {
            ds = in.readDataset();
        }

        Map<String, Image> listed = new HashMap<>();
        for (Attributes series : ds.getNestedDataset(Tag.ReferencedFrameOfReferenceSequence)
                .getNestedDataset(Tag.RTReferencedStudySequence).getSequence(Tag.RTReferencedSeriesSequence)) {
            for (Attributes ref : series.getSequence(Tag.ContourImageSequence)) {
                listed.put(ref.getString(Tag.ReferencedSOPInstanceUID),
                        new Image(ref.getString(Tag.ReferencedSOPClassUID), series.getString(Tag.SeriesInstanceUID)));
            }
        }
        assertEquals(truth, listed, "参照シリーズの一覧");

        Map<String, String> contourClasses = new HashMap<>();
        for (Attributes roi : ds.getSequence(Tag.ROIContourSequence)) {
            Attributes ref = roi.getNestedDataset(Tag.ContourSequence).getNestedDataset(Tag.ContourImageSequence);
            contourClasses.put(ref.getString(Tag.ReferencedSOPInstanceUID), ref.getString(Tag.ReferencedSOPClassUID));
        }
        assertEquals(Map.of(CT + ".0", UID.CTImageStorage, MR + ".0", UID.MRImageStorage), contourClasses, "輪郭ごとの参照");
    }
}
