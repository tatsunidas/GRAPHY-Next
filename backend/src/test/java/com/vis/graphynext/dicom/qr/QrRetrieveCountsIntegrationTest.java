/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * 取得（C-MOVE）の結果を、実物の movescu と偽の Q/R SCP で確かめる。件数と失敗した UID が結果に載ること、
 * 相手がエラーの status を返したら（movescu の終了コードは 0 でも）失敗として扱うこと。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:qrretrievecounts;DB_CLOSE_DELAY=-1",
                "spring.profiles.active=standalone",
                "graphy.dicom.scp.enabled=false",
                "graphy.dicom.local-ae-title=GRAPHYNEXT"
        })
class QrRetrieveCountsIntegrationTest {

    @TempDir
    static Path tmp;

    static FakeQrScp peer;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
        peer = FakeQrScp.start("MOVEPEER", FakeQrScp.Behavior.NORMAL, false, true, 0, Set.of(), true,
                Set.of("GRAPHYNEXT"));
    }

    @AfterAll
    static void stop() {
        peer.close();
    }

    @Autowired
    QrRetrieveService retrieve;

    @BeforeAll
    static void check(@Autowired Dcm4cheTools t) {
        assumeTrue(t.isAvailable("movescu"), "dcm4che ツール未検出のためスキップ");
    }

    private QrRetrieveService.JobStatus run(String study) throws Exception {
        String id = retrieve.start("127.0.0.1", peer.port, "MOVEPEER", study, null, 6, false);
        for (int i = 0; i < 200; i++) {
            QrRetrieveService.JobStatus s = retrieve.status(id);
            if (s != null && s.done()) {
                return s;
            }
            Thread.sleep(100);
        }
        throw new AssertionError("取得が終わらない");
    }

    @Test
    void 一部が失敗した取得は_件数と失敗_UID_を結果に載せる() throws Exception {
        peer.moveScript = new FakeQrScp.MoveScript(0xB000, 3, 1, 2, List.of("1.2.3.4.5", "1.2.3.4.6"));
        QrRetrieveService.JobStatus s = run("2.25.100");
        assertTrue(s.done());
        assertNotNull(s.subOperations(), "件数が結果に載る");
        assertEquals(3, s.subOperations().completed());
        assertEquals(1, s.subOperations().failed());
        assertEquals(2, s.subOperations().warning());
        assertEquals(List.of("1.2.3.4.5", "1.2.3.4.6"), s.subOperations().failedSopUids());
    }

    @Test
    void 警告だけで失敗が0なら_失敗の件数は0() throws Exception {
        peer.moveScript = new FakeQrScp.MoveScript(0xB000, 4, 0, 2, List.of());
        QrRetrieveService.JobStatus s = run("2.25.101");
        assertTrue(s.success());
        assertEquals(0, s.subOperations().failed());
        assertEquals(2, s.subOperations().warning());
        assertTrue(s.subOperations().failedSopUids().isEmpty());
    }

    @Test
    void 件数を返さない相手では件数は不明のまま_成功する() throws Exception {
        peer.moveScript = null;
        QrRetrieveService.JobStatus s = run("2.25.102");
        assertTrue(s.success());
        assertNull(s.subOperations(), "件数を返さない相手は不明（0 件と読まない）");
    }

    @Test
    void 相手がエラーの_status_を返したら_終了コードが0でも失敗にする() throws Exception {
        peer.moveScript = new FakeQrScp.MoveScript(0xA702, 0, 3, 0, List.of("9.8.7"));
        QrRetrieveService.JobStatus s = run("2.25.103");
        assertFalse(s.success(), "a702H（資源不足で失敗）を、完了と偽らない");
        assertEquals("error", s.phase());
        assertNotNull(s.subOperations());
        assertEquals(3, s.subOperations().failed());
        assertEquals(List.of("9.8.7"), s.subOperations().failedSopUids());
    }
}
