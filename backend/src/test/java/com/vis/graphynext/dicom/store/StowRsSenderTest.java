/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** STOW-RS の送信: 相手役は loopback の HTTP スタブ。応答の区分と、トークンの扱い（ヘッダのみ・URL に載せない）。 */
class StowRsSenderTest {

    @TempDir
    Path tmp;

    HttpServer server;
    final AtomicReference<String> auth = new AtomicReference<>();
    final AtomicReference<String> path = new AtomicReference<>();
    final AtomicReference<String> contentType = new AtomicReference<>();
    volatile int status = 200;
    volatile String body = "{}";

    String base() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/dicom-web";
    }

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            auth.set(ex.getRequestHeaders().getFirst("Authorization"));
            path.set(ex.getRequestURI().toString());
            contentType.set(ex.getRequestHeaders().getFirst("Content-Type"));
            ex.getRequestBody().readAllBytes();
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", "application/dicom+json");
            ex.sendResponseHeaders(status, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private List<Path> files(int n) throws Exception {
        List<Path> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            Path p = tmp.resolve("f" + i + ".dcm");
            Files.write(p, new byte[]{1, 2, 3, (byte) i});
            out.add(p);
        }
        return out;
    }

    private static final String PARTIAL = "{\"00081198\":{\"vr\":\"SQ\",\"Value\":[{\"00081150\":{\"vr\":\"UI\",\"Value\":[\"1.2.840.10008.5.1.4.1.1.2\"]},"
            + "\"00081155\":{\"vr\":\"UI\",\"Value\":[\"9.9.1\"]},\"00081197\":{\"vr\":\"US\",\"Value\":[43264]}}]},"
            + "\"00081199\":{\"vr\":\"SQ\",\"Value\":[{\"00081150\":{\"vr\":\"UI\",\"Value\":[\"1.2.840.10008.5.1.4.1.1.2\"]},"
            + "\"00081155\":{\"vr\":\"UI\",\"Value\":[\"9.9.2\"]}}]}}";

    @Test
    void 全件保存_トークンはヘッダにだけ載り_URLには載らない() throws Exception {
        StowRsSender.Result r = new StowRsSender().send(files(3), base(), "SECRET-TOKEN");
        assertEquals(3, r.stored());
        assertEquals(0, r.failed());
        assertEquals("Bearer SECRET-TOKEN", auth.get());
        assertEquals("/dicom-web/studies", path.get());
        assertFalse(path.get().contains("SECRET"));
        assertTrue(contentType.get().startsWith("multipart/related; type=\"application/dicom\""));
    }

    @Test
    void トークン無しなら認証ヘッダを付けない() throws Exception {
        new StowRsSender().send(files(1), base(), "  ");
        assertNull(auth.get());
    }

    @Test
    void 一部だけ受理_202_は_失敗_SOP_を理由つきで返す() throws Exception {
        status = 202;
        body = PARTIAL;
        StowRsSender.Result r = new StowRsSender().send(files(3), base(), null);
        assertEquals(1, r.failed());
        assertEquals(2, r.stored());
        assertEquals(List.of("9.9.1: 理由 a900"), r.failures());
    }

    @Test
    void 全件失敗_409_は_保存0() throws Exception {
        status = 409;
        body = "{}";
        StowRsSender.Result r = new StowRsSender().send(files(2), base(), null);
        assertEquals(0, r.stored());
        assertEquals(2, r.failed());
    }

    @Test
    void 認証エラー_401_は全件失敗で_原因を伝える() throws Exception {
        status = 401;
        StowRsSender.Result r = new StowRsSender().send(files(2), base(), "bad");
        assertEquals(0, r.stored());
        assertEquals(2, r.failed());
        assertTrue(r.messages().stream().anyMatch(m -> m.contains("認証")));
        assertFalse(String.join("\n", r.messages()).contains("bad"), "トークンをメッセージに出さない");
    }

    @Test
    void 接続できない宛先は全件失敗() throws Exception {
        int port = server.getAddress().getPort();
        server.stop(0);
        StowRsSender.Result r = new StowRsSender().send(files(2), "http://127.0.0.1:" + port, null);
        assertEquals(2, r.failed());
        assertEquals(0, r.stored());
    }

    @Test
    void 宛先_URL_の検査() {
        assertEquals(URI.create("https://pacs.example.org/dicom-web/studies"),
                StowRsSender.endpoint("https://pacs.example.org/dicom-web/"));
        assertEquals(URI.create("https://pacs.example.org/dicom-web/studies"),
                StowRsSender.endpoint("https://pacs.example.org/dicom-web/studies"));
        assertThrows(StowRsSender.InvalidTargetException.class, () -> StowRsSender.endpoint("http://pacs.example.org/x"));
        assertThrows(StowRsSender.InvalidTargetException.class, () -> StowRsSender.endpoint("https://u:p@pacs.example.org/x"));
        assertThrows(StowRsSender.InvalidTargetException.class, () -> StowRsSender.endpoint("https://pacs.example.org/x?token=abc"));
        assertThrows(StowRsSender.InvalidTargetException.class, () -> StowRsSender.endpoint("ftp://pacs.example.org/x"));
        assertThrows(StowRsSender.InvalidTargetException.class, () -> StowRsSender.endpoint(""));
        assertEquals(URI.create("http://localhost:8042/studies"), StowRsSender.endpoint("http://localhost:8042"));
    }
}
