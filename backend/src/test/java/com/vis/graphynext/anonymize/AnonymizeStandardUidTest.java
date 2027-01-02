/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.importer.ImportService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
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
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

/**
 * 匿名化で、DICOM が定めた UID（SOP クラスなど。{@code 1.2.840.10008.*}）は変えず、個体の UID だけを付け替えること。
 * 取り込んだ検査を匿名化してファイルへ書き出し、そのファイルを読み直して見る。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:anonstduid;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@org.springframework.test.context.ActiveProfiles("standalone")
class AnonymizeStandardUidTest {

    private static final String STUDY = "1.2.826.0.1.7700.77";
    private static final String IMAGE = STUDY + ".1.0";

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    AnonymizeController controller;

    private static Attributes ref(String sopClass, String sop) {
        Attributes r = new Attributes();
        r.setString(Tag.ReferencedSOPClassUID, VR.UI, sopClass);
        r.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
        return r;
    }

    @Test
    void referencedSopClassesSurviveAndReferencesStillResolve() throws Exception {
        Path src = Files.createDirectories(tmp.resolve("src"));
        Attributes image = DicomPhantomFactory.scImage("PID77", STUDY, STUDY + ".1", IMAGE);
        DicomPhantomFactory.writeFile(src.resolve("image.dcm"), image, UID.ExplicitVRLittleEndian);

        Attributes derived = DicomPhantomFactory.scImage("PID77", STUDY, STUDY + ".2", STUDY + ".2.0");
        derived.newSequence(Tag.ReferencedImageSequence, 1).add(ref(UID.SecondaryCaptureImageStorage, IMAGE));
        Attributes series = new Attributes();
        series.setString(Tag.SeriesInstanceUID, VR.UI, STUDY + ".1");
        series.newSequence(Tag.ReferencedInstanceSequence, 1).add(ref(UID.SecondaryCaptureImageStorage, IMAGE));
        derived.newSequence(Tag.ReferencedSeriesSequence, 1).add(series);
        DicomPhantomFactory.writeFile(src.resolve("derived.dcm"), derived, UID.ExplicitVRLittleEndian);
        importService.importPaths(List.of(src.toString()));

        Path dest = tmp.resolve("out");
        controller.copy(new AnonymizeController.AnonRequest(List.of(STUDY), List.of(), "ANON", "ANON", null, null, null,
                false, dest.toString()));

        Map<String, Attributes> bySop = new HashMap<>();
        for (Path f : dicomFiles(dest)) {
            try (DicomInputStream in = new DicomInputStream(f.toFile())) {
                Attributes ds = in.readDataset();
                bySop.put(ds.getString(Tag.SOPInstanceUID), ds);
            }
        }
        assertEquals(2, bySop.size());
        Attributes outDerived = bySop.values().stream().filter(d -> d.contains(Tag.ReferencedImageSequence))
                .findFirst().orElseThrow();

        Attributes imageRef = outDerived.getNestedDataset(Tag.ReferencedImageSequence);
        assertEquals(UID.SecondaryCaptureImageStorage, imageRef.getString(Tag.ReferencedSOPClassUID));
        assertEquals(UID.SecondaryCaptureImageStorage, outDerived.getNestedDataset(Tag.ReferencedSeriesSequence)
                .getNestedDataset(Tag.ReferencedInstanceSequence).getString(Tag.ReferencedSOPClassUID));

        // 個体の UID は付け替わり、参照先は匿名化後の画像を指したまま
        String newImage = imageRef.getString(Tag.ReferencedSOPInstanceUID);
        assertNotEquals(IMAGE, newImage);
        assertNotNull(bySop.get(newImage), "参照先の画像が出力にある");
        for (Attributes ds : bySop.values()) {
            for (String uid : uidsOf(ds)) {
                assertEquals(false, uid.startsWith(STUDY), "元の個体の UID が残っている: " + uid);
            }
        }
    }

    private static List<String> uidsOf(Attributes ds) {
        List<String> out = new ArrayList<>();
        for (int tag : ds.tags()) {
            if (ds.getVR(tag) == VR.UI && ds.getString(tag) != null) {
                out.addAll(List.of(ds.getStrings(tag)));
            } else if (ds.getVR(tag) == VR.SQ) {
                Sequence sq = ds.getSequence(tag);
                if (sq != null) {
                    sq.forEach(item -> out.addAll(uidsOf(item)));
                }
            }
        }
        return out;
    }

    private static List<Path> dicomFiles(Path root) throws IOException {
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(p -> p.toString().endsWith(".dcm")).toList();
        }
    }
}
