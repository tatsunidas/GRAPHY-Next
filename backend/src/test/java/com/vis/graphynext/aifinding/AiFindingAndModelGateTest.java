/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.vis.graphynext.GraphyNextApplication;
import com.vis.graphynext.compute.ComputeEgressService;
import com.vis.graphynext.compute.ComputeEndpointRegistry;
import com.vis.graphynext.compute.InferenceServerRegistry;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.servlet.context.ServletWebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;

import java.io.IOException;
import java.net.InetSocketAddress;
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
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 所見の記録と、モデルの申告による停止を、起動したアプリに HTTP で確かめる。 */
class AiFindingAndModelGateTest {

    private static final String STUDY = "1.2.3";
    private static final String SERIES = "1.2.3.4";
    private static final String SOP = "1.2.3.4.1";

    @TempDir
    Path tmp;

    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http = HttpClient.newHttpClient();
    private ConfigurableApplicationContext app;
    private String base;

    @BeforeEach
    void start() throws Exception {
        Path dir = Files.createDirectories(tmp.resolve("plugins/demo"));
        Files.writeString(dir.resolve("plugin.json"), json.writeValueAsString(Map.of("id", "demo", "name", "Demo",
                "version", "1.0.0", "permissions", List.of("remote-compute"),
                "models", List.of(Map.of("id", "det", "name", "det-net", "version", "1")))));
        boot();
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, SOP);
        a.setString(Tag.StudyInstanceUID, VR.UI, STUDY);
        a.setString(Tag.SeriesInstanceUID, VR.UI, SERIES);
        a.setString(Tag.Modality, VR.CS, "CT");
        Path f = tmp.resolve("ct.dcm");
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

    private static Map<String, Object> finding() {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("className", "nodule");
        f.put("probability", 0.8);
        f.put("shape", "point");
        f.put("points", List.of(List.of(1.0, 2.0, 3.0)));
        f.put("sopInstanceUid", SOP);
        f.put("needsReview", true);
        return f;
    }

    private static Map<String, Object> request(List<?> findings) {
        return Map.of("studyUid", STUDY, "seriesUid", SERIES, "model", Map.of("name", "det-net", "version", "1"),
                "allowedClasses", List.of("nodule"), "findings", findings);
    }

    @Test
    void findingsAreAppendedIncludingZeroAndSurviveRestart() throws Exception {
        assertEquals(0, call(201, "POST", "/api/plugins/demo/findings", request(List.of())).path("count").asInt());
        assertEquals(1, call(201, "POST", "/api/plugins/demo/findings", request(List.of(finding()))).path("count").asInt());
        app.close();
        boot();
        JsonNode runs = call(200, "GET", "/api/ai-findings?seriesInstanceUid=" + SERIES, null);
        assertEquals(2, runs.size());
        assertEquals(0, runs.get(0).path("findings").size());
        assertEquals("1.0.0", runs.get(0).path("pluginVersion").asText());
        JsonNode f = runs.get(1).path("findings").get(0);
        assertEquals("1.0,2.0,3.0", f.path("points").asText());
        assertTrue(f.path("needsReview").asBoolean());
    }

    @Test
    void oneBadFindingRefusesTheWholeRun() throws Exception {
        List<Map<String, Object>> bad = new ArrayList<>();
        for (Map.Entry<String, Object> e : List.<Map.Entry<String, Object>>of(
                Map.entry("className", "mass"),
                Map.entry("probability", 1.5),
                Map.entry("probability", "NaN"),
                Map.entry("points", List.of(List.of(1.0, 2.0))),
                Map.entry("points", List.of(List.of("NaN", 2.0, 3.0))),
                Map.entry("shape", "circle"),
                Map.entry("sopInstanceUid", "9.9"))) {
            Map<String, Object> f = finding();
            f.put(e.getKey(), e.getValue());
            bad.add(f);
        }
        for (Map<String, Object> f : bad) {
            call(400, "POST", "/api/plugins/demo/findings", request(List.of(finding(), f)));
        }
        call(400, "POST", "/api/plugins/nobody/findings", request(List.of()));
        assertEquals(0, call(200, "GET", "/api/ai-findings", null).size());
    }

    @Test
    void anUnconfirmedModelIsStoppedBeforeImagesArePrepared() throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", x -> {
            hits.incrementAndGet();
            x.sendResponseHeaders(500, -1);
            x.close();
        });
        server.start();
        try {
            app.getBean(InferenceServerRegistry.class).replaceAll(List.of(new InferenceServerRegistry.Incoming(
                    "nn", "GPU", "nninteractive", "http://127.0.0.1:" + server.getAddress().getPort(), null)));
            app.getBean(ComputeEndpointRegistry.class).replaceAll(List.of(
                    new ComputeEndpointRegistry.Incoming("lab", "Lab", "https://gpu.example.org/", "T")));
            Map<String, Object> model = Map.of("modelId", "det", "version", "1");
            // 存在しないシリーズを指す。確認が画像の用意より後なら、別の理由で断られる
            Map<String, Object> egress = Map.of("endpointId", "lab", "code", "print(1)", "model", model,
                    "inputs", List.of(Map.of("studyUid", STUDY, "seriesUid", "9.9.9")));
            Map<String, Object> session = Map.of("serverId", "nn", "studyUid", STUDY, "seriesUid", SERIES, "model", model);

            // オフ（初期値）: 未確認でも先へ進む
            assertTrue(!"model-not-confirmed".equals(
                    call(422, "POST", "/api/plugins/demo/compute/egress", egress).path("error").asText()));
            Map<String, Object> noData = Map.of("endpointId", "lab", "code", "print(1)", "inputs", List.of(), "model", model);
            String id = call(200, "POST", "/api/plugins/demo/compute/egress", noData).path("requestId").asText();
            var declared = app.getBean(ComputeEgressService.class).detail(id).orElseThrow().model();
            assertEquals("det-net", declared.name());
            assertEquals("UNCONFIRMED", declared.status().name());

            call(200, "PUT", "/api/ai-models/policy", Map.of("confirmedOnly", true));
            assertEquals("model-not-confirmed",
                    call(422, "POST", "/api/plugins/demo/compute/egress", egress).path("error").asText());
            int before = hits.get();
            assertEquals("model-not-confirmed",
                    call(422, "POST", "/api/plugins/demo/inference/sessions", session).path("error").asText());
            assertEquals(before, hits.get(), "推論サーバーに触らない");
            // 申告が無ければ止めない
            call(200, "POST", "/api/plugins/demo/compute/egress",
                    Map.of("endpointId", "lab", "code", "print(1)", "inputs", List.of()));
            call(400, "POST", "/api/plugins/demo/compute/egress", Map.of("endpointId", "lab", "code", "print(1)",
                    "inputs", List.of(), "model", Map.of("modelId", "det")));

            call(200, "PUT", "/api/ai-models/confirmation", Map.of("pluginId", "demo", "modelId", "det",
                    "version", "1", "status", "CONFIRMED", "termsLocation", "LICENSE"));
            call(200, "POST", "/api/plugins/demo/compute/egress", noData);
            // 確認済みなら推論サーバーまで届く（この偽サーバーは 500 を返す）
            call(422, "POST", "/api/plugins/demo/inference/sessions", session);
            assertTrue(hits.get() > before);
        } finally {
            server.stop(0);
        }
    }
}
