/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.nio.file.Path;
import java.util.Map;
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
 * QR の C-FIND であいまい一致を要求する経路を、実物の findscu と偽の Q/R SCP で確かめる。
 * 受け入れる相手では警告が出ず、受け入れない相手では警告が出る（それでも問い合わせ自体は通常の照合で成功する）。
 * 要求しないときは、相手がどちらでも警告は出ない。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:qrfuzzy;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false",
                "graphy.dicom.local-ae-title=GRAPHYNEXT"
        })
class QrFuzzyIntegrationTest {

    @TempDir
    static Path tmp;

    static FakeQrScp accepting;
    static FakeQrScp refusing;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
        accepting = FakeQrScp.start("FZYES", FakeQrScp.Behavior.NORMAL, false, true, 0, Set.of(), false, null, 0, true);
        refusing = FakeQrScp.start("FZNO", FakeQrScp.Behavior.NORMAL, false, true, 0, Set.of(), false, null, 0, false);
    }

    @AfterAll
    static void stop() {
        accepting.close();
        refusing.close();
    }

    @Autowired
    DimseQrService qr;

    @BeforeAll
    static void check(@Autowired Dcm4cheTools t) {
        assumeTrue(t.isAvailable("findscu"), "dcm4che ツール未検出のためスキップ");
    }

    private DimseQrService.FuzzyRequest find(FakeQrScp peer, String aet, boolean fuzzy) throws Exception {
        var req = new DimseQrService.FuzzyRequest(fuzzy);
        var rows = qr.findStudiesForQr("127.0.0.1", peer.port, aet, Map.of("PatientName", "*yama*"), false, null, req);
        assertEquals(1, rows.size(), "問い合わせ自体は成功する");
        return req;
    }

    @Test
    void peerThatAcceptsFuzzy_noWarning() throws Exception {
        assertTrue(find(accepting, "FZYES", true).warnings().isEmpty());
    }

    @Test
    void peerThatRefusesFuzzy_warns_butTheQueryStillSucceeds() throws Exception {
        assertEquals(java.util.List.of(DimseQrService.FUZZY_REFUSED), find(refusing, "FZNO", true).warnings());
    }

    @Test
    void notRequested_neverWarns() throws Exception {
        assertFalse(find(refusing, "FZNO", false).warnings().contains(DimseQrService.FUZZY_REFUSED));
        assertTrue(find(accepting, "FZYES", false).warnings().isEmpty());
    }
}
