/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.activity.BusyStudies;
import com.vis.graphynext.dicom.DicomRemoteAeService;
import com.vis.graphynext.settings.SettingsService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** レシピの保存の検証・照会・実行の状態遷移を、取り寄せ・送信を偽物にして確かめる（負例が中心）。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:recipesvc;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
class RecipeServiceTest {

    private static final ZoneId Z = ZoneId.of("Asia/Tokyo");
    private static final Clock CLOCK = Clock.fixed(LocalDateTime.parse("2026-12-14T09:00:00").atZone(Z).toInstant(), Z);

    @Autowired SettingsService settings;
    @Autowired DicomRemoteAeService remoteAes;
    @Autowired ObjectMapper mapper;

    FakeRecipeIo io;
    RecipeService svc;
    RecipeRunService runs;

    @BeforeEach
    void setUp() {
        settings.deleteByPrefix("recipe.");
        setAes("PACS", "DEST", "OTHER");
        io = new FakeRecipeIo();
        svc = new RecipeService(settings, remoteAes, mapper, io, CLOCK);
        runs = new RecipeRunService(svc, io);
        runs.setBusyStudies(new BusyStudies());
    }

    private void setAes(String... names) {
        StringBuilder sb = new StringBuilder("[");
        int port = 11112;
        for (String n : names) {
            sb.append(sb.length() > 1 ? "," : "").append("{\"aeTitle\":\"").append(n)
                    .append("\",\"host\":\"127.0.0.1\",\"port\":").append(port++).append(",\"tls\":false}");
        }
        settings.putAll(Map.of("dicom.remoteAes", sb.append("]").toString()));
    }

    private static Recipe recipe(String name, String src, String dst) {
        return new Recipe("", name, src, dst, null, new Recipe.DateRange("today", null), false);
    }

    private Recipe saved() throws Exception {
        return svc.replaceAll(List.of(recipe("朝の CT", "PACS", "DEST"))).get(0);
    }

    private static void code(int status, String code, ThrowingRunnable r) {
        RecipeService.RecipeException e = assertThrows(RecipeService.RecipeException.class, r::run);
        assertEquals(code, e.getMessage());
        assertEquals(status, e.status);
    }

    interface ThrowingRunnable {
        void run() throws Exception;
    }

    private RecipeRunService.Status await(String id) throws Exception {
        long end = System.currentTimeMillis() + 10_000;
        RecipeRunService.Status s;
        do {
            s = runs.get(id);
            if (s.state() != RecipeRunService.State.QUEUED && s.state() != RecipeRunService.State.RUNNING) {
                return s;
            }
            Thread.sleep(10);
        } while (System.currentTimeMillis() < end);
        throw new AssertionError("終わらない: " + s);
    }

    private static List<String> uids(int n) {
        return FakeRecipeIo.rows(n).stream().map(r -> r.studyInstanceUid()).toList();
    }

    @Test
    void 保存_採番と往復() throws Exception {
        Recipe r = saved();
        assertTrue(r.id().matches("rcp_[0-9a-f]{16}"), r.id());
        assertEquals(List.of(r), svc.list());
        // id を持って再保存すると同じ id のまま
        assertEquals(r.id(), svc.replaceAll(List.of(r)).get(0).id());
    }

    @Test
    void 保存の負例() throws Exception {
        code(400, "source-equals-dest", () -> svc.replaceAll(List.of(recipe("a", "PACS", "PACS"))));
        code(400, "ae-not-registered", () -> svc.replaceAll(List.of(recipe("a", "PACS", "NOPE"))));
        code(400, "ae-not-registered", () -> svc.replaceAll(List.of(recipe("a", "NOPE", "DEST"))));
        code(400, "invalid-name", () -> svc.replaceAll(List.of(recipe("  ", "PACS", "DEST"))));
        code(400, "invalid-name", () -> svc.replaceAll(List.of(recipe("x".repeat(61), "PACS", "DEST"))));
        code(400, "duplicate-name", () -> svc.replaceAll(List.of(recipe("a", "PACS", "DEST"), recipe("a", "PACS", "OTHER"))));
        code(400, "duplicate-id", () -> svc.replaceAll(List.of(
                new Recipe("rcp_0123456789abcdef", "a", "PACS", "DEST", null, new Recipe.DateRange("any", null), false),
                new Recipe("rcp_0123456789abcdef", "b", "PACS", "DEST", null, new Recipe.DateRange("any", null), false))));
        code(400, "invalid-id", () -> svc.replaceAll(List.of(
                new Recipe("x", "a", "PACS", "DEST", null, new Recipe.DateRange("any", null), false))));
        code(400, "invalid-days", () -> svc.replaceAll(List.of(new Recipe("", "a", "PACS", "DEST", null,
                new Recipe.DateRange("pastDays", 0), false))));
        code(400, "invalid-days", () -> svc.replaceAll(List.of(new Recipe("", "a", "PACS", "DEST", null,
                new Recipe.DateRange("pastDays", 31), false))));
        code(400, "invalid-date-range", () -> svc.replaceAll(List.of(new Recipe("", "a", "PACS", "DEST", null,
                new Recipe.DateRange("tomorrow", null), false))));
        code(400, "invalid-modality", () -> svc.replaceAll(List.of(new Recipe("", "a", "PACS", "DEST", "C T;",
                new Recipe.DateRange("any", null), false))));
        assertEquals(List.of(), svc.list(), "弾かれたものは保存されない");
    }

    @Test
    void 検査日の条件はDICOMの範囲になる() throws Exception {
        assertEquals("20261214-20261214", svc.studyDateRange(new Recipe.DateRange("today", null)));
        assertEquals("20261213-20261213", svc.studyDateRange(new Recipe.DateRange("yesterday", null)));
        assertEquals("20261212-20261214", svc.studyDateRange(new Recipe.DateRange("pastDays", 3)));
        assertNull(svc.studyDateRange(new Recipe.DateRange("any", null)));
        Recipe r = svc.replaceAll(List.of(new Recipe("", "a", "PACS", "DEST", "ct", new Recipe.DateRange("pastDays", 3),
                false))).get(0);
        io.rows = FakeRecipeIo.rows(1);
        svc.preview(r.id());
        assertEquals("20261212-20261214", io.lastRange);
        assertEquals("CT", io.lastModality);
    }

    @Test
    void 照会の負例とデータが動かないこと() throws Exception {
        Recipe r = saved();
        code(404, "unknown-recipe", () -> svc.preview("rcp_ffffffffffffffff"));
        io.rows = List.of();
        code(409, "no-studies", () -> svc.preview(r.id()));
        io.rows = FakeRecipeIo.rows(21);
        code(409, "too-many", () -> svc.preview(r.id()));
        io.rows = FakeRecipeIo.rows(20);
        assertEquals(20, svc.preview(r.id()).total(), "ちょうど 20 件は通る");
        io.findFailure = new java.io.IOException("down");
        code(502, "query-failed", () -> svc.preview(r.id()));
        io.findFailure = null;
        settings.putAll(Map.of("dicom.remoteAes", "[{\"aeTitle\":\"PACS\",\"host\":\"127.0.0.1\",\"port\":1,\"tls\":false}]"));
        code(409, "destination-missing", () -> svc.preview(r.id()));
        assertTrue(io.retrieved.isEmpty() && io.sent.isEmpty(), "preview は取り寄せも送信もしない");
    }

    @Test
    void 通常の実行は検査ごとに取り寄せて送り_DONEになる() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(3);
        RecipeRunService.Status st = runs.start(r.id(), uids(3));
        assertEquals(3, st.total());
        RecipeRunService.Status end = await(st.runId());
        assertEquals(RecipeRunService.State.DONE, end.state());
        assertEquals(3, end.retrieved());
        assertEquals(3, end.sent());
        assertEquals(0, end.failed());
        assertNull(end.error());
        assertEquals(uids(3), io.sent);
    }

    @Test
    void 実行の負例_preview外のUIDと件数() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(2);
        code(400, "not-in-preview", () -> runs.start(r.id(), List.of("1.2.t.0", "9.9.9")));
        code(400, "invalid-request", () -> runs.start(r.id(), List.of()));
        code(400, "invalid-request", () -> runs.start(r.id(), null));
        code(400, "invalid-request", () -> runs.start(r.id(), uids(21)));
        io.rows = FakeRecipeIo.rows(21);
        code(409, "too-many", () -> runs.start(r.id(), uids(2)));
        assertTrue(io.retrieved.isEmpty(), "弾いた実行は何も動かさない");
        // 弾いたあとで、同時実行の枠が残っていない
        io.rows = FakeRecipeIo.rows(1);
        assertNotNull(runs.start(r.id(), uids(1)));
    }

    @Test
    void 実行は同時に1件() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(1);
        io.retrieveGate = new CountDownLatch(1);
        RecipeRunService.Status first = runs.start(r.id(), uids(1));
        code(409, "busy", () -> runs.start(r.id(), uids(1)));
        io.retrieveGate.countDown();
        assertEquals(RecipeRunService.State.DONE, await(first.runId()).state());
        assertNotNull(runs.start(r.id(), uids(1)), "終われば次を受ける");
    }

    @Test
    void 中止後は取り寄せも送信も増えない() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(3);
        io.sendBlocksUntilCancel = true;
        RecipeRunService.Status st = runs.start(r.id(), uids(3));
        assertTrue(io.sendEntered.await(5, java.util.concurrent.TimeUnit.SECONDS));
        runs.cancel(st.runId());
        RecipeRunService.Status end = await(st.runId());
        assertEquals(RecipeRunService.State.CANCELLED, end.state());
        assertEquals(1, end.retrieved());
        assertEquals(0, end.sent(), "中止で止まった送信は、成功に数えない");
        Thread.sleep(300);
        assertEquals(1, io.retrieved.size(), "中止のあとで次の検査を取り寄せない");
        assertEquals(end, runs.get(st.runId()));
        assertEquals(0, runs.activeCount());
    }

    @Test
    void 取り寄せの失敗は検査単位で数え_一部成功ならINCOMPLETE_全部ならFAILED() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(3);
        io.retrieveFails.add("1.2.t.1");
        RecipeRunService.Status a = await(runs.start(r.id(), uids(3)).runId());
        assertEquals(RecipeRunService.State.INCOMPLETE, a.state());
        assertEquals(2, a.sent());
        assertEquals(1, a.failed());
        assertEquals("retrieve-failed", a.error());
        assertTrue(!io.sent.contains("1.2.t.1"), "取り寄せられなかった検査は送らない");

        io.retrieveFails.addAll(uids(3));
        RecipeRunService.Status b = await(runs.start(r.id(), uids(3)).runId());
        assertEquals(RecipeRunService.State.FAILED, b.state());
        assertEquals(0, b.sent());
        assertEquals(3, b.failed());
        assertEquals("retrieve-failed", b.error());
    }

    @Test
    void 送り先が止まっていれば_connect_failedで残りを待たずに止める() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(3);
        for (String u : uids(3)) {
            io.sendResults.put(u, new RecipeIo.SendResult(0, 0, 0, false, "connect-failed"));
        }
        RecipeRunService.Status s = await(runs.start(r.id(), uids(3)).runId());
        assertEquals(RecipeRunService.State.FAILED, s.state());
        assertEquals("connect-failed", s.error());
        assertEquals(1, io.retrieved.size(), "届かないと分かったら次の検査を取り寄せない");
    }

    @Test
    void 途中で止まった送信はINCOMPLETE() throws Exception {
        Recipe r = saved();
        io.rows = FakeRecipeIo.rows(2);
        io.sendResults.put("1.2.t.1", new RecipeIo.SendResult(2, 1, 1, false, null));
        RecipeRunService.Status s = await(runs.start(r.id(), uids(2)).runId());
        assertEquals(RecipeRunService.State.INCOMPLETE, s.state());
        assertEquals(1, s.sent());
        assertEquals(1, s.failed());
        assertEquals("send-failed", s.error());
    }
}
