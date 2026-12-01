/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.bulk;

import com.vis.graphynext.dbadmin.retention.InUseRegistry;
import com.vis.graphynext.dbadmin.retention.RetentionService;
import com.vis.graphynext.dbtransfer.DbTransferService;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.report.Report;
import com.vis.graphynext.report.ReportRepository;
import com.vis.graphynext.report.ReportStatus;
import com.vis.graphynext.report.ReportType;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 一括の削除・移動・コピー: ロック中と使用中は消えず、確認した検査より多く処理しない。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:bulkop;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false",
        "graphy.retention.auto-run=false"
})
@AutoConfigureMockMvc
class BulkOperationTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.db.folder", () -> tmp.resolve("src").toString());
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("src/dicom").toString());
        r.add("graphy.plugins.dir", () -> tmp.resolve("plugins").toString());
    }

    @Autowired MockMvc mvc;
    @Autowired BulkOperationService bulk;
    @Autowired DbTransferService transfer;
    @Autowired RetentionService retention;
    @Autowired InUseRegistry inUse;
    @Autowired DicomStorageService storage;
    @Autowired DicomInstanceRepository repo;
    @Autowired ReportRepository reports;
    @Autowired com.vis.graphynext.activity.BusyStudies busy;
    @Autowired com.vis.graphynext.dbadmin.DbAdminService dbAdmin;

    private Path target;
    /** 検査の UID はテストごとに変える（同じコンテキストの DB を使い回すため）。 */
    private String run;

    @BeforeEach
    void setUp() throws IOException {
        target = tmp.resolve("target-" + UUID.randomUUID());
        Files.createDirectories(target);
        run = "B" + UUID.randomUUID().toString().substring(0, 6) + ".";
    }

    private String ingest(String name, int images) throws Exception {
        String st = run + name;
        for (int i = 0; i < images; i++) {
            addImage(st, i);
        }
        return st;
    }

    private void addImage(String study, int i) throws Exception {
        Attributes ds = DicomPhantomFactory.scImage("PID-" + study, study, study + ".se", study + ".sop" + i);
        storage.ingest(DicomPhantomFactory.writeFile(Files.createTempFile("ph", ".dcm"), ds, UID.ExplicitVRLittleEndian));
    }

    private void addReport(String study) {
        Report r = new Report(UUID.randomUUID().toString());
        r.setPatientId("PID-" + study);
        r.setStudyInstanceUid(study);
        r.setTitle("t");
        r.setReportType(ReportType.IMAGING_DIAGNOSTIC);
        r.setStatus(ReportStatus.FINAL);
        r.setCreatedAt(Instant.now());
        r.setUpdatedAt(Instant.now());
        reports.save(r);
    }

    private boolean exists(String study) {
        return repo.countByStudyInstanceUid(study) > 0;
    }

    private BulkOperationService.Preview preflight(BulkOperationService.Operation op, String... studies) {
        return bulk.preflight(op, List.of(studies));
    }

    private BulkOperationService.Status runJob(String previewId, List<String> excluded) throws Exception {
        BulkOperationService.Status s = bulk.start(previewId, excluded, target.toString());
        long end = System.currentTimeMillis() + 30_000;
        while (s.state() == BulkOperationService.State.QUEUED || s.state() == BulkOperationService.State.RUNNING) {
            assertTrue(System.currentTimeMillis() < end, "終わらない: " + s);
            Thread.sleep(20);
            s = bulk.get(s.jobId());
        }
        return s;
    }

    private static Map<String, String> skipped(BulkOperationService.Status s) {
        return s.skipped().stream().collect(Collectors.toMap(BulkOperationService.Outcome::studyUid,
                BulkOperationService.Outcome::reason));
    }

    private static List<String> reasons(BulkOperationService.Preview p, String study) {
        return p.items().stream().filter(i -> i.studyUid().equals(study)).findFirst().orElseThrow().reasons();
    }

    private long packages() throws IOException {
        Path inbox = target.resolve("inbox");
        if (!Files.exists(inbox)) {
            return 0;
        }
        try (Stream<Path> s = Files.list(inbox)) {
            return s.count();
        }
    }

    @Test
    void 削除は_ロック中と使用中を必ず除き_選んだ理由の検査も除く() throws Exception {
        String plain = ingest("plain", 2);
        String locked = ingest("locked", 1);
        String open = ingest("open", 1);
        String reported = ingest("reported", 1);
        retention.lock(locked);
        inUse.register(List.of(open), "w1");
        addReport(reported);
        try {
            var p = preflight(BulkOperationService.Operation.delete, plain, locked, open, reported);
            assertEquals(List.of("lock"), reasons(p, locked));
            assertEquals(List.of("inUse"), reasons(p, open));
            assertEquals(List.of("report"), reasons(p, reported));
            assertEquals(List.of(), reasons(p, plain));

            // 除外の指定にロックを入れなくても、ロック中と使用中は消えない
            var s = runJob(p.previewId(), List.of("report"));
            assertEquals(BulkOperationService.State.DONE, s.state(), s.toString());
            assertEquals(1, s.doneStudies());
            assertEquals(Map.of(locked, "lock", open, "inUse", reported, "excluded"), skipped(s));
            assertFalse(exists(plain));
            assertTrue(exists(locked));
            assertTrue(exists(open));
            assertTrue(exists(reported));
        } finally {
            inUse.release(List.of(open), "w1");
        }
    }

    @Test
    void 除外を指定しなければ_記録のある検査も削除する() throws Exception {
        String reported = ingest("reported", 1);
        addReport(reported);
        var p = preflight(BulkOperationService.Operation.delete, reported);
        var s = runJob(p.previewId(), List.of());
        assertEquals(1, s.doneStudies(), s.toString());
        assertFalse(exists(reported));
    }

    @Test
    void 確認のあとに状態が変わった検査は処理せず_対象は増えない() throws Exception {
        String lockedLater = ingest("lockedLater", 1);
        String grew = ingest("grew", 1);
        String changed = ingest("changed", 1);
        String ok = ingest("ok", 1);
        var p = preflight(BulkOperationService.Operation.delete, lockedLater, grew, changed, ok);
        String notAsked = ingest("notAsked", 1);
        retention.lock(lockedLater);
        addImage(grew, 99);
        addReport(changed);

        var s = runJob(p.previewId(), List.of());
        assertEquals(Map.of(lockedLater, "lock", grew, "grew", changed, "changed"), skipped(s));
        assertEquals(1, s.targetStudies());
        assertFalse(exists(ok));
        assertEquals(2, repo.countByStudyInstanceUid(grew));
        assertTrue(exists(changed));
        assertTrue(exists(notAsked), "事前チェックに無い検査には触れない");
        assertEquals("preview-expired",
                assertThrows(IllegalArgumentException.class, () -> runJob(p.previewId(), List.of())).getMessage(),
                "事前チェックは 1 回だけ使える");
    }

    @Test
    void ファイルを消せない検査は失敗と報告し_行を残す() throws Exception {
        String st = ingest("stuck", 2);
        DicomInstance bad = repo.findByStudyInstanceUid(st).get(0);
        Path dir = tmp.resolve("src/dicom").resolve(run + "bad-dir");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("keep.txt"), "x");
        bad.setUri(run + "bad-dir"); // 中身のあるフォルダ → ファイルとして消せない（OS に依らない）
        repo.save(bad);

        var s = runJob(preflight(BulkOperationService.Operation.delete, st).previewId(), List.of());
        assertEquals(0, s.doneStudies(), s.toString());
        assertEquals(1, s.failed().size());
        assertEquals("files-not-deleted", s.failed().get(0).reason());
        assertEquals(1, s.failed().get(0).files());
        assertEquals(1, repo.countByStudyInstanceUid(st));
    }

    @Test
    void コピーはロック中と使用中も運び_移動は元を残す() throws Exception {
        String locked = ingest("locked", 1);
        String open = ingest("open", 1);
        String plain = ingest("plain", 2);
        retention.lock(locked);
        inUse.register(List.of(open), "w1");
        try {
            var copy = preflight(BulkOperationService.Operation.copy, locked, open, plain);
            assertTrue(copy.items().stream().allMatch(i -> i.reasons().isEmpty()));
            var copied = runJob(copy.previewId(), List.of());
            assertEquals(3, copied.doneStudies(), copied.toString());
            assertTrue(copied.skipped().isEmpty());
            assertTrue(exists(locked) && exists(open) && exists(plain));
            assertEquals(1, packages());

            var move = preflight(BulkOperationService.Operation.move, locked, open, plain);
            var moved = runJob(move.previewId(), List.of());
            assertEquals(BulkOperationService.State.DONE, moved.state(), moved.toString());
            assertEquals(1, moved.doneStudies());
            assertEquals(Map.of(locked, "lock", open, "inUse"), skipped(moved));
            assertTrue(exists(locked) && exists(open));
            assertFalse(exists(plain));
            assertEquals(2, packages());
        } finally {
            inUse.release(List.of(open), "w1");
        }
    }

    @Test
    void 荷物の確定前に中止すれば_何も運ばず元も消さない() throws Exception {
        String st = ingest("cancel", 3);
        for (String phase : List.of("copying", "verifying")) {
            var seen = new boolean[1];
            assertThrows(DbTransferService.CancelledException.class, () -> transfer.transfer(List.of(st),
                    target.toString(), DbTransferService.Mode.move, new DbTransferService.Control() {
                        @Override
                        public void progress(String ph, long processed, long total) {
                            seen[0] |= ph.equals(phase) && processed >= 1;
                        }

                        @Override
                        public boolean cancelled() {
                            return seen[0];
                        }
                    }), phase);
            assertEquals(3, repo.countByStudyInstanceUid(st), phase);
            assertEquals(0, packages(), "書きかけも残さない: " + phase);
        }
    }

    @Test
    void 運んでいる間に守られた検査は_移動でも元を残してコピーのみになる() throws Exception {
        String a = ingest("a", 1);
        String b = ingest("b", 1);
        var r = transfer.transfer(List.of(a, b), target.toString(), DbTransferService.Mode.move,
                new DbTransferService.Control() {
                    @Override
                    public boolean keepSource(String studyUid) {
                        return studyUid.equals(a);
                    }
                });
        assertTrue(exists(a));
        assertFalse(exists(b));
        assertFalse(r.sourceDeleted());
        assertEquals(0, r.remainingFiles());
    }

    @Test
    void 実行中の処理が読んでいる検査は_削除と移動で除き_コピーと終了後は対象になる() throws Exception {
        String busyStudy = ingest("busy", 1);
        String plain = ingest("plain", 1);
        var first = busy.hold(List.of(busyStudy));
        var second = busy.hold(List.of(busyStudy)); // 2 つの処理が同じ検査を読む
        var p = preflight(BulkOperationService.Operation.delete, busyStudy, plain);
        assertEquals(List.of("busy"), reasons(p, busyStudy));
        var s = runJob(p.previewId(), List.of());
        assertEquals(Map.of(busyStudy, "busy"), skipped(s), s.toString());
        assertTrue(exists(busyStudy));
        assertFalse(exists(plain));
        assertTrue(preflight(BulkOperationService.Operation.copy, busyStudy).items().get(0).reasons().isEmpty());

        first.close();
        first.close(); // 重ねて閉じても、もう 1 つの処理の分は外れない
        assertTrue(busy.isBusy(busyStudy));
        // 確認のあとに処理が読み始めた場合も、直前の確かめで除く
        second.close();
        var later = preflight(BulkOperationService.Operation.delete, busyStudy);
        assertTrue(later.items().get(0).reasons().isEmpty());
        try (var hold = busy.hold(List.of(busyStudy))) {
            assertEquals(Map.of(busyStudy, "busy"), skipped(runJob(later.previewId(), List.of())));
        }
        assertEquals(1, runJob(preflight(BulkOperationService.Operation.delete, busyStudy).previewId(), List.of())
                .doneStudies());
    }

    @Test
    void 一件ずつの削除も_ファイルを消せない画像は索引に残して件数を返す() throws Exception {
        String st = ingest("single", 2);
        DicomInstance bad = repo.findByStudyInstanceUid(st).get(0);
        Path dir = tmp.resolve("src/dicom").resolve(run + "single-bad");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("keep.txt"), "x");
        bad.setUri(run + "single-bad"); // 中身のあるフォルダ → ファイルとして消せない
        repo.save(bad);
        addReport(st);

        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/api/studies/" + st))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.failedFiles").value(1))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.deletedInstances").value(1));
        assertEquals(1, repo.countByStudyInstanceUid(st), "消せなかった画像は一覧に残る");

        Files.delete(dir.resolve("keep.txt"));
        Files.delete(dir);
        assertEquals(0, dbAdmin.deleteStudy(st).failedFiles(), "原因が無くなれば消える");
        assertFalse(exists(st));
    }

    @Test
    void ロックの一括は_無い検査があれば何も変えない() throws Exception {
        String a = ingest("a", 1);
        String b = ingest("b", 1);
        String url = "/api/dbadmin/retention/holds";
        mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON)
                .content("{\"studyUids\":[\"" + a + "\",\"none\"],\"locked\":true}")).andExpect(status().isBadRequest());
        assertTrue(retention.listHolds().stream().noneMatch(h -> h.studyUid().equals(a)));
        mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON)
                .content("{\"studyUids\":[\"" + a + "\",\"" + b + "\"],\"locked\":true}")).andExpect(status().isOk());
        assertEquals(2, retention.listHolds().stream().filter(h -> h.studyUid().startsWith(run)).count());
        mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON)
                .content("{\"studyUids\":[\"" + a + "\"],\"locked\":false}")).andExpect(status().isOk());
        assertEquals(1, retention.listHolds().stream().filter(h -> h.studyUid().startsWith(run)).count());
    }

    @Test
    void 移動とコピーの要求は_この_PC_からだけ受ける() throws Exception {
        String a = ingest("a", 1);
        String body = "{\"operation\":\"move\",\"studyUids\":[\"" + a + "\"]}";
        mvc.perform(post("/api/dbadmin/bulk/preflight").contentType(MediaType.APPLICATION_JSON).content(body)
                .with(r -> {
                    r.setRemoteAddr("203.0.113.5");
                    return r;
                })).andExpect(status().isForbidden());
        mvc.perform(post("/api/dbadmin/bulk/preflight").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk());
    }
}
