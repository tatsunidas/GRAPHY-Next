/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/**
 * プラグインの通信の代行を、実際の HTTP・プラグイン登録・取り込み・DB を通して確かめる。
 * 相手は手元の HTTP サーバー（検査用の設定 {@code graphy.plugins.net-test-loopback} で 127.0.0.1 へ出る）。
 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:pluginnet;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false",
        "graphy.plugins.net-test-loopback=true",
        "GRAPHY_MAIN_SECRET=" + PluginNetHttpTest.SECRET
})
@AutoConfigureMockMvc
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class PluginNetHttpTest {

    static final String SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private static final String STUDY = "1.2.826.0.1.3680043.8.498.77001";
    private static final String KEY = "bob:kaggle-key-value";

    @TempDir
    static Path tmp;
    static HttpServer server;
    static String base;
    static byte[] zip;
    static final List<String> auth = new ArrayList<>();

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) throws Exception {
        zip = dicomZip();
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/records", ex -> {
            synchronized (auth) {
                String a = ex.getRequestHeaders().getFirst("Authorization");
                auth.add(a == null ? "-" : a);
            }
            byte[] body = "{\"total\":1}".getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/json");
            ex.sendResponseHeaders(200, body.length);
            try (OutputStream out = ex.getResponseBody()) {
                out.write(body);
            }
        });
        server.createContext("/files/phantom.zip", ex -> {
            ex.sendResponseHeaders(200, zip.length);
            try (OutputStream out = ex.getResponseBody()) {
                out.write(zip);
            }
        });
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();

        Path plugins = tmp.resolve("plugins");
        write(plugins, "pnet", "{\"id\":\"pnet\",\"name\":\"Net test\",\"version\":\"1.0.0\",\"permissions\":[\"network\"],"
                + "\"network\":{\"hosts\":[\"127.0.0.1\",\"zenodo.org\"],"
                + "\"secrets\":[{\"name\":\"key\",\"host\":\"127.0.0.1\",\"scheme\":\"basic\"}]}}");
        write(plugins, "pnone", "{\"id\":\"pnone\",\"name\":\"No net\",\"version\":\"1.0.0\"}");
        write(plugins, "pbad", "{\"id\":\"pbad\",\"name\":\"Undeclared\",\"version\":\"1.0.0\",\"network\":{\"hosts\":[\"127.0.0.1\"]}}");
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
        r.add("graphy.plugins.dir", plugins::toString);
    }

    private static void write(Path plugins, String id, String json) throws IOException {
        Files.createDirectories(plugins.resolve(id));
        Files.writeString(plugins.resolve(id).resolve("plugin.json"), json);
    }

    /** 2 シリーズ・3 枚の DICOM を入れた ZIP。 */
    private static byte[] dicomZip() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream out = new ZipOutputStream(bytes)) {
            String[][] items = { { STUDY + ".1", STUDY + ".1.1" }, { STUDY + ".1", STUDY + ".1.2" }, { STUDY + ".2", STUDY + ".2.1" } };
            for (String[] it : items) {
                Attributes ds = DicomPhantomFactory.scImage("PHANTOM-NET", STUDY, it[0], it[1]);
                Path f = DicomPhantomFactory.writeFile(Files.createTempFile(tmp, "ph", ".dcm"), ds, UID.ExplicitVRLittleEndian);
                out.putNextEntry(new ZipEntry("phantom/" + it[1] + ".dcm"));
                out.write(Files.readAllBytes(f));
                out.closeEntry();
                Files.delete(f);
            }
        }
        return bytes.toByteArray();
    }

    @AfterAll
    static void stop() {
        server.stop(0);
    }

    @Autowired
    MockMvc mvc;
    private final ObjectMapper om = new ObjectMapper();

    private JsonNode json(org.springframework.test.web.servlet.ResultActions r) throws Exception {
        return om.readTree(r.andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8));
    }

    private org.springframework.test.web.servlet.ResultActions postJson(String url, String body) throws Exception {
        return mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private org.springframework.test.web.servlet.ResultActions internal(
            org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder b, String body) throws Exception {
        return mvc.perform(b.header("Authorization", "Bearer " + SECRET).contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private JsonNode awaitJob(String jobId, String... until) throws Exception {
        for (int i = 0; i < 500; i++) {
            JsonNode st = json(mvc.perform(get("/api/plugins/pnet/net/downloads/" + jobId)).andExpect(status().isOk()));
            if (List.of(until).contains(st.path("state").asText())) {
                return st;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("終わらない");
    }

    @Test
    @Order(1)
    void 宣言は検査して配信する_権限の無い宣言は捨てる() throws Exception {
        JsonNode list = json(mvc.perform(get("/api/plugins")).andExpect(status().isOk()));
        for (JsonNode m : list) {
            switch (m.path("id").asText()) {
                case "pnet" -> {
                    assertThat(m.path("network").path("hosts")).extracting(JsonNode::asText).containsExactly("127.0.0.1", "zenodo.org");
                    assertThat(m.path("network").path("secrets").get(0).path("name").asText()).isEqualTo("key");
                }
                case "pnone", "pbad" -> assertThat(m.path("network").isMissingNode() || m.path("network").isNull()).isTrue();
                default -> { }
            }
        }
        assertThat(list).extracting(m -> m.path("id").asText()).contains("pnet", "pnone", "pbad");
    }

    @Test
    @Order(2)
    void 宣言の無いプラグイン_知らないプラグインは通さない() throws Exception {
        String body = "{\"url\":\"" + base + "/api/records\"}";
        postJson("/api/plugins/pnone/net/request", body).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("network-not-declared"));
        postJson("/api/plugins/pbad/net/request", body).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("network-not-declared"));
        postJson("/api/plugins/pbad/net/downloads", body).andExpect(status().isForbidden());
        postJson("/api/plugins/nope/net/request", body).andExpect(status().isNotFound());
        assertThat(auth).isEmpty();
    }

    @Test
    @Order(3)
    void 利用者が通信先を許すまで通さない_同意は内部の口だけが書ける() throws Exception {
        String body = "{\"url\":\"" + base + "/api/records\"}";
        postJson("/api/plugins/pnet/net/request", body).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.error").value("network-consent-required"));
        postJson("/api/plugins/pnet/net/downloads", body).andExpect(status().isForbidden());
        mvc.perform(get("/api/plugins/pnet/net/downloads/x")).andExpect(status().isForbidden());

        // レンダラ・プラグインから書ける口では、同意を書けない
        String consent = "{\"pluginId\":\"pnet\",\"hosts\":[\"127.0.0.1\",\"zenodo.org\"],\"allowed\":true}";
        mvc.perform(put("/api/internal/plugin-net/consent").contentType(MediaType.APPLICATION_JSON).content(consent))
                .andExpect(status().isNotFound());
        mvc.perform(put("/api/internal/plugin-net/consent").header("Authorization", "Bearer " + SECRET)
                .header("Origin", "http://localhost:5173").contentType(MediaType.APPLICATION_JSON).content(consent))
                .andExpect(status().isNotFound());
        mvc.perform(put("/api/settings").contentType(MediaType.APPLICATION_JSON)
                .content("{\"plugin.netConsent.pnet\":\"127.0.0.1,zenodo.org\"}")).andExpect(status().is4xxClientError());
        postJson("/api/plugins/pnet/net/request", body).andExpect(status().isForbidden());

        // main が見せた通信先が今の宣言と違えば断る
        internal(put("/api/internal/plugin-net/consent"), "{\"pluginId\":\"pnet\",\"hosts\":[\"127.0.0.1\"],\"allowed\":true}")
                .andExpect(status().isConflict());
        internal(put("/api/internal/plugin-net/consent"), "{\"pluginId\":\"pnone\",\"hosts\":[],\"allowed\":true}")
                .andExpect(status().isNotFound());
        postJson("/api/plugins/pnet/net/request", body).andExpect(status().isForbidden());
        assertThat(auth).isEmpty();

        internal(put("/api/internal/plugin-net/consent"), consent).andExpect(status().isOk());
        JsonNode r = json(postJson("/api/plugins/pnet/net/request", body).andExpect(status().isOk()));
        assertThat(r.path("status").asInt()).isEqualTo(200);
        assertThat(r.path("body").asText()).isEqualTo("{\"total\":1}");
        assertThat(auth).containsExactly("-");

        // 取り消すと、また通らない。許し直す
        internal(put("/api/internal/plugin-net/consent"), "{\"pluginId\":\"pnet\",\"allowed\":false}").andExpect(status().isOk());
        postJson("/api/plugins/pnet/net/request", body).andExpect(status().isForbidden());
        internal(put("/api/internal/plugin-net/consent"), consent).andExpect(status().isOk());
    }

    @Test
    @Order(4)
    void 宣言外の通信先は_400_で理由を返す() throws Exception {
        postJson("/api/plugins/pnet/net/request", "{\"url\":\"https://example.com/\"}").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(org.hamcrest.Matchers.containsString("宣言していない")));
        postJson("/api/plugins/pnet/net/downloads", "{\"url\":\"http://localhost:1/x\"}").andExpect(status().isBadRequest());
    }

    @Test
    @Order(5)
    void 秘密は内部の口から預け_札で通信に付ける() throws Exception {
        auth.clear();
        String grantBody = "{\"pluginId\":\"pnet\",\"secret\":\"key\",\"value\":\"" + KEY + "\"}";
        postJson("/api/internal/plugin-net/grants", grantBody).andExpect(status().isNotFound());
        internal(post("/api/internal/plugin-net/grants"), "{\"pluginId\":\"pnet\",\"secret\":\"nope\",\"value\":\"x\"}")
                .andExpect(status().isBadRequest());
        JsonNode g = json(internal(post("/api/internal/plugin-net/grants"), grantBody).andExpect(status().isOk()));
        String grantId = g.path("grantId").asText();
        assertThat(g.toString()).doesNotContain("kaggle-key-value");

        String res = postJson("/api/plugins/pnet/net/request",
                "{\"url\":\"" + base + "/api/records\",\"grantId\":\"" + grantId + "\"}").andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertThat(res).doesNotContain("kaggle-key-value");
        assertThat(auth).containsExactly("Basic " + java.util.Base64.getEncoder().encodeToString(KEY.getBytes(StandardCharsets.UTF_8)));
        postJson("/api/plugins/pnet/net/request", "{\"url\":\"" + base + "/api/records\",\"grantId\":\"made-up\"}")
                .andExpect(status().isBadRequest());
    }

    @Test
    @Order(6)
    void 取得して照合し_取り込むと_検査の有無が変わる() throws Exception {
        String lookup = "{\"studyInstanceUIDs\":[\"" + STUDY + "\",\"1.2.3.999\"]}";
        JsonNode before = json(postJson("/api/plugins/pnet/studies/lookup", lookup).andExpect(status().isOk())).path("studies");
        assertThat(before.get(0).path("present").asBoolean()).isFalse();
        assertThat(before.get(0).path("instances").asInt()).isZero();

        String seriesLookup = "{\"seriesInstanceUIDs\":[\"" + STUDY + ".1\",\"" + STUDY + ".2\",\"" + STUDY + ".9\"]}";
        JsonNode seriesBefore = json(postJson("/api/plugins/pnet/series/lookup", seriesLookup).andExpect(status().isOk())).path("series");
        assertThat(seriesBefore).hasSize(3);
        assertThat(seriesBefore).allSatisfy(s -> assertThat(s.path("present").asBoolean()).isFalse());

        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(zip));
        // チェックサムが違えば取り込みまで進めない
        JsonNode bad = json(postJson("/api/plugins/pnet/net/downloads",
                "{\"url\":\"" + base + "/files/phantom.zip\",\"expect\":{\"sha256\":\"" + "0".repeat(64) + "\"}}").andExpect(status().isOk()));
        assertThat(awaitJob(bad.path("jobId").asText(), "FAILED", "DOWNLOADED").path("state").asText()).isEqualTo("FAILED");
        postJson("/api/plugins/pnet/net/downloads/" + bad.path("jobId").asText() + "/import", "{}").andExpect(status().isBadRequest());

        JsonNode job = json(postJson("/api/plugins/pnet/net/downloads",
                "{\"url\":\"" + base + "/files/phantom.zip\",\"expect\":{\"size\":" + zip.length + ",\"sha256\":\"" + sha + "\"}}")
                .andExpect(status().isOk()));
        String jobId = job.path("jobId").asText();
        JsonNode got = awaitJob(jobId, "DOWNLOADED", "FAILED");
        assertThat(got.path("state").asText()).as(got.toString()).isEqualTo("DOWNLOADED");
        assertThat(got.path("kind").asText()).isEqualTo("zip");
        assertThat(got.path("sha256").asText()).isEqualTo(sha);
        assertThat(got.toString()).doesNotContain(tmp.toString()); // 端末のパスは返さない
        // 取得しただけでは、まだ手元に無い
        assertThat(json(postJson("/api/plugins/pnet/studies/lookup", lookup)).path("studies").get(0).path("present").asBoolean()).isFalse();
        // ほかのプラグインからは見えない
        mvc.perform(get("/api/plugins/pnone/net/downloads/" + jobId)).andExpect(status().isForbidden());

        postJson("/api/plugins/pnet/net/downloads/" + jobId + "/import", "{}").andExpect(status().isOk());
        JsonNode done = awaitJob(jobId, "DONE", "FAILED", "CANCELLED");
        assertThat(done.path("state").asText()).as(done.toString()).isEqualTo("DONE");
        assertThat(done.path("importResult").path("imported").asInt()).isEqualTo(3);
        assertThat(done.path("importResult").path("studyInstanceUids")).extracting(JsonNode::asText).containsExactly(STUDY);
        assertThat(done.path("importResult").path("seriesInstanceUids")).extracting(JsonNode::asText)
                .containsExactlyInAnyOrder(STUDY + ".1", STUDY + ".2");
        try (var files = Files.list(tmp.resolve("store").resolve(".import"))) {
            assertThat(files.filter(p -> p.getFileName().toString().startsWith("plugin-net-")).count()).isZero();
        }

        JsonNode after = json(postJson("/api/plugins/pnet/studies/lookup", lookup).andExpect(status().isOk())).path("studies");
        assertThat(after).hasSize(2);
        assertThat(after.get(0).path("studyInstanceUID").asText()).isEqualTo(STUDY);
        assertThat(after.get(0).path("present").asBoolean()).isTrue();
        assertThat(after.get(0).path("series").asInt()).isEqualTo(2);
        assertThat(after.get(0).path("instances").asInt()).isEqualTo(3);
        assertThat(after.get(1).path("present").asBoolean()).isFalse();
        assertThat(after.toString()).doesNotContain("PHANTOM-NET"); // 患者情報は返さない

        // シリーズごとの枚数（スタディ全体の 3 枚ではない）。無いシリーズは present=false
        JsonNode series = json(postJson("/api/plugins/pnet/series/lookup", seriesLookup).andExpect(status().isOk())).path("series");
        assertThat(series).hasSize(3);
        assertThat(series.get(0).path("seriesInstanceUID").asText()).isEqualTo(STUDY + ".1");
        assertThat(series.get(0).path("present").asBoolean()).isTrue();
        assertThat(series.get(0).path("instances").asInt()).isEqualTo(2);
        assertThat(series.get(1).path("instances").asInt()).isEqualTo(1);
        assertThat(series.get(2).path("present").asBoolean()).isFalse();
        assertThat(series.get(2).path("instances").asInt()).isZero();
        assertThat(series.toString()).doesNotContain("PHANTOM-NET");

        mvc.perform(delete("/api/plugins/pnet/net/downloads/" + jobId)).andExpect(status().isOk());
        mvc.perform(get("/api/plugins/pnet/net/downloads/unknown")).andExpect(status().isNotFound());
    }

    @Test
    @Order(7)
    void 照会の_UID_は形と件数を確かめる() throws Exception {
        postJson("/api/plugins/pnet/studies/lookup", "{\"studyInstanceUIDs\":[\"1.2.3' or 1=1\"]}").andExpect(status().isBadRequest());
        postJson("/api/plugins/pnet/studies/lookup", "{}").andExpect(status().isBadRequest());
        StringBuilder many = new StringBuilder("{\"studyInstanceUIDs\":[");
        for (int i = 0; i < 501; i++) {
            many.append(i == 0 ? "" : ",").append("\"1.2.").append(i).append('"');
        }
        postJson("/api/plugins/pnet/studies/lookup", many.append("]}").toString()).andExpect(status().isBadRequest());
        postJson("/api/plugins/nope/studies/lookup", "{\"studyInstanceUIDs\":[]}").andExpect(status().isNotFound());
        postJson("/api/plugins/pnet/series/lookup", "{\"seriesInstanceUIDs\":[\"1.2.3' or 1=1\"]}").andExpect(status().isBadRequest());
        postJson("/api/plugins/pnet/series/lookup", "{}").andExpect(status().isBadRequest());
        postJson("/api/plugins/pnet/series/lookup", many.toString().replace("studyInstanceUIDs", "seriesInstanceUIDs")).andExpect(status().isBadRequest());
        postJson("/api/plugins/nope/series/lookup", "{\"seriesInstanceUIDs\":[]}").andExpect(status().isNotFound());
        postJson("/api/plugins/pnone/series/lookup", "{\"seriesInstanceUIDs\":[\"" + STUDY + ".1\"]}").andExpect(status().isOk());
        // 通信を宣言していないプラグインも、有無の照会はできる
        postJson("/api/plugins/pnone/studies/lookup", "{\"studyInstanceUIDs\":[\"" + STUDY + "\"]}").andExpect(status().isOk());
    }

    @Test
    @Order(8)
    void プラグイン全体の設定は_プラグインごとに読み書きする() throws Exception {
        mvc.perform(get("/api/plugins/pnet/settings")).andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        mvc.perform(put("/api/plugins/pnet/settings").contentType(MediaType.APPLICATION_JSON)
                .content("{\"imported\":{\"zenodo:1\":[\"" + STUDY + "\"]},\"名前\":\"値\"}")).andExpect(status().isOk());
        JsonNode s = json(mvc.perform(get("/api/plugins/pnet/settings")).andExpect(status().isOk()));
        assertThat(s.path("imported").path("zenodo:1").get(0).asText()).isEqualTo(STUDY);
        assertThat(s.path("名前").asText()).isEqualTo("値");
        mvc.perform(get("/api/plugins/pnone/settings")).andExpect(status().isOk()).andExpect(jsonPath("$").isEmpty());
        mvc.perform(put("/api/plugins/pnet/settings").contentType(MediaType.APPLICATION_JSON).content("[1,2]"))
                .andExpect(status().isBadRequest());
        mvc.perform(put("/api/plugins/pnet/settings").contentType(MediaType.APPLICATION_JSON)
                .content("{\"big\":\"" + "x".repeat(70000) + "\"}")).andExpect(status().isBadRequest());
        mvc.perform(put("/api/plugins/nope/settings").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isNotFound());
        // 同意は、プラグインの設定の口からは書けない（別の置き場）
        assertThat(json(mvc.perform(get("/api/plugins/pnet/settings"))).has("plugin.netConsent.pnet")).isFalse();
    }
}
