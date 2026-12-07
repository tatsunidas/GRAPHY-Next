/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.importer.ImportService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.media.DicomDirReader;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 書き出しの「キー画像のみ」（{@code Selection.sopUids}）。出力を開いて、入っているインスタンスの
 * SOP Instance UID が指定した集合と一致すること。sopUids を付けなければ従来どおり全件。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:exportkeyit;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
class ExportKeyImagesTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    ExportService exportService;

    private static final String STUDY = "1.2.key.st";
    private static final String SERIES = "1.2.key.se";

    private void seed(int n) throws IOException {
        Path dir = Files.createDirectories(tmp.resolve("src"));
        for (int i = 0; i < n; i++) {
            Attributes ds = DicomPhantomFactory.scImage("KEY-1", STUDY, SERIES, "1.2.key.sop" + i);
            DicomPhantomFactory.writeFile(dir.resolve("f" + i + ".dcm"), ds, UID.ExplicitVRLittleEndian);
        }
        importService.importPaths(List.of(dir.toString()));
    }

    private static Set<String> sopsIn(Path root) throws IOException {
        Set<String> out = new TreeSet<>();
        try (Stream<Path> s = Files.walk(root.resolve("DICOM"))) {
            for (Path p : (Iterable<Path>) s.filter(Files::isRegularFile)::iterator) {
                try (var in = new org.dcm4che3.io.DicomInputStream(p.toFile())) {
                    out.add(in.readDataset().getString(Tag.SOPInstanceUID));
                }
            }
        }
        return out;
    }

    private ExportJobService.Status run(ExportJobService svc, List<ExportService.Selection> sel, Path dest, boolean viewer)
            throws Exception {
        String id = svc.submit(sel, viewer, false, dest.toString()).jobId();
        long end = System.currentTimeMillis() + 60_000;
        while (System.currentTimeMillis() < end) {
            ExportJobService.Status s = svc.get(id);
            if (s.state() == ExportJobService.State.DONE || s.state() == ExportJobService.State.FAILED) {
                return s;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("ジョブが終わりません");
    }

    @Test
    void sopUidsを付けるとその画像だけが出る_付けなければ全件() throws Exception {
        seed(5);
        var keyOnly = List.of(new ExportService.Selection(STUDY, List.of(SERIES), List.of("1.2.key.sop1", "1.2.key.sop3")));
        var all = List.of(new ExportService.Selection(STUDY, List.of(SERIES)));
        assertEquals(2, exportService.countInstances(keyOnly));
        assertEquals(5, exportService.countInstances(all), "対照: sopUids なしは従来どおり");

        Path dest = Files.createDirectories(tmp.resolve("dest"));
        ExportJobService svc = new ExportJobService(exportService);
        ExportJobService.Status st = run(svc, keyOnly, dest, true);
        assertEquals(ExportJobService.State.DONE, st.state(), String.valueOf(st.error()));
        assertEquals(2, st.total());
        Path out = Path.of(st.outputPath());
        assertEquals(Set.of("1.2.key.sop1", "1.2.key.sop3"), sopsIn(out));

        // DICOMDIR のレコードも 2 件（IMAGE レコードを数える）
        int images = 0;
        try (DicomDirReader r = new DicomDirReader(out.resolve("DICOMDIR").toFile())) {
            for (Attributes rec = r.readFirstRootDirectoryRecord(); rec != null; rec = r.readNextDirectoryRecord(rec)) {
                for (Attributes st2 = r.readLowerDirectoryRecord(rec); st2 != null; st2 = r.readNextDirectoryRecord(st2)) {
                    for (Attributes se = r.readLowerDirectoryRecord(st2); se != null; se = r.readNextDirectoryRecord(se)) {
                        for (Attributes im = r.readLowerDirectoryRecord(se); im != null; im = r.readNextDirectoryRecord(im)) {
                            images++;
                        }
                    }
                }
            }
        }
        assertEquals(2, images);
        assertTrue(Files.exists(out.resolve("README.txt")));
    }

    @Test
    void 別シリーズや存在しないSOPだけなら0件_件数は0() throws Exception {
        seed(2);
        var none = List.of(new ExportService.Selection(STUDY, List.of(SERIES), List.of("no.such.sop")));
        assertEquals(0, exportService.countInstances(none), "負例: 該当 SOP が無ければ 0 件");
    }
}
