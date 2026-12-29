/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.GraphyNextApplication;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 所見の 1 件ごとの採否、検査ごとの件数、採用分の SR を、起動したアプリに HTTP で確かめる。 */
class AiFindingReviewTest {

    private static final String STUDY = "1.2.3";
    private static final String SERIES = "1.2.3.4";
    private static final String OTHER_STUDY = "1.2.9";

    @TempDir
    Path tmp;

    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http = HttpClient.newHttpClient();
    private ConfigurableApplicationContext app;
    private String base;

    @BeforeEach
    void start() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("plugins/demo"));
        Files.writeString(dir.resolve("plugin.json"),
                json.writeValueAsString(Map.of("id", "demo", "name", "Demo", "version", "1.0.0")));
        boot();
        // 列方向 0.5 mm・行方向 2 mm、面は z = 0, 5
        image(STUDY, SERIES, SERIES + ".1", 0);
        image(STUDY, SERIES, SERIES + ".2", 5);
        image(OTHER_STUDY, OTHER_STUDY + ".1", OTHER_STUDY + ".1.1", 0);
        call(200, "PUT", "/api/settings", Map.of("operator.name", ""));
    }

    private void image(String study, String series, String sop, double z) throws Exception {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, sop);
        a.setString(Tag.StudyInstanceUID, VR.UI, study);
        a.setString(Tag.SeriesInstanceUID, VR.UI, series);
        a.setString(Tag.Modality, VR.CS, "CT");
        a.setInt(Tag.Rows, VR.US, 64);
        a.setInt(Tag.Columns, VR.US, 64);
        a.setDouble(Tag.ImagePositionPatient, VR.DS, 10, 20, z);
        a.setDouble(Tag.ImageOrientationPatient, VR.DS, 1, 0, 0, 0, 1, 0);
        a.setDouble(Tag.PixelSpacing, VR.DS, 2, 0.5);
        Path f = tmp.resolve(sop + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        app.getBean(DicomStorageService.class).ingest(f);
    }

    private void boot() {
        app = new SpringApplicationBuilder(GraphyNextApplication.class).profiles("standalone").run(
                "--server.port=0",
                "--spring.datasource.url=jdbc:h2:file:" + tmp.resolve("db/index").toString().replace('\\', '/'),
                "--graphy.dicom.storage-dir=" + tmp.resolve("store"),
                "--graphy.plugins.dir=" + tmp.resolve("plugins"),
                "--graphy.compute.jobs-dir=" + tmp.resolve("jobs"),
                "--graphy.compute.audit-file=" + tmp.resolve("audit.jsonl"),
                "--graphy.dicom.scp.enabled=false");
        base = "http://127.0.0.1:" + ((ServletWebServerApplicationContext) app).getWebServer().getPort();
    }

    @AfterEach
    void stop() {
        app.close();
    }

    private JsonNode call(int expected, String method, String path, Object body) throws Exception {
        var b = HttpRequest.newBuilder(URI.create(base + path)).header("Content-Type", "application/json")
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
        HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(expected, res.statusCode(), method + " " + path + " " + res.body());
        return res.body().isEmpty() ? null : json.readTree(res.body());
    }

    private static Map<String, Object> finding(String cls, Double probability, String shape, List<?> points, String sop,
                                               Boolean needsReview) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("className", cls);
        f.put("probability", probability);
        f.put("shape", shape);
        f.put("points", points);
        f.put("sopInstanceUid", sop);
        f.put("needsReview", needsReview);
        f.put("note", "free text note");
        return f;
    }

    private void record(String study, String series, List<?> findings) throws Exception {
        call(201, "POST", "/api/plugins/demo/findings", Map.of("studyUid", study, "seriesUid", series,
                "model", Map.of("name", "det-net", "version", "1"), "allowedClasses", List.of("a", "b", "c"),
                "findings", findings));
    }

    private List<Long> threeFindings() throws Exception {
        record(STUDY, SERIES, List.of(
                finding("a", 0.9, "box", List.of(List.of(12.0, 24.0, 5.0), List.of(14.0, 30.0, 5.0)), SERIES + ".2", true),
                finding("b", 0.4, "point", List.of(List.of(11.0, 22.0, 0.0)), SERIES + ".1", false),
                finding("c", 0.6, null, List.of(), null, true)));
        List<Long> ids = new ArrayList<>();
        call(200, "GET", "/api/ai-findings?studyInstanceUid=" + STUDY, null).get(0).path("findings")
                .forEach(f -> ids.add(f.path("id").asLong()));
        return ids;
    }

    private Map<String, Object> decision(long id, String decision) {
        return Map.of("findingId", id, "decision", decision);
    }

    @Test
    void decisionsAreAppendedPerFindingAndSurviveRestart() throws Exception {
        List<Long> ids = threeFindings();
        // 名前が空では記録できない
        call(400, "POST", "/api/ai-reviews", decision(ids.get(0), "ACCEPTED"));
        assertEquals(0, call(200, "GET", "/api/ai-reviews?findingId=" + ids.get(0), null).size());

        call(200, "PUT", "/api/settings", Map.of("operator.name", "Tester"));
        call(400, "POST", "/api/ai-reviews", decision(ids.get(0), "ACCEPTED_WITH_CHANGES"));
        call(400, "POST", "/api/ai-reviews", decision(ids.get(0), "REVOKED"));
        call(400, "POST", "/api/ai-reviews", decision(999_999, "ACCEPTED"));
        call(201, "POST", "/api/ai-reviews", decision(ids.get(0), "ACCEPTED"));
        call(201, "POST", "/api/ai-reviews", decision(ids.get(0), "REJECTED"));
        app.close();
        boot();

        JsonNode history = call(200, "GET", "/api/ai-reviews?findingId=" + ids.get(0), null);
        assertEquals(2, history.size());
        assertEquals("ACCEPTED", history.get(0).path("decision").asText());
        assertEquals("REJECTED", history.get(1).path("decision").asText());
        JsonNode rows = call(200, "GET", "/api/ai-findings?studyInstanceUid=" + STUDY, null).get(0).path("findings");
        assertEquals("REJECTED", rows.get(0).path("status").asText());
        assertEquals("Tester", rows.get(0).path("latest").path("operatorName").asText());
        assertEquals("UNREVIEWED", rows.get(1).path("status").asText());
        // 保存した DICOM への判断の履歴には混ざらない
        assertEquals(0, call(200, "GET", "/api/ai-reviews?seriesInstanceUid=" + SERIES, null).size());

        call(201, "POST", "/api/ai-reviews", decision(ids.get(0), "REVOKED"));
        assertEquals("UNREVIEWED", call(200, "GET", "/api/ai-findings?studyInstanceUid=" + STUDY, null)
                .get(0).path("findings").get(0).path("status").asText());
    }

    @Test
    void summaryCountsOnlyStudiesWithRunsAndKeepsZeroApart() throws Exception {
        assertEquals(0, call(200, "GET", "/api/ai-findings/summary", null).size(), "実行の記録が無い検査は出さない");
        record(OTHER_STUDY, OTHER_STUDY + ".1", List.of());
        List<Long> ids = threeFindings();
        call(200, "PUT", "/api/settings", Map.of("operator.name", "Tester"));
        call(201, "POST", "/api/ai-reviews", decision(ids.get(2), "REJECTED"));

        Map<String, JsonNode> byStudy = new LinkedHashMap<>();
        call(200, "GET", "/api/ai-findings/summary", null)
                .forEach(s -> byStudy.put(s.path("studyInstanceUid").asText(), s));
        JsonNode zero = byStudy.get(OTHER_STUDY);
        assertEquals(0, zero.path("unreviewed").asInt());
        assertEquals(0, zero.path("needsReview").asInt());
        assertTrue(zero.path("top").isNull());
        JsonNode s = byStudy.get(STUDY);
        assertEquals(3, s.path("findingCount").asInt());
        assertEquals(2, s.path("unreviewed").asInt());
        assertEquals(1, s.path("needsReview").asInt());
        assertEquals("a", s.path("top").path("className").asText());
    }

    @Test
    void needsReviewIsNullWhenNoModelMarks() throws Exception {
        record(STUDY, SERIES, List.of(finding("a", 0.9, null, List.of(), null, null)));
        JsonNode s = call(200, "GET", "/api/ai-findings/summary", null).get(0);
        assertEquals(1, s.path("unreviewed").asInt());
        assertTrue(s.path("needsReview").isNull());
        // 検査を削除したら、所見は残っても集計には出さない
        call(200, "DELETE", "/api/studies/" + STUDY, null);
        assertEquals(0, call(200, "GET", "/api/ai-findings/summary", null).size());
    }

    @Test
    void srHoldsOnlyAcceptedFindingsAtTheSamePlace() throws Exception {
        List<Long> ids = threeFindings();
        Map<String, Object> sr = Map.of("studyInstanceUid", STUDY);
        call(400, "POST", "/api/ai-findings/sr", sr);
        call(200, "PUT", "/api/settings", Map.of("operator.name", "Tester"));
        call(400, "POST", "/api/ai-findings/sr", sr); // 採用が 0 件
        call(201, "POST", "/api/ai-reviews", decision(ids.get(0), "ACCEPTED"));
        call(201, "POST", "/api/ai-reviews", decision(ids.get(1), "REJECTED"));
        JsonNode result = call(201, "POST", "/api/ai-findings/sr", sr);
        assertEquals(1, result.path("count").asInt());
        assertEquals(0, result.path("withoutImage").asInt());

        var inst = app.getBean(DicomInstanceRepository.class)
                .findBySeries(STUDY, result.path("seriesInstanceUid").asText()).get(0);
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(app.getBean(StorageLayout.class).resolveForRead(inst).toFile())) {
            ds = in.readDataset();
        }
        List<String> texts = new ArrayList<>();
        List<float[]> graphics = new ArrayList<>();
        walk(ds, texts, graphics);
        String all = String.join("\n", texts);
        assertTrue(all.contains("a; model det-net 1; probability 0.900"), all);
        assertFalse(all.contains("b; model"), all);
        assertFalse(all.contains("c; model"), all);
        assertFalse(all.contains("free text note"), all);
        assertEquals(1, graphics.size());
        // (12,24)-(14,30) mm は、原点 (10,20)・列 0.5 mm・行 2 mm で 画素 (4,2)-(8,5)。SCOORD は +0.5
        assertArrayEquals(new float[] {4.5f, 2.5f, 8.5f, 2.5f, 8.5f, 5.5f, 4.5f, 5.5f, 4.5f, 2.5f}, graphics.get(0), 1e-4f);
    }

    private static void walk(Attributes a, List<String> texts, List<float[]> graphics) throws Exception {
        if (a.getString(Tag.TextValue) != null) {
            texts.add(a.getString(Tag.TextValue));
        }
        if (a.contains(Tag.GraphicData)) {
            graphics.add(a.getFloats(Tag.GraphicData));
        }
        Sequence seq = a.getSequence(Tag.ContentSequence);
        if (seq != null) {
            for (Attributes child : seq) {
                walk(child, texts, graphics);
            }
        }
    }
}
