/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.dicom.DicomPhantomFactory;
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
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.server.ResponseStatusException;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:anonfolderjob;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@org.springframework.test.context.ActiveProfiles("standalone")
class AnonymizeFolderJobTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    AnonymizeFolderJobController controller;
    @Autowired
    AnonymizeFolderJobService jobs;
    @Autowired
    AnonymizeController syncController;
    @Autowired
    AnonymizeService service;
    @Autowired
    com.vis.graphynext.dicom.store.DicomInstanceRepository repo;

    /** 元データにだけ実在する、消えるべき値。 */
    private static final String[] SECRETS = {"SECRETNAME", "SECRETPID", "20240315", "19700101", "SECRETHOSP"};

    /** 2 患者・各 1 検査・2 シリーズ・計 (a+b) 枚。 */
    private List<String> seed(String tag, int a, int b) throws IOException {
        Path dir = Files.createDirectories(tmp.resolve("src-" + tag));
        String s1 = "1.2.826.0.1.7700." + tag + ".1";
        String s2 = "1.2.826.0.1.7700." + tag + ".2";
        write(dir, "A" + tag, s1, s1 + ".1", a, 0);
        write(dir, "B" + tag, s2, s2 + ".1", b, 0);
        importService.importPaths(List.of(dir.toString()));
        return List.of(s1, s2);
    }

    private static void write(Path dir, String pid, String study, String series, int n, int from) throws IOException {
        for (int i = from; i < from + n; i++) {
            Attributes ds = DicomPhantomFactory.scImage("SECRETPID" + pid, study, series, series + "." + i);
            ds.setString(Tag.PatientName, VR.PN, "SECRETNAME^" + pid);
            ds.setString(Tag.PatientBirthDate, VR.DA, "19700101");
            ds.setString(Tag.StudyDate, VR.DA, "20240315");
            ds.setString(Tag.InstitutionName, VR.LO, "SECRETHOSP");
            DicomPhantomFactory.writeFile(dir.resolve(series + "." + i + ".dcm"), ds, UID.ExplicitVRLittleEndian);
        }
    }

    private AnonymizeFolderJobController.JobRequest req(List<String> uids, boolean zip, Path dest) {
        return new AnonymizeFolderJobController.JobRequest(uids, List.of(), "ANON", "ANON", zip, dest.toString());
    }

    private AnonymizeFolderJobService.Status submitOk(List<String> uids, boolean zip, Path dest) {
        ResponseEntity<Object> r = controller.submit(req(uids, zip, dest));
        assertEquals(200, r.getStatusCode().value());
        return (AnonymizeFolderJobService.Status) r.getBody();
    }

    private AnonymizeFolderJobService.Status finish(String id) throws InterruptedException {
        AnonymizeFolderJobService.Status s = jobs.get(id);
        for (int i = 0; i < 400 && (s.state() == AnonymizeFolderJobService.State.QUEUED
                || s.state() == AnonymizeFolderJobService.State.RUNNING); i++) {
            Thread.sleep(50);
            s = jobs.get(id);
        }
        return s;
    }

    private static List<Path> files(Path root) throws IOException {
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(Files::isRegularFile).sorted().toList();
        }
    }

    private static boolean containsBytes(byte[] hay, String needle) {
        return new String(hay, StandardCharsets.ISO_8859_1).contains(needle);
    }

    private static Attributes read(byte[] b) throws IOException {
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(b))) {
            return in.readDataset();
        }
    }

    @Test
    void folderOutputIsAnonymizedAndMatchesSyncCopy() throws Exception {
        List<String> uids = seed("p1", 3, 4);

        // 先に、元データに消えるべき値が実在することを確かめる（0 件の検査が空振りしないように）
        List<Path> originals = files(tmp.resolve("store"));
        assertTrue(originals.size() >= 7);
        for (String secret : SECRETS) {
            assertTrue(originals.stream().anyMatch(p -> {
                try {
                    return containsBytes(Files.readAllBytes(p), secret);
                } catch (IOException e) {
                    throw new RuntimeException(e);
                }
            }), "元データに実在しない: " + secret);
        }

        Path dest = Files.createDirectories(tmp.resolve("out-p1"));
        AnonymizeFolderJobService.Status st = submitOk(uids, false, dest);
        long lastProcessed = -1;
        AnonymizeFolderJobService.Status s = st;
        while (s.state() == AnonymizeFolderJobService.State.QUEUED || s.state() == AnonymizeFolderJobService.State.RUNNING) {
            assertTrue(s.processed() >= lastProcessed, "進捗が戻った");
            lastProcessed = s.processed();
            Thread.sleep(5);
            s = jobs.get(st.jobId());
        }
        assertEquals(AnonymizeFolderJobService.State.DONE, s.state(), s.error());
        assertEquals(7, s.processed());
        assertEquals(7, s.total());
        assertEquals(0, s.skipped());
        Path out = Path.of(s.outputPath());
        assertEquals(dest, out.getParent());
        assertTrue(out.getFileName().toString().startsWith("anonymized_"));
        List<Path> outs = files(out);
        assertEquals(7, outs.size());

        for (Path f : outs) {
            byte[] b = Files.readAllBytes(f);
            for (String secret : SECRETS) {
                assertFalse(containsBytes(b, secret), f + " に残っている: " + secret);
            }
            Attributes a = read(b);
            assertTrue(a.getString(Tag.PatientName).startsWith("ANON"), a.getString(Tag.PatientName));
            assertTrue(a.getString(Tag.PatientID).startsWith("ANON"), a.getString(Tag.PatientID));
            // Study/Series/SOP.dcm の配置（UID は新しくなる）
            assertEquals(a.getString(Tag.SOPInstanceUID) + ".dcm", f.getFileName().toString());
            assertEquals(a.getString(Tag.SeriesInstanceUID), f.getParent().getFileName().toString());
            assertEquals(a.getString(Tag.StudyInstanceUID), f.getParent().getParent().getFileName().toString());
            assertFalse(uids.contains(a.getString(Tag.StudyInstanceUID)));
        }

        // 回帰: 同じ入力・同じオプションの同期 /copy と、件数・主要タグが一致する
        Path copyDest = tmp.resolve("copy-p1");
        syncController.copy(new AnonymizeController.AnonRequest(uids, List.of(), "ANON", "ANON", null, null, null, false,
                copyDest.toString()));
        assertEquals(signature(files(copyDest)), signature(outs));
    }

    private static List<String> signature(List<Path> fs) throws IOException {
        List<String> sig = new ArrayList<>();
        for (Path f : fs) {
            Attributes a = read(Files.readAllBytes(f));
            sig.add(String.join("|", a.getString(Tag.PatientName), a.getString(Tag.PatientID),
                    String.valueOf(a.getString(Tag.Modality)), String.valueOf(a.getString(Tag.StudyDate)),
                    String.valueOf(a.getInt(Tag.Rows, -1)), String.valueOf(a.getInt(Tag.Columns, -1)),
                    String.valueOf(a.getString(Tag.InstitutionName))));
        }
        return sig.stream().sorted().toList();
    }

    @Test
    void zipOutputIsAnonymizedAndNamesDoNotCollide() throws Exception {
        List<String> uids = seed("z1", 2, 2);
        Path dest = Files.createDirectories(tmp.resolve("out-z1"));
        AnonymizeFolderJobService.Status s1 = finish(submitOk(uids, true, dest).jobId());
        AnonymizeFolderJobService.Status s2 = finish(submitOk(uids, true, dest).jobId());
        assertEquals(AnonymizeFolderJobService.State.DONE, s1.state(), s1.error());
        assertEquals(AnonymizeFolderJobService.State.DONE, s2.state(), s2.error());
        assertNotEquals(s1.outputPath(), s2.outputPath());
        assertTrue(s1.outputPath().endsWith(".zip"));
        int n = 0;
        try (ZipFile z = new ZipFile(s1.outputPath())) {
            for (var e = z.entries(); e.hasMoreElements();) {
                ZipEntry ze = e.nextElement();
                byte[] b = z.getInputStream(ze).readAllBytes();
                n++;
                for (String secret : SECRETS) {
                    assertFalse(containsBytes(b, secret), ze.getName() + " に残っている: " + secret);
                }
            }
        }
        assertEquals(4, n);
        assertEquals(4, s1.processed());
    }

    @Test
    void refusesDbFolderEmptyAndUnknown() throws Exception {
        List<String> uids = seed("n1", 1, 1);
        ResponseEntity<Object> r = controller.submit(req(uids, false, tmp.resolve("store")));
        assertEquals(400, r.getStatusCode().value());
        ResponseStatusException e = assertThrows(ResponseStatusException.class,
                () -> controller.submit(req(List.of("1.2.3.nope"), false, Files.createDirectories(tmp.resolve("out-n1")))));
        assertEquals(409, e.getStatusCode().value());
        assertEquals(400, controller.submit(req(uids, false, tmp.resolve("no-such-dir"))).getStatusCode().value());
        assertEquals(404, controller.get("nope").getStatusCode().value());
        assertEquals(404, controller.cancel("nope").getStatusCode().value());
        ResponseStatusException e2 = assertThrows(ResponseStatusException.class, () -> controller.submit(
                new AnonymizeFolderJobController.JobRequest(uids, List.of("CleanPixelData"), null, null, false,
                        tmp.resolve("out-n1").toString())));
        assertEquals(400, e2.getStatusCode().value());
        assertEquals(0, files(tmp.resolve("out-n1")).size());
    }

    @Test
    void oneUnreadableImageFailsAndRemovesEverything() throws Exception {
        List<String> uids = seed("f1", 3, 3);
        Path victim;
        try (Stream<Path> s = Files.walk(tmp.resolve("store"))) {
            victim = s.filter(p -> p.getFileName().toString().equals("1.2.826.0.1.7700.f1.1.1.1.dcm")).findFirst().orElseThrow();
        }
        Files.move(victim, victim.resolveSibling("moved-away"));
        Path dest = Files.createDirectories(tmp.resolve("out-f1"));
        for (boolean zip : new boolean[] {false, true}) {
            AnonymizeFolderJobService.Status s = finish(submitOk(uids, zip, dest).jobId());
            assertEquals(AnonymizeFolderJobService.State.FAILED, s.state());
            assertNotNull(s.error());
            assertNull(s.outputPath());
        }
        try (Stream<Path> s = Files.list(dest)) {
            assertEquals(0, s.count(), "失敗したのに出力が残っている");
        }
    }

    private static void assertNull(Object o) {
        org.junit.jupiter.api.Assertions.assertNull(o);
    }

    @Test
    void onlyDocumentsFails() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("src-doc"));
        String study = "1.2.826.0.1.7700.doc";
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.EncapsulatedPDFStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, study + ".1.1");
        a.setString(Tag.StudyInstanceUID, VR.UI, study);
        a.setString(Tag.SeriesInstanceUID, VR.UI, study + ".1");
        a.setString(Tag.PatientID, VR.LO, "DOCPID");
        a.setString(Tag.PatientName, VR.PN, "DOC^NAME");
        a.setString(Tag.Modality, VR.CS, "DOC");
        a.setBytes(Tag.EncapsulatedDocument, VR.OB, "%PDF-1.4 x".getBytes(StandardCharsets.US_ASCII));
        DicomPhantomFactory.writeFile(dir.resolve("d.dcm"), a, UID.ExplicitVRLittleEndian);
        importService.importPaths(List.of(dir.toString()));
        Path dest = Files.createDirectories(tmp.resolve("out-doc"));
        AnonymizeFolderJobService.Status s = finish(submitOk(List.of(study), false, dest).jobId());
        assertEquals(AnonymizeFolderJobService.State.FAILED, s.state());
        assertEquals(AnonymizeController.ONLY_DOCUMENTS, s.error());
        assertEquals(1, s.skipped());
        try (Stream<Path> l = Files.list(dest)) {
            assertEquals(0, l.count());
        }
    }

    /** 1 枚目を書いたところで止まる service（中止を確実に途中で当てるため）。 */
    private final class GatedService extends AnonymizeService {
        final CountDownLatch firstWritten = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);

        GatedService() {
            super(repo, new AnonymizeMaskStore(), null, null, null);
        }

        @Override
        public Result anonymizeStudies(List<String> studyUids, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
            return service.anonymizeStudies(studyUids, cfg, burnIn, (ds, tsuid) -> {
                sink.accept(ds, tsuid);
                firstWritten.countDown();
                try {
                    release.await(30, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("interrupted", e);
                }
            });
        }
    }

    @Test
    void cancelWhileRunningRemovesPartialOutput() throws Exception {
        List<String> uids = seed("c1", 5, 5);
        GatedService gated = new GatedService();
        AnonymizeFolderJobService local = new AnonymizeFolderJobService(gated);
        Path dest = Files.createDirectories(tmp.resolve("out-c1"));
        AnonymizeFolderJobService.Status st = local.submit(uids, new AnonymizeConfig(), false, dest.toString(), 10);
        assertTrue(gated.firstWritten.await(20, TimeUnit.SECONDS));
        assertTrue(files(dest).size() >= 1, "途中の出力が無い（中止の検査が空振りする）");
        local.cancel(st.jobId());
        AnonymizeFolderJobService.Status s = local.get(st.jobId());
        for (int i = 0; i < 200 && s.state() == AnonymizeFolderJobService.State.RUNNING; i++) {
            Thread.sleep(50);
            s = local.get(st.jobId());
        }
        assertEquals(AnonymizeFolderJobService.State.CANCELLED, s.state());
        try (Stream<Path> l = Files.list(dest)) {
            assertEquals(0, l.count(), "中止したのに出力が残っている");
        }
    }
}
