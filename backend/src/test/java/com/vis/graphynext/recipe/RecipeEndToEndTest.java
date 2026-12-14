/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.DicomScpServer;
import com.vis.graphynext.dicom.StorageSopClasses;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.DicomStoreScp;
import com.vis.graphynext.prefetch.FakePacs;
import com.vis.graphynext.settings.SettingsService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.PDVInputStream;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.service.BasicCStoreSCP;
import org.dcm4che3.net.service.DicomServiceException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 照会 → 取り寄せ → 送信を、実機 dcm4che の dcmqrscp（取り寄せ元）・自前の受信 SCP（自局）・受け手役の SCP で通す。
 * ツールが無い環境ではスキップ。受け手の SOP UID の集合が、取り寄せた検査と一致することを見る。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:recipee2e;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false",
                "graphy.dicom.local-ae-title=GRAPHYNEXT"
        })
@ActiveProfiles("standalone")
class RecipeEndToEndTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired SettingsService settings;
    @Autowired DicomStorageService storage;
    @Autowired DicomProperties dicomProps;
    @Autowired DicomInstanceRepository instances;
    @Autowired RecipeController controller;
    @Autowired RecipeRunService runs;

    /** 受け取った SOP UID を覚える。{@code reject} に入る検査の画像は、受け取らず失敗で返す。 */
    static final class ReceiverScp extends BasicCStoreSCP {
        final Set<String> received = ConcurrentHashMap.newKeySet();
        final Set<String> rejectStudies = ConcurrentHashMap.newKeySet();

        ReceiverScp() {
            super("*");
        }

        @Override
        protected void store(Association as, PresentationContext pc, Attributes rq, PDVInputStream data, Attributes rsp)
                throws java.io.IOException {
            data.skipAll();
            String sop = rq.getString(Tag.AffectedSOPInstanceUID);
            if (rejectStudies.stream().anyMatch(sop::startsWith)) {
                throw new DicomServiceException(Status.ProcessingFailure, "rejected");
            }
            received.add(sop);
        }
    }

    private DicomScpServer ownScp;
    private int ownPort;
    private DicomScpServer destScp;
    private ReceiverScp receiver;
    private int destPort;
    private String today;

    @BeforeEach
    void setUp() throws Exception {
        assumeTrue(FakePacs.available(), "dcm4che ツール未検出のためスキップ");
        settings.deleteByPrefix("recipe.");
        today = LocalDate.now().format(DateTimeFormatter.BASIC_ISO_DATE);
        ownPort = FakePacs.freePort();
        ownScp = new DicomScpServer("GRAPHYNEXT", "127.0.0.1", ownPort);
        ownScp.addService(new DicomStoreScp(storage, Files.createTempDirectory(tmp, "incoming")),
                StorageSopClasses.scpCapabilities(dicomProps.getStorageSopClassesResource())
                        .toArray(TransferCapability[]::new));
        ownScp.start();
        destPort = FakePacs.freePort();
        receiver = new ReceiverScp();
        destScp = new DicomScpServer("DESTSCP", "127.0.0.1", destPort);
        destScp.addService(receiver, new TransferCapability(null, "*", TransferCapability.Role.SCP, "*"));
        destScp.start();
    }

    @AfterEach
    void tearDown() {
        if (ownScp != null) {
            ownScp.stop();
        }
        if (destScp != null) {
            destScp.stop();
        }
    }

    private void remotes(int pacsPort) {
        settings.putAll(Map.of("dicom.remoteAes", "[{\"aeTitle\":\"DCMQRSCP\",\"host\":\"127.0.0.1\",\"port\":" + pacsPort
                + ",\"tls\":false},{\"aeTitle\":\"DESTSCP\",\"host\":\"127.0.0.1\",\"port\":" + destPort + ",\"tls\":false}]"));
    }

    @SuppressWarnings("unchecked")
    private <T> T ok(ResponseEntity<Object> r) {
        assertEquals(200, r.getStatusCode().value(), String.valueOf(r.getBody()));
        return (T) r.getBody();
    }

    private String errorOf(ResponseEntity<Object> r) {
        return (String) ((Map<?, ?>) r.getBody()).get("error");
    }

    private String saveRecipe(String modality, Recipe.DateRange range) {
        List<Recipe> out = ok(controller.replace(List.of(
                new Recipe("", "朝の取り寄せ", "DCMQRSCP", "DESTSCP", modality, range, false))));
        return out.get(0).id();
    }

    private RecipeRunService.Status await(String id) throws Exception {
        long end = System.currentTimeMillis() + 60_000;
        RecipeRunService.Status s;
        do {
            s = runs.get(id);
            if (s.state() != RecipeRunService.State.QUEUED && s.state() != RecipeRunService.State.RUNNING) {
                return s;
            }
            Thread.sleep(50);
        } while (System.currentTimeMillis() < end);
        throw new AssertionError("終わらない: " + s);
    }

    private Set<String> sopsOf(String study) {
        return instances.findAll().stream().filter(i -> study.equals(i.getStudyInstanceUid()))
                .map(DicomInstance::getSopInstanceUid).collect(Collectors.toSet());
    }

    private static String uid(String s) {
        return "1.2.826.0.1.rcp." + s;
    }

    @Test
    void 照会_取り寄せ_送信を通し_受け手のSOP_UIDが取り寄せた検査と一致する() throws Exception {
        var studies = List.of(
                new FakePacs.Study("RA1", uid("a"), "CT", today),
                new FakePacs.Study("RA2", uid("b"), "MR", today),
                new FakePacs.Study("RA3", uid("old"), "CT", "20100101"));
        try (FakePacs pacs = FakePacs.start(studies, ownPort)) {
            remotes(pacs.port);
            String id = saveRecipe(null, new Recipe.DateRange("today", null));

            RecipeService.Preview pv = ok(controller.preview(id));
            assertEquals(Set.of(uid("a"), uid("b")),
                    pv.studies().stream().map(RecipeService.PreviewStudy::studyUid).collect(Collectors.toSet()),
                    "今日の 2 件だけ。2010 年の検査は入らない");
            assertEquals(0, sopsOf(uid("a")).size(), "preview は取り寄せない");
            assertTrue(receiver.received.isEmpty(), "preview は送らない");

            RecipeRunService.Status st = ok(controller.start(id, new RecipeController.RunRequest(List.of(uid("a"), uid("b")))));
            RecipeRunService.Status end = await(st.runId());
            assertEquals(RecipeRunService.State.DONE, end.state(), String.valueOf(end));
            assertEquals(2, end.retrieved());
            assertEquals(2, end.sent());
            Set<String> expected = sopsOf(uid("a"));
            expected.addAll(sopsOf(uid("b")));
            assertEquals(2, expected.size());
            assertEquals(expected, receiver.received, "受け手の SOP UID の集合 = 取り寄せた検査");
            assertEquals(0, sopsOf(uid("old")).size());
        }
    }

    @Test
    void モダリティで絞ると_その検査だけ() throws Exception {
        var studies = List.of(
                new FakePacs.Study("RM1", uid("m1"), "CT", today),
                new FakePacs.Study("RM2", uid("m2"), "MR", today));
        try (FakePacs pacs = FakePacs.start(studies, ownPort)) {
            remotes(pacs.port);
            String id = saveRecipe("MR", new Recipe.DateRange("pastDays", 3));
            RecipeService.Preview pv = ok(controller.preview(id));
            assertEquals(List.of(uid("m2")), pv.studies().stream().map(RecipeService.PreviewStudy::studyUid).toList());
        }
    }

    @Test
    void 負例_preview外のUIDは400で何も動かない() throws Exception {
        try (FakePacs pacs = FakePacs.start(List.of(new FakePacs.Study("RN1", uid("n1"), "CT", today)), ownPort)) {
            remotes(pacs.port);
            String id = saveRecipe(null, new Recipe.DateRange("today", null));
            ResponseEntity<Object> r = controller.start(id, new RecipeController.RunRequest(List.of(uid("zzz"))));
            assertEquals(400, r.getStatusCode().value());
            assertEquals("not-in-preview", errorOf(r));
            assertEquals(0, sopsOf(uid("n1")).size());
            assertTrue(receiver.received.isEmpty());
        }
    }

    @Test
    void 負例_送り先が止まっていればconnect_failed_取り寄せた画像は残る() throws Exception {
        try (FakePacs pacs = FakePacs.start(List.of(new FakePacs.Study("RD1", uid("d1"), "CT", today)), ownPort)) {
            remotes(pacs.port);
            String id = saveRecipe(null, new Recipe.DateRange("today", null));
            destScp.stop();
            RecipeRunService.Status end = await(
                    ((RecipeRunService.Status) ok(controller.start(id, new RecipeController.RunRequest(List.of(uid("d1"))))))
                            .runId());
            assertEquals(RecipeRunService.State.FAILED, end.state());
            assertEquals("connect-failed", end.error());
            assertEquals(1, end.retrieved());
            assertEquals(1, sopsOf(uid("d1")).size(), "取り寄せた画像は手元に残る");
        }
    }

    @Test
    void 負例_受け手が1件の画像を断れば_その検査は失敗_ほかは送られINCOMPLETE() throws Exception {
        var studies = List.of(new FakePacs.Study("RE1", uid("e1"), "CT", today),
                new FakePacs.Study("RE2", uid("e2"), "CT", today));
        try (FakePacs pacs = FakePacs.start(studies, ownPort)) {
            remotes(pacs.port);
            receiver.rejectStudies.add(uid("e2"));
            String id = saveRecipe(null, new Recipe.DateRange("today", null));
            RecipeRunService.Status end = await(((RecipeRunService.Status) ok(
                    controller.start(id, new RecipeController.RunRequest(List.of(uid("e1"), uid("e2")))))).runId());
            assertEquals(RecipeRunService.State.INCOMPLETE, end.state(), String.valueOf(end));
            assertEquals(1, end.sent());
            assertEquals(1, end.failed());
            assertEquals("send-failed", end.error());
            assertEquals(sopsOf(uid("e1")), receiver.received);
        }
    }

    @Test
    void 負例_取り寄せ元が止まっていればquery_failed() throws Exception {
        int dead = FakePacs.freePort();
        remotes(dead);
        String id = saveRecipe(null, new Recipe.DateRange("today", null));
        ResponseEntity<Object> r = controller.preview(id);
        assertEquals(502, r.getStatusCode().value());
        assertEquals("query-failed", errorOf(r));
    }
}
