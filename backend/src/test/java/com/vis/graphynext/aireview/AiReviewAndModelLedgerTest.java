/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.GraphyNextApplication;
import com.vis.graphynext.dicom.AiAlgorithm;
import com.vis.graphynext.dicom.derived.DerivedSeriesRequest;
import com.vis.graphynext.dicom.derived.DerivedSeriesService;
import com.vis.graphynext.dicom.export.GspsExportRequest;
import com.vis.graphynext.dicom.export.GspsExportService;
import com.vis.graphynext.dicom.export.SegExportRequest;
import com.vis.graphynext.dicom.export.SegExportService;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 実際の書き手で作った結果を、ファイルの H2 を使うアプリを起動し直しながら HTTP で確かめる。 */
class AiReviewAndModelLedgerTest {

    private static final double[] IOP = {1, 0, 0, 0, 1, 0};
    private static final String SHA_A = "a".repeat(64);
    private static final String SHA_B = "b".repeat(64);

    @TempDir
    Path tmp;

    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http = HttpClient.newHttpClient();
    private ConfigurableApplicationContext app;
    private String base;

    private void start() {
        app = new SpringApplicationBuilder(GraphyNextApplication.class).profiles("standalone").run(
                "--server.port=0",
                "--spring.datasource.url=jdbc:h2:file:" + tmp.resolve("db/index").toString().replace('\\', '/'),
                "--graphy.dicom.storage-dir=" + tmp.resolve("store"),
                "--graphy.plugins.dir=" + tmp.resolve("plugins"),
                "--graphy.compute.jobs-dir=" + tmp.resolve("jobs"),
                "--graphy.dicom.scp.enabled=false");
        base = "http://127.0.0.1:" + ((ServletWebServerApplicationContext) app).getWebServer().getPort();
    }

    private JsonNode call(int expected, String method, String path, Object body) throws Exception {
        var b = HttpRequest.newBuilder(URI.create(base + path)).header("Content-Type", "application/json")
                .method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
        HttpResponse<String> res = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(expected, res.statusCode(), method + " " + path + " " + res.body());
        return res.body().isEmpty() ? null : json.readTree(res.body());
    }

    private void plugin(String version, String sha) throws IOException {
        Path dir = Files.createDirectories(tmp.resolve("plugins/demo"));
        Files.writeString(dir.resolve("plugin.json"), json.writeValueAsString(Map.of("id", "demo", "name", "Demo",
                "version", "1.0.0", "models", List.of(
                        Map.of("id", "seg", "name", "seg-net", "version", version, "weightsSha256", sha, "gpu", "8 GB",
                                "capabilities", List.of("segmentation.lung-lobes", "Bad Capability")),
                        Map.of("id", "nc", "name", "nc-net", "version", "1", "nonCommercial", true),
                        Map.of("id", "nc", "name", "nc-net", "version", "2"),
                        Map.of("id", "bad-hash", "name", "x", "version", "1", "weightsSha256", "xyz"),
                        Map.of("id", "a/b", "name", "x", "version", "1"),
                        Map.of("name", "no-id", "version", "1")))));
    }

    /** 元の CT（2 枚）と、AI の来歴がある結果 4 種、来歴の無い SEG と派生。 */
    private void makeResults() throws Exception {
        DicomStorageService storage = app.getBean(DicomStorageService.class);
        for (int i = 1; i <= 2; i++) {
            Attributes a = new Attributes();
            a.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
            a.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4." + i);
            a.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
            a.setString(Tag.SeriesInstanceUID, VR.UI, "1.2.3.4");
            a.setString(Tag.PatientID, VR.LO, "SECRET-ID");
            a.setString(Tag.PatientName, VR.PN, "SECRET^NAME");
            a.setString(Tag.Modality, VR.CS, "CT");
            a.setInt(Tag.InstanceNumber, VR.IS, i);
            a.setInt(Tag.Rows, VR.US, 2);
            a.setInt(Tag.Columns, VR.US, 2);
            Path f = Files.createTempFile(tmp, "src", ".dcm");
            try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
                out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
            }
            storage.ingest(f);
        }
        AiAlgorithm ai = new AiAlgorithm("AUTOMATIC", "seg-net", "2.0", SHA_A, "cpu");
        String mask = Base64.getEncoder().encodeToString(new byte[] {1, 0, 0, 0});
        var segment = new SegExportRequest.Segment(1, "organ", null, null,
                List.of(new SegExportRequest.Frame("1.2.3.4.1", new double[] {0, 0, 0}, mask)));
        SegExportService seg = app.getBean(SegExportService.class);
        for (AiAlgorithm a : new AiAlgorithm[] {ai, null}) {
            seg.export(new SegExportRequest("1.2.3", "1.2.3.4", 2, 2, IOP, new double[] {1, 1}, 1, null, "seg",
                    List.of(segment), new SegExportRequest.Producer("demo", "Demo", "1.0.0", a)));
        }
        app.getBean(GspsExportService.class).export(new GspsExportRequest("1.2.3", "1.2.3.4", "box",
                List.of(new GspsExportRequest.Graphic("1.2.3.4.1", null, "POINT", new double[] {1, 1})), null, null,
                new DerivedSeriesRequest.Producer("demo", "Demo", "1.0.0", ai)));
        DerivedSeriesService derived = app.getBean(DerivedSeriesService.class);
        derived.create(derivedRequest(ai, null, 2));
        derived.create(derivedRequest(null, null, 2));
        derived.create(derivedRequest(ai, new DerivedSeriesRequest.ParametricMap("P", "probability", "1", "no units"), 4));
    }

    private static DerivedSeriesRequest derivedRequest(AiAlgorithm ai, DerivedSeriesRequest.ParametricMap pm, int bpp) {
        List<DerivedSeriesRequest.Frame> frames = new ArrayList<>();
        for (int i = 0; i < 2; i++) {
            frames.add(new DerivedSeriesRequest.Frame(i + 1, new double[] {0, 0, i},
                    Base64.getEncoder().encodeToString(new byte[4 * bpp])));
        }
        return new DerivedSeriesRequest("1.2.3", "1.2.3.4", "out", null, 2, 2, new double[] {1, 1}, 1, 1, IOP,
                null, null, null, null, null, null, null, null, null, null,
                new DerivedSeriesRequest.Producer("demo", "Demo", "1.0.0", ai), pm, frames);
    }

    private static Map<String, Object> review(JsonNode target, String decision) {
        var m = new java.util.HashMap<String, Object>();
        m.put("seriesInstanceUid", target.get("seriesInstanceUid").asText());
        if (!target.get("sopInstanceUid").isNull()) {
            m.put("sopInstanceUid", target.get("sopInstanceUid").asText());
        }
        m.put("decision", decision);
        return m;
    }

    @Test
    void ledgerSurvivesRestartAndTheNegativeCasesAreRefused() throws Exception {
        plugin("2.0", SHA_A);
        start();
        String seg;
        try {
            // 台帳の表が無い DB（以前の版が作ったもの）から起動しても、表が足され、既存の行は残る
            JdbcTemplate jdbc = app.getBean(JdbcTemplate.class);
            call(200, "PUT", "/api/settings", Map.of("general.kept", "yes"));
            jdbc.execute("DROP TABLE ai_review_entry");
        } finally {
            app.close();
        }
        start();
        try {
            assertEquals("yes", call(200, "GET", "/api/settings", null).get("general.kept").asText());
            assertEquals(0, call(200, "GET", "/api/ai-reviews", null).size());
            makeResults();

            JsonNode listing = call(200, "GET", "/api/ai-results", null);
            assertEquals(0, listing.get("notChecked").asInt());
            // 「AI が生成した画像」は、派生画像と Parametric Map だけ。元の CT・SEG・GSPS・来歴の無い派生は違う
            for (JsonNode r : listing.get("results")) {
                String uid = r.get("seriesInstanceUid").asText();
                JsonNode origin = call(200, "GET", "/api/ai-results/series/" + uid, null);
                assertEquals(List.of("DERIVED", "PARAMETRIC_MAP").contains(r.get("kind").asText()),
                        origin.get("aiGenerated").asBoolean(), r.get("kind").asText());
            }
            assertFalse(call(200, "GET", "/api/ai-results/series/1.2.3.4", null).get("aiGenerated").asBoolean());
            // 本体で作った区域（プラグインの出所が無い）にも、区域ごとの来歴が残る
            var byCore = new SegExportRequest.Segment(1, "ai roi", null, null, List.of(new SegExportRequest.Frame(
                    "1.2.3.4.1", new double[] {0, 0, 0}, Base64.getEncoder().encodeToString(new byte[] {1, 0, 0, 0}))),
                    null, null, new AiAlgorithm("SEMIAUTOMATIC", "nnInteractive", "1.0", null, null));
            var made = app.getBean(SegExportService.class).export(new SegExportRequest("1.2.3", "1.2.3.4", 2, 2, IOP,
                    new double[] {1, 1}, 1, null, "seg", List.of(byCore), null));
            JsonNode history = call(200, "GET", "/api/ai-results", null).get("results");
            JsonNode core = null;
            for (JsonNode r : history) {
                if (r.get("seriesInstanceUid").asText().equals(made.seriesInstanceUid())) {
                    core = r;
                }
            }
            assertEquals("nnInteractive", core.get("algorithms").get(0).get("name").asText());
            assertEquals("SEMIAUTOMATIC", core.get("algorithms").get(0).get("type").asText());
            assertFalse(core.get("seriesDescription").asText().startsWith("[Plugin]"));
            assertEquals(List.of("DERIVED", "PARAMETRIC_MAP", "PRESENTATION_STATE", "SEG"),
                    listing.get("results").findValuesAsText("kind").stream().sorted().toList(),
                    "来歴のある 4 件だけ。来歴の無い SEG・派生と元の CT は出ない");
            for (JsonNode r : listing.get("results")) {
                assertEquals("UNREVIEWED", r.get("status").asText());
                assertEquals("seg-net", r.get("algorithms").get(0).get("name").asText());
                assertEquals("2.0", r.get("algorithms").get(0).get("version").asText());
                assertEquals(SHA_A, r.get("algorithms").get(0).get("weightsSha256").asText());
                if (List.of("DERIVED", "PARAMETRIC_MAP").contains(r.get("kind").asText())) {
                    assertTrue(r.get("sopInstanceUid").isNull());
                    assertEquals(2, r.get("instanceCount").asInt());
                }
            }
            assertFalse(listing.toString().contains("SECRET"), "患者の属性は返さない");
            JsonNode target = null;
            for (JsonNode r : listing.get("results")) {
                if (r.get("kind").asText().equals("SEG")) {
                    target = r;
                }
            }
            seg = target.get("seriesInstanceUid").asText();

            // 名前が空（未設定・空白だけ）
            call(400, "POST", "/api/ai-reviews", review(target, "ACCEPTED"));
            call(200, "PUT", "/api/settings", Map.of("operator.name", "　 "));
            call(400, "POST", "/api/ai-reviews", review(target, "ACCEPTED"));
            assertEquals(0, call(200, "GET", "/api/ai-reviews", null).size());

            call(200, "PUT", "/api/settings", Map.of("operator.name", "読影者A", "operator.role", "医師"));
            // AI の結果でないもの・無いもの・判断の無い取り消し
            call(400, "POST", "/api/ai-reviews", Map.of("seriesInstanceUid", "1.2.3.4", "decision", "ACCEPTED"));
            call(400, "POST", "/api/ai-reviews", Map.of("seriesInstanceUid", "9.9", "decision", "ACCEPTED"));
            call(400, "POST", "/api/ai-reviews", review(target, "REVOKED"));

            JsonNode first = call(201, "POST", "/api/ai-reviews", review(target, "ACCEPTED"));
            assertEquals("SELF_DECLARED", first.get("identification").asText());
            call(200, "PUT", "/api/settings", Map.of("operator.name", "読影者B"));
            call(201, "POST", "/api/ai-reviews", review(target, "REJECTED"));
        } finally {
            app.close();
        }
        start();
        try {
            JsonNode history = call(200, "GET", "/api/ai-reviews?seriesInstanceUid=" + seg, null);
            assertEquals(2, history.size());
            assertEquals("ACCEPTED", history.get(0).get("decision").asText());
            assertEquals("読影者A", history.get(0).get("operatorName").asText());
            JsonNode before = history.get(0);

            JsonNode target = history.get(0);
            call(201, "POST", "/api/ai-reviews", review(target, "REVOKED"));
            JsonNode after = call(200, "GET", "/api/ai-reviews?seriesInstanceUid=" + seg, null);
            assertEquals(3, after.size());
            assertEquals(before, after.get(0), "過去の行は変わらない");
            JsonNode unreviewed = call(200, "GET", "/api/ai-results?unreviewedOnly=true", null);
            assertEquals(5, unreviewed.get("results").size(), "取り消すと未確認に戻る");
            // 更新・削除の口は無い（本体の例外処理は、未対応のメソッドを 500 で返す）
            assertTrue(call(500, "PUT", "/api/ai-reviews", Map.of()).get("message").asText().contains("not supported"));
            call(500, "DELETE", "/api/ai-reviews", null);
            assertEquals(after, call(200, "GET", "/api/ai-reviews?seriesInstanceUid=" + seg, null));
        } finally {
            app.close();
        }
    }

    private Map<String, Object> confirm(String version, String sha, String status, String terms) {
        return Map.of("pluginId", "demo", "modelId", "seg", "version", version, "weightsSha256", sha,
                "status", status, "termsLocation", terms);
    }

    private boolean allowed(String modelId, String version, String sha) throws Exception {
        return call(200, "GET", "/api/ai-models/check?pluginId=demo&modelId=" + modelId + "&version=" + version
                + (sha == null ? "" : "&weightsSha256=" + sha), null).get("allowed").asBoolean();
    }

    @Test
    void modelsStartUnconfirmedAndOnlyTheUserCanConfirmThem() throws Exception {
        plugin("2.0", SHA_A);
        start();
        try {
            JsonNode ledger = call(200, "GET", "/api/ai-models", null);
            assertFalse(ledger.get("confirmedOnly").asBoolean());
            assertEquals(3, ledger.get("models").size(), "id 無し・不正な id・壊れたハッシュの申告は受けない");
            JsonNode row = ledger.get("models").get(0);
            assertEquals("demo", row.get("pluginId").asText());
            assertEquals("seg", row.get("modelId").asText());
            assertEquals("seg-net", row.get("name").asText());
            assertEquals("2.0", row.get("version").asText());
            assertEquals("[\"segmentation.lung-lobes\"]", row.get("capabilities").toString(), "形の違う能力名は落とす");
            assertEquals("UNCONFIRMED", row.get("status").asText());
            assertEquals("NONCOMMERCIAL", ledger.get("models").get(1).get("status").asText());
            assertEquals(0, ledger.get("models").get(2).get("capabilities").size());
            assertEquals("segmentation.lung-lobes", call(200, "GET", "/api/plugins", null)
                    .get(0).get("models").get(0).get("capabilities").get(0).asText());
            assertTrue(allowed("seg", "2.0", null), "設定オフなら未確認でも使える");

            call(400, "PUT", "/api/ai-models/confirmation", confirm("2.0", SHA_A, "CONFIRMED", "  "));
            call(400, "PUT", "/api/ai-models/confirmation", confirm("1.9", SHA_A, "CONFIRMED", "LICENSE"));
            call(400, "PUT", "/api/ai-models/confirmation", confirm("2.0", SHA_B, "CONFIRMED", "LICENSE"));
            call(400, "PUT", "/api/settings", Map.of("aiModel.confirm.demo/seg/2.0", "{}"));
            call(200, "PUT", "/api/ai-models/policy", Map.of("confirmedOnly", true));
            assertFalse(allowed("seg", "2.0", null), "設定オンで未確認は不可");
            assertFalse(allowed("nc", "1", null));
            assertFalse(allowed("unknown", "1", null), "登録の無いモデルは不可");

            call(200, "PUT", "/api/ai-models/confirmation", confirm("2.0", SHA_A, "CONFIRMED", "LICENSE の 3 節"));
            assertTrue(allowed("seg", "2.0", SHA_A));
            assertFalse(allowed("seg", "2.1", null), "実際に使う版が違えば不可");
            assertFalse(allowed("seg", "2.0", SHA_B));
            assertFalse(allowed("nc", "2", null), "確認は別のモデルに及ばない");
        } finally {
            app.close();
        }
        for (String[] change : new String[][] {{"2.0", SHA_B}, {"2.1", SHA_A}}) {
            plugin(change[0], change[1]);
            start();
            try {
                JsonNode models = call(200, "GET", "/api/ai-models", null).get("models");
                assertEquals("UNCONFIRMED", models.get(0).get("status").asText());
                assertTrue(models.get(0).get("changedSinceConfirmation").asBoolean());
                assertFalse(models.get(2).get("changedSinceConfirmation").asBoolean());
                assertFalse(allowed("seg", change[0], null));
            } finally {
                app.close();
            }
        }
        plugin("2.0", SHA_A);
        start();
        try {
            assertTrue(allowed("seg", "2.0", null), "確認した版と重みなら、起動し直しても確認済み");
        } finally {
            app.close();
        }
    }
}
