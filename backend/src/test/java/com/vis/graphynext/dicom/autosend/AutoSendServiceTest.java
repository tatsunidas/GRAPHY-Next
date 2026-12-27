/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.DicomStoreScu;
import com.vis.graphynext.settings.SettingsService;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * 自動返送: 実際の保管庫・H2・設定に対して、積む条件（作ったものだけ・設定オンのときだけ）と、
 * 送り手の分類（送れた／接続失敗／拒否）・待ちの倍増・上限を、偽の SCU で確かめる。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:autosend;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@ActiveProfiles("standalone")
class AutoSendServiceTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired AutoSendService service;
    @Autowired AutoSendItemRepository repo;
    @Autowired DicomStorageService storage;
    @Autowired SettingsService settings;

    private final AtomicLong now = new AtomicLong(1_000_000_000L);
    private DicomStoreScu scu;
    private int seq;

    @BeforeEach
    void reset() {
        repo.deleteAllInBatch();
        scu = mock(DicomStoreScu.class);
        // ゆらぎ 0.5 → 倍率 1.0 ちょうど（待ちの値を厳密に比べる）
        service.setForTest(scu, now::get, () -> 0.5);
        settings.putAll(Map.of(
                AutoSendService.AE_KEY, "",
                "dicom.remoteAes", "[{\"aeTitle\":\"DEST\",\"host\":\"127.0.0.1\",\"port\":11112,\"tls\":false},"
                        + "{\"aeTitle\":\"OTHER\",\"host\":\"127.0.0.1\",\"port\":11113,\"tls\":false}]"));
    }

    private String sopOf(String tag) {
        return "1.2.826.0.1.3680043.10.9001." + tag + "." + (++seq);
    }

    /** 保管庫へ 1 件入れる。generated は「作った」か「取り込み」かの区別。 */
    private String store(boolean generated) throws Exception {
        String sop = sopOf(generated ? "g" : "i");
        Attributes ds = DicomPhantomFactory.scImage("AS1", "1.2.3.autosend.st", "1.2.3.autosend.se", sop);
        Path f = DicomPhantomFactory.writeFile(Files.createTempFile("as", ".dcm"), ds, UID.ExplicitVRLittleEndian);
        if (generated) {
            storage.ingest(f, true);
        } else {
            storage.ingest(f);
        }
        return sop;
    }

    private void on(String ae) {
        settings.putAll(Map.of(AutoSendService.AE_KEY, ae));
    }

    private static DicomStoreScu.BatchResult sentOf(String sop) {
        return new DicomStoreScu.BatchResult(1, 1, 0, List.of(), List.of(sop), List.of(), false);
    }

    @Test
    void オフのあいだは作ったものも積まない() throws Exception {
        store(true);
        assertEquals(0, repo.count());
    }

    @Test
    void 取り込みは積まない_作ったものだけ積む() throws Exception {
        on("DEST");
        store(false);
        assertEquals(0, repo.count(), "取り込み（generated=false）は積まない");
        String sop = store(true);
        assertEquals(1, repo.count());
        AutoSendItem it = repo.findById(sop).orElseThrow();
        assertEquals("DEST", it.getAeTitle());
        assertEquals(AutoSendItem.PENDING, it.getState());
    }

    @Test
    void 送れたら待ちから消え_状態に反映される() throws Exception {
        on("DEST");
        String sop = store(true);
        when(scu.storeAll(eq("127.0.0.1"), eq(11112), eq("DEST"), anyString(), anyList(), any(), any(), any(), any())).thenReturn(sentOf(sop));
        service.runOnce();
        assertEquals(0, repo.count());
        AutoSendService.Status st = service.status();
        assertEquals(0, st.pending());
        assertTrue(st.lastSentAt() > 0);
        assertFalse(st.stalled());
    }

    @Test
    void 接続失敗は待ちが倍々で上限は1時間_諦めない() throws Exception {
        on("DEST");
        String sop = store(true);
        when(scu.storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any()))
                .thenReturn(new DicomStoreScu.BatchResult(1, 0, 1, List.of("接続失敗: ConnectException: refused"),
                        List.of(), List.of(), true));
        long[] expected = {30_000, 60_000, 120_000};
        for (long w : expected) {
            service.runOnce();
            AutoSendItem it = repo.findById(sop).orElseThrow();
            assertEquals(AutoSendItem.PENDING, it.getState());
            assertEquals(now.get() + w, it.getNextAttemptAt());
            assertTrue(it.getLastError().contains("接続失敗"));
            now.set(it.getNextAttemptAt());
        }
        // 十分に失敗を重ねても 1 時間で頭打ち
        AutoSendItem it = repo.findById(sop).orElseThrow();
        it.setAttempts(20);
        repo.save(it);
        service.runOnce();
        assertEquals(now.get() + AutoSendService.BACKOFF_MAX_MS, repo.findById(sop).orElseThrow().getNextAttemptAt());
    }

    @Test
    void 期限前は送らない() throws Exception {
        on("DEST");
        store(true);
        when(scu.storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any()))
                .thenReturn(new DicomStoreScu.BatchResult(1, 0, 1, List.of("接続失敗: x"), List.of(), List.of(), true));
        service.runOnce();
        service.runOnce(); // 時計は進めていない＝期限前
        verify(scu, times(1)).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
    }

    @Test
    void 拒否はREJECTEDで自動では再試行しない_今すぐ再送で再び試す() throws Exception {
        on("DEST");
        String sop = store(true);
        when(scu.storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any()))
                .thenReturn(new DicomStoreScu.BatchResult(1, 0, 1, List.of("status 0xc000: " + sop),
                        List.of(), List.of(sop), false));
        service.runOnce();
        assertEquals(AutoSendItem.REJECTED, repo.findById(sop).orElseThrow().getState());
        assertTrue(repo.findById(sop).orElseThrow().getLastError().contains("0xc000"));
        now.addAndGet(10 * 3_600_000L);
        service.runOnce();
        verify(scu, times(1)).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
        assertEquals(1, service.status().rejected());

        when(scu.storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any()))
                .thenReturn(sentOf(sop));
        assertEquals(1, service.retryNow());
        service.runOnce();
        assertEquals(0, repo.count());
    }

    @Test
    void 送る前に消されたファイルは待ちから外し_送らない() throws Exception {
        on("DEST");
        String sop = store(true);
        Files.delete(storage.resolveInstanceFile(sop));
        service.runOnce();
        assertEquals(0, repo.count());
        verify(scu, never()).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
    }

    @Test
    void 送信先を替えると古い待ちは新しい相手へ送らない() throws Exception {
        on("DEST");
        String sop = store(true);
        on("OTHER");
        service.runOnce();
        verify(scu, never()).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
        assertEquals(AutoSendService.OTHER_DEST_MSG, repo.findById(sop).orElseThrow().getLastError());
    }

    @Test
    void 送信先が一覧に無ければ理由を残して待つ() throws Exception {
        on("DEST");
        String sop = store(true);
        settings.putAll(Map.of("dicom.remoteAes", "[]"));
        service.runOnce();
        AutoSendItem it = repo.findById(sop).orElseThrow();
        assertEquals(AutoSendItem.PENDING, it.getState());
        assertTrue(it.getLastError().contains("DEST"));
        verify(scu, never()).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
    }

    @Test
    void オフにすると送らず_待ちは残る() throws Exception {
        on("DEST");
        store(true);
        on("");
        service.runOnce();
        verify(scu, never()).storeAll(anyString(), org.mockito.ArgumentMatchers.anyInt(), anyString(), anyString(), anyList(), any(), any(), any(), any());
        assertEquals(1, repo.count());
        assertFalse(service.status().enabled());
    }

    @Test
    void 五分以上送れていなければ滞留と判定し_待ちを消せる() throws Exception {
        on("DEST");
        store(true);
        assertFalse(service.status().stalled(), "積んだ直後は正常な待ち");
        now.addAndGet(AutoSendService.STALL_MS + 1);
        assertTrue(service.status().stalled());
        assertEquals(1, service.clear());
        assertEquals(0, repo.count());
        assertFalse(service.status().stalled());
        assertNull(service.status().lastError());
        assertNotNull(service.status());
    }
}
