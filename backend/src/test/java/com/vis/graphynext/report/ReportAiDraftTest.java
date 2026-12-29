/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.aimodel.AiModelService;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.server.ResponseStatusException;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** AI の下書き: 根拠の検査、選んだ文だけが本文に入ること、追記の記録、SR の 1 行。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:reportaidraft;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@ActiveProfiles("standalone")
class ReportAiDraftTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        registry.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired StorageLayout layout;
    @Autowired ReportService reports;
    @Autowired ReportAiDraftService drafts;
    @Autowired ReportAiDraftRepository rows;
    @Autowired ReportPdfService pdf;
    @Autowired AiModelService models;
    @Autowired DicomStorageService storage;
    @Autowired DicomInstanceRepository instances;

    private static final String BODY = "## 臨床情報\n\n## 手技\n\n## 所見\n\n## 診断\n";
    private static final String REPLY = """
            ```json
            {"sentences":[
              {"text":"文一。","image":1,"box":[100,100,300,300]},
              {"text":"文二。","image":1,"box":[0,0,1000,1000]},
              {"text":"送っていない画像。","image":5,"box":[1,1,2,2]},
              {"text":"範囲外。","image":1,"box":[900,100,1200,300]},
              {"text":"根拠なし。"},
              {"text":"裏返し。","image":1,"box":[300,100,100,300]},
              {"text":"## 見出し風\\n![x](http://example.test/a.png) <img>","image":0}
            ]}
            ```""";

    private String report(String n) throws Exception {
        Attributes ds = DicomPhantomFactory.scImage("PAI" + n, "STUDY.AI" + n, "SERIES.AI" + n, "SOP.AI" + n);
        storage.ingest(DicomPhantomFactory.writeFile(Files.createTempFile("phantom", ".dcm"), ds, UID.ExplicitVRLittleEndian));
        ReportDto r = reports.create(new CreateReportRequest("PAI" + n, "STUDY.AI" + n, "t", null, null, null, BODY));
        reports.update(r.id(), new UpdateReportRequest(null, null, null, null, null,
                List.of(new UpdateReportRequest.KeyImageInput("SOP.AI" + n, "SERIES.AI" + n, null, "k", "", 0)), null));
        return r.id();
    }

    private ReportAiDraftService.Received receive(String id, String n, String reply) {
        return drafts.receive(id, new ReportAiDraftService.ReceiveRequest(reply,
                List.of(new ReportAiDraftService.Image("SOP.AI" + n, null)), "指示", "提供元", "model-x", "host:1", "医師"));
    }

    private List<ReportAiDraft.Kind> kinds(String id) {
        return rows.findByReportIdOrderByIdAsc(id).stream().map(ReportAiDraft::getKind).toList();
    }

    @Test
    void onlyEvidenceThatExistsIsAcceptedAndOnlyChosenSentencesEnterTheBody() throws Exception {
        String id = report("1");
        ReportAiDraftService.Received got = receive(id, "1", REPLY);
        assertEquals(java.util.Arrays.asList(null, null, "NO_SUCH_IMAGE", "OUT_OF_RANGE", "NO_EVIDENCE", "OUT_OF_RANGE",
                        "NO_SUCH_IMAGE"),
                got.sentences().stream().map(ReportAiDraftService.SentenceDto::problem).toList());
        assertNull(got.sentences().get(3).box(), "確かめられない枠は返さない");
        String hostile = got.sentences().get(6).text();
        assertFalse(hostile.startsWith("#") || hostile.contains("![") || hostile.contains("<") || hostile.contains("\n"), hostile);
        assertEquals(BODY, reports.get(id).bodyMarkdown(), "受け取っただけでは本文は変わらない");
        assertEquals(List.of(ReportAiDraft.Kind.RECEIVED), kinds(id));
        assertTrue(drafts.history(id).isEmpty());

        ReportDto after = drafts.adopt(id, got.draftId(),
                new ReportAiDraftService.AdoptRequest(List.of(1, 0), BODY, "ja", "医師"));
        assertEquals("## 臨床情報\n\n## 手技\n\n## 所見\n文一。  \n文二。\n\n## 診断\n", after.bodyMarkdown());
        assertEquals(1, drafts.history(id).size());
        assertEquals(7, drafts.history(id).get(0).total());
        assertEquals(List.of("文一。", "文二。"), drafts.history(id).get(0).sentences());
    }

    @Test
    void refusesUnknownSentencesImagesAndReplies() throws Exception {
        String id = report("2");
        var got = receive(id, "2", REPLY);
        for (List<Integer> bad : List.of(List.<Integer>of(), List.of(99), List.of(-1))) {
            assertThrows(ResponseStatusException.class, () -> drafts.adopt(id, got.draftId(),
                    new ReportAiDraftService.AdoptRequest(bad, BODY, "ja", null)));
        }
        assertThrows(ResponseStatusException.class, () -> drafts.adopt(report("3"), got.draftId(),
                new ReportAiDraftService.AdoptRequest(List.of(0), BODY, "ja", null)), "別のレポートの下書き");
        assertThrows(ResponseStatusException.class, () -> receive(id, "1", REPLY), "キー画像でない画像");
        assertTrue(receive(id, "2", "所見はありません").sentences().isEmpty());
        assertEquals(BODY, reports.get(id).bodyMarkdown());
        assertEquals(List.of(ReportAiDraft.Kind.RECEIVED, ReportAiDraft.Kind.RECEIVED), kinds(id));
    }

    @Test
    void finalizedSrCarriesTheNoteOnlyWhenADraftWasUsed() throws Exception {
        String plain = report("4");
        receive(plain, "4", REPLY);
        drafts.finalizeReport(plain);
        assertFalse(srTexts(plain).contains("AI の下書きを人が確認・編集"));
        assertEquals("", pdf.info(plain).aiDraftNote());
        assertEquals(List.of(ReportAiDraft.Kind.RECEIVED), kinds(plain));

        String used = report("5");
        var got = receive(used, "5", REPLY);
        drafts.adopt(used, got.draftId(), new ReportAiDraftService.AdoptRequest(List.of(0), BODY, "ja", null));
        // 入れた文を全部消してから確定しても 1 行は残る
        reports.update(used, new UpdateReportRequest(null, "直した本文", null, null, null, null, null));
        drafts.finalizeReport(used);
        assertEquals(1, srTexts(used).stream().filter("AI の下書きを人が確認・編集"::equals).count());
        assertEquals("AI の下書きを人が確認・編集", pdf.info(used).aiDraftNote());
        var last = rows.findByReportIdOrderByIdAsc(used).get(2);
        assertEquals(ReportAiDraft.Kind.FINALIZED, last.getKind());
        assertEquals("直した本文", new ObjectMapper().readTree(last.getPayload()).get("bodyMarkdown").asText());
        assertThrows(ResponseStatusException.class, () -> drafts.adopt(used, got.draftId(),
                new ReportAiDraftService.AdoptRequest(List.of(0), BODY, "ja", null)), "確定後は入れられない");
    }

    @Test
    void theHostModelFollowsTheConfirmedOnlySetting() {
        assertTrue(models.checkHostModel("p1", "提供元", "vendor/m-1").allowed());
        models.setConfirmedOnly(true);
        try {
            var blocked = models.checkHostModel("p1", "提供元", "vendor/m-1");
            assertFalse(blocked.allowed());
            assertTrue(models.ledger().models().stream().anyMatch(m -> m.modelId().equals(blocked.modelId())));
            models.confirm(new AiModelService.ConfirmRequest(AiModelService.HOST_ID, blocked.modelId(), "api", null,
                    AiModelService.Status.CONFIRMED, "条文の場所"));
            assertTrue(models.checkHostModel("p1", "提供元", "vendor/m-1").allowed());
            assertFalse(models.checkHostModel("p1", "提供元", "vendor/m-2").allowed(), "別のモデルは未確認");
        } finally {
            models.setConfirmedOnly(false);
        }
    }

    @Test
    void findingsSection() {
        assertEquals("## 所見\n前からの文。\n\n足す。\n\n## 診断\n",
                FindingsSection.insert("## 所見\n前からの文。\n\n## 診断\n", List.of("足す。")));
        assertEquals("## Findings\nA.\n", FindingsSection.insert("## Findings\n", List.of("A.")));
        assertEquals("自由な本文\n\nA.\n", FindingsSection.insert("自由な本文\n", List.of("A.")));
    }

    private List<String> srTexts(String id) throws Exception {
        var sr = instances.findById(reports.get(id).srSopInstanceUid()).orElseThrow();
        try (DicomInputStream in = new DicomInputStream(layout.resolveForRead(sr).toFile())) {
            return in.readDataset().getSequence(Tag.ContentSequence).stream()
                    .map(i -> i.getString(Tag.TextValue, "")).toList();
        }
    }
}
