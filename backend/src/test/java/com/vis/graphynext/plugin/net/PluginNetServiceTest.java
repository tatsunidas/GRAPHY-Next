/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.importer.ImportService;
import com.vis.graphynext.plugin.NetworkSpec;
import com.vis.graphynext.plugin.net.PluginNetPolicy.Refused;
import com.vis.graphynext.plugin.net.PluginNetService.Expect;
import com.vis.graphynext.plugin.net.PluginNetService.State;
import com.vis.graphynext.plugin.net.PluginNetService.Status;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * プラグインの通信の代行: 手元の HTTP サーバーを相手に、検索・取得・照合・取り込み・断る・中止する。
 * 相手は 127.0.0.1 と localhost の 2 つの「ホスト」として宣言し、ホストをまたぐ動き（秘密を付けない）も見る。
 */
class PluginNetServiceTest {

    private static final String PLUGIN = "vis-test";
    private static final String KEY = "alice:s3cr3t-key-value";

    @TempDir
    Path tmp;

    private HttpServer server;
    private int port;
    private String base;
    private String other;
    /** サーバーが受けた Authorization（パスごと）。無ければ "-"。 */
    private final List<String> auth = new ArrayList<>();
    private final List<List<String>> imported = new ArrayList<>();
    private final List<Boolean> existedOnImport = new ArrayList<>();

    private static final NetworkSpec SPEC = new NetworkSpec(List.of("127.0.0.1", "localhost"),
            List.of(new NetworkSpec.Secret("key", "127.0.0.1", "basic")));

    private static byte[] zipBytes() {
        byte[] b = new byte[2000];
        b[0] = 'P';
        b[1] = 'K';
        b[2] = 3;
        b[3] = 4;
        for (int i = 4; i < b.length; i++) {
            b[i] = (byte) i;
        }
        return b;
    }

    private static byte[] dicomBytes() {
        byte[] b = new byte[300];
        b[128] = 'D';
        b[129] = 'I';
        b[130] = 'C';
        b[131] = 'M';
        return b;
    }

    private static String hex(String algo, byte[] data) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance(algo).digest(data));
    }

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/search", ex -> {
            ex.getResponseHeaders().add("Content-Type", "application/json");
            send(ex, 200, "{\"hits\":[\"データ\"]}".getBytes(StandardCharsets.UTF_8), null);
        });
        server.createContext("/api/missing", ex -> send(ex, 404, "{\"message\":\"not found\"}".getBytes(), null));
        server.createContext("/api/huge", ex -> send(ex, 200, new byte[PluginNetService.MAX_BODY_BYTES + 1], null));
        server.createContext("/data.zip", ex -> send(ex, 200, zipBytes(), null));
        server.createContext("/scan.dcm", ex -> send(ex, 200, dicomBytes(), null));
        server.createContext("/notes.txt", ex -> send(ex, 200, "hello".getBytes(), null));
        server.createContext("/to-undeclared", ex -> send(ex, 302, new byte[0], "https://evil.example.com/data.zip"));
        server.createContext("/to-file", ex -> send(ex, 302, new byte[0], "file:///etc/passwd"));
        server.createContext("/to-zip", ex -> send(ex, 302, new byte[0], "/data.zip"));
        server.createContext("/to-other-host", ex -> send(ex, 302, new byte[0], other + "/data.zip"));
        server.createContext("/loop", ex -> send(ex, 302, new byte[0], "/loop"));
        server.createContext("/slow", ex -> {
            record(ex);
            ex.sendResponseHeaders(200, 0); // 長さ不明（chunked）で少しずつ送る
            try (OutputStream out = ex.getResponseBody()) {
                for (int i = 0; i < 300; i++) {
                    out.write(new byte[1024]);
                    out.flush();
                    Thread.sleep(20);
                }
            } catch (InterruptedException | IOException ignore) {
                // 中止で切られる
            }
        });
        server.start();
        port = server.getAddress().getPort();
        base = "http://127.0.0.1:" + port;
        other = "http://localhost:" + port;
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private void record(HttpExchange ex) {
        String a = ex.getRequestHeaders().getFirst("Authorization");
        synchronized (auth) {
            auth.add(ex.getRequestHeaders().getFirst("Host").split(":")[0] + ex.getRequestURI().getPath() + " "
                    + (a == null ? "-" : a));
        }
    }

    private void send(HttpExchange ex, int code, byte[] body, String location) throws IOException {
        record(ex);
        if (location != null) {
            ex.getResponseHeaders().add("Location", location);
        }
        ex.sendResponseHeaders(code, body.length == 0 ? -1 : body.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(body);
        }
    }

    private PluginNetService service(long freeBytes) {
        ImportService fake = new ImportService(null, new StorageLayout(tmp.resolve("store"))) {
            @Override
            public ImportResult importPaths(List<String> paths, Progress progress) {
                imported.add(paths);
                existedOnImport.add(Files.exists(Path.of(paths.get(0))));
                return new ImportResult(3, 0, 0, 0, List.of(), List.of("1.2.840.1", "1.2.840.2"));
            }
        };
        return new PluginNetService(fake, tmp.resolve("work"),
                HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build(),
                new PluginNetPolicy(true), () -> freeBytes);
    }

    private static Status await(PluginNetService s, String id, Set<State> until) throws InterruptedException {
        for (int i = 0; i < 500; i++) {
            Status st = s.get(PLUGIN, id);
            if (until.contains(st.state())) {
                return st;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("終わらない: " + s.get(PLUGIN, id));
    }

    private static final Set<State> SETTLED = Set.of(State.DOWNLOADED, State.DONE, State.FAILED, State.CANCELLED);

    private long workFiles() throws IOException {
        Path w = tmp.resolve("work");
        if (!Files.exists(w)) {
            return 0;
        }
        try (Stream<Path> s = Files.list(w)) {
            return s.count();
        }
    }

    // ------------------------------------------------------------------ 検索・メタデータ

    @Test
    void 検索は本文と状態を返す_4xx_もそのまま返す() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        PluginNetService.Response r = s.request(PLUGIN, SPEC, base + "/api/search?q=ct", "application/json", null);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.contentType()).isEqualTo("application/json");
        assertThat(r.body()).isEqualTo("{\"hits\":[\"データ\"]}");
        assertThat(s.request(PLUGIN, SPEC, base + "/api/missing", null, null).status()).isEqualTo(404);
    }

    @Test
    void 大きすぎる応答は断る() {
        assertThatThrownBy(() -> service(Long.MAX_VALUE).request(PLUGIN, SPEC, base + "/api/huge", null, null))
                .isInstanceOf(Refused.class).hasMessageContaining("大きすぎます");
    }

    @Test
    void 宣言の無いプラグイン_宣言外のホストは断る_サーバーには届かない() {
        PluginNetService s = service(Long.MAX_VALUE);
        assertThatThrownBy(() -> s.request(PLUGIN, null, base + "/api/search", null, null)).isInstanceOf(Refused.class);
        NetworkSpec onlyOther = new NetworkSpec(List.of("zenodo.org"), null);
        assertThatThrownBy(() -> s.request(PLUGIN, onlyOther, base + "/api/search", null, null))
                .isInstanceOf(Refused.class).hasMessageContaining("宣言していない");
        assertThatThrownBy(() -> s.download(PLUGIN, onlyOther, base + "/data.zip", null, null)).isInstanceOf(Refused.class);
        assertThat(auth).isEmpty();
    }

    @Test
    void リダイレクト先も検査する() {
        PluginNetService s = service(Long.MAX_VALUE);
        assertThatThrownBy(() -> s.request(PLUGIN, SPEC, base + "/to-undeclared", null, null))
                .isInstanceOf(Refused.class).hasMessageContaining("宣言していない");
        assertThatThrownBy(() -> s.request(PLUGIN, SPEC, base + "/to-file", null, null)).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.request(PLUGIN, SPEC, base + "/loop", null, null))
                .isInstanceOf(Refused.class).hasMessageContaining("多すぎます");
    }

    // ------------------------------------------------------------------ 秘密

    @Test
    void 秘密は宣言した相手にだけ付ける_別のホストへ移ったら付けない() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        String grant = s.grant(PLUGIN, SPEC, "key", KEY);
        String header = "Basic " + Base64.getEncoder().encodeToString(KEY.getBytes(StandardCharsets.UTF_8));

        s.request(PLUGIN, SPEC, base + "/api/search", null, grant);
        assertThat(auth).containsExactly("127.0.0.1/api/search " + header);
        auth.clear();

        // 秘密の相手（127.0.0.1）から、宣言済みの別のホスト（localhost）へリダイレクト: 移った先には付けない
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/to-other-host", grant, null).jobId(), SETTLED);
        assertThat(st.state()).isEqualTo(State.DOWNLOADED);
        assertThat(auth).containsExactly("127.0.0.1/to-other-host " + header, "localhost/data.zip -");
        auth.clear();

        // 最初から別のホスト宛てなら付けない
        s.request(PLUGIN, SPEC, other + "/api/search", null, grant);
        assertThat(auth).containsExactly("localhost/api/search -");

        // 札・状態に秘密の値は出ない
        assertThat(grant).doesNotContain("s3cr3t");
        assertThat(st.toString()).doesNotContain("s3cr3t").doesNotContain(header);
    }

    @Test
    void 宣言に無い秘密_ほかのプラグインの札_でたらめな札は断る() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        assertThatThrownBy(() -> s.grant(PLUGIN, SPEC, "nope", KEY)).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.grant(PLUGIN, null, "key", KEY)).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.grant(PLUGIN, SPEC, "key", " ")).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.grant(PLUGIN, SPEC, "key", "a\r\nX-Injected: 1")).isInstanceOf(Refused.class);
        String grant = s.grant(PLUGIN, SPEC, "key", KEY);
        assertThatThrownBy(() -> s.request("vis-other", SPEC, base + "/api/search", null, grant)).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.request(PLUGIN, SPEC, base + "/api/search", null, "made-up")).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> s.download("vis-other", SPEC, base + "/data.zip", grant, null)).isInstanceOf(Refused.class);
        assertThat(auth).isEmpty();
    }

    // ------------------------------------------------------------------ 取得・照合・取り込み

    @Test
    void ZIP_を取得して照合し_取り込むと_UID_が返り_一時ファイルは残らない() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        byte[] zip = zipBytes();
        Expect exp = new Expect((long) zip.length, hex("SHA-256", zip).toUpperCase(), hex("MD5", zip));
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/to-zip", null, exp).jobId(), SETTLED);
        assertThat(st.state()).isEqualTo(State.DOWNLOADED);
        assertThat(st.kind()).isEqualTo("zip");
        assertThat(st.filename()).isEqualTo("data.zip");
        assertThat(st.receivedBytes()).isEqualTo(zip.length);
        assertThat(st.totalBytes()).isEqualTo(zip.length);
        assertThat(st.sha256()).isEqualTo(hex("SHA-256", zip));
        assertThat(st.md5()).isEqualTo(hex("MD5", zip));
        assertThat(workFiles()).isEqualTo(1);
        assertThat(imported).isEmpty(); // 取得しただけでは取り込まない

        s.importDownload(PLUGIN, st.jobId());
        Status done = await(s, st.jobId(), Set.of(State.DONE, State.FAILED, State.CANCELLED));
        assertThat(done.state()).isEqualTo(State.DONE);
        assertThat(done.importResult().imported()).isEqualTo(3);
        assertThat(done.importResult().studyInstanceUids()).containsExactly("1.2.840.1", "1.2.840.2");
        assertThat(existedOnImport).containsExactly(true);
        assertThat(workFiles()).isZero();
        // 2 回は取り込めない
        assertThatThrownBy(() -> s.importDownload(PLUGIN, st.jobId())).isInstanceOf(Refused.class);
        assertThat(imported).hasSize(1);
    }

    @Test
    void DICOM_の_1_ファイルも取り込める() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/scan.dcm", null, null).jobId(), SETTLED);
        assertThat(st.kind()).isEqualTo("dicom");
        s.importDownload(PLUGIN, st.jobId());
        assertThat(await(s, st.jobId(), Set.of(State.DONE, State.FAILED)).state()).isEqualTo(State.DONE);
    }

    @Test
    void チェックサムが違えば失敗にして_ファイルを消す() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        byte[] zip = zipBytes();
        for (Expect exp : List.of(new Expect(null, "0".repeat(64), null), new Expect(null, null, "0".repeat(32)),
                new Expect(null, hex("SHA-256", zip), "0".repeat(32)))) {
            Status st = await(s, s.download(PLUGIN, SPEC, base + "/data.zip", null, exp).jobId(), SETTLED);
            assertThat(st.state()).as(exp.toString()).isEqualTo(State.FAILED);
            assertThat(st.error()).contains("チェックサム");
            assertThat(workFiles()).isZero();
            assertThatThrownBy(() -> s.importDownload(PLUGIN, st.jobId())).isInstanceOf(Refused.class);
        }
        assertThat(imported).isEmpty();
    }

    @Test
    void 大きさが違えば失敗にする_長さ不明でも期待を超えたら止める() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/data.zip", null, new Expect(1999L, null, null)).jobId(), SETTLED);
        assertThat(st.state()).isEqualTo(State.FAILED);
        assertThat(st.error()).contains("大きさ");
        Status slow = await(s, s.download(PLUGIN, SPEC, base + "/slow", null, new Expect(4096L, null, null)).jobId(), SETTLED);
        assertThat(slow.state()).isEqualTo(State.FAILED);
        assertThat(slow.error()).contains("期待を超えました");
        assertThat(workFiles()).isZero();
    }

    @Test
    void 期待値の形が正しくなければ受け付けない() {
        PluginNetService s = service(Long.MAX_VALUE);
        for (Expect exp : List.of(new Expect(null, "abc", null), new Expect(null, null, "xyz"), new Expect(-1L, null, null))) {
            assertThatThrownBy(() -> s.download(PLUGIN, SPEC, base + "/data.zip", null, exp)).isInstanceOf(Refused.class);
        }
    }

    @Test
    void 空きが足りなければ断る() throws Exception {
        PluginNetService s = service(1000);
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/data.zip", null, null).jobId(), SETTLED);
        assertThat(st.state()).isEqualTo(State.FAILED);
        assertThat(st.error()).contains("空き容量");
        assertThat(workFiles()).isZero();
    }

    @Test
    void 取得できない_リダイレクト先が宣言外_は失敗にする() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        Status missing = await(s, s.download(PLUGIN, SPEC, base + "/api/missing", null, null).jobId(), SETTLED);
        assertThat(missing.state()).isEqualTo(State.FAILED);
        assertThat(missing.error()).contains("404");
        Status evil = await(s, s.download(PLUGIN, SPEC, base + "/to-undeclared", null, null).jobId(), SETTLED);
        assertThat(evil.state()).isEqualTo(State.FAILED);
        assertThat(evil.error()).contains("宣言していない");
        assertThat(workFiles()).isZero();
    }

    @Test
    void DICOM_でも_ZIP_でもないものは取り込めない_中止で片付く() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/notes.txt", null, null).jobId(), SETTLED);
        assertThat(st.state()).isEqualTo(State.DOWNLOADED);
        assertThat(st.kind()).isEqualTo("other");
        assertThatThrownBy(() -> s.importDownload(PLUGIN, st.jobId())).isInstanceOf(Refused.class);
        assertThat(workFiles()).isEqualTo(1);
        assertThat(s.cancel(PLUGIN, st.jobId()).state()).isEqualTo(State.CANCELLED);
        assertThat(workFiles()).isZero();
        assertThat(imported).isEmpty();
    }

    @Test
    void 取得の途中で中止できる() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        String id = s.download(PLUGIN, SPEC, base + "/slow", null, null).jobId();
        await(s, id, Set.of(State.DOWNLOADING));
        Thread.sleep(100);
        assertThat(s.activeCount()).isEqualTo(1);
        s.cancel(PLUGIN, id);
        Status st = await(s, id, SETTLED);
        assertThat(st.state()).isEqualTo(State.CANCELLED);
        assertThat(workFiles()).isZero();
        assertThat(s.activeCount()).isZero();
        assertThat(s.kind()).isEqualTo("pluginNet");
    }

    @Test
    void ほかのプラグインのジョブは見えず_触れない() throws Exception {
        PluginNetService s = service(Long.MAX_VALUE);
        Status st = await(s, s.download(PLUGIN, SPEC, base + "/data.zip", null, null).jobId(), SETTLED);
        assertThat(s.get("vis-other", st.jobId())).isNull();
        assertThat(s.cancel("vis-other", st.jobId())).isNull();
        assertThat(s.importDownload("vis-other", st.jobId())).isNull();
        assertThat(s.get(PLUGIN, st.jobId()).state()).isEqualTo(State.DOWNLOADED);
        assertThat(workFiles()).isEqualTo(1);
    }
}
