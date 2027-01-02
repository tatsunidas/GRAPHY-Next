/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/**
 * Electron main だけが叩く口（{@link MainChannelFilter} が守る）。設計: fw/remote-compute-design.md §4.1。
 *
 * <p>レンダラ向けの口ではない。設定画面は IPC で main に頼み、main がここを叩く。
 */
@RestController
@Profile("standalone")
@RequestMapping("/api/internal/compute")
public class ComputeInternalController {

    private static final Logger log = LoggerFactory.getLogger(ComputeInternalController.class);
    private static final Duration TEST_TIMEOUT = Duration.ofSeconds(90);

    private final ComputeEndpointRegistry registry;
    private final ComputeConnectionTester tester;
    private final ComputeEgressService egress;
    private final ComputeJobRecovery recovery;
    private final InferenceService inference;
    private final ComputeJobRunner runner;

    public ComputeInternalController(ComputeEndpointRegistry registry, ComputeConnectionTester tester,
                                     ComputeEgressService egress, ComputeJobRecovery recovery,
                                     InferenceService inference, ComputeJobRunner runner) {
        this.registry = registry;
        this.tester = tester;
        this.egress = egress;
        this.recovery = recovery;
        this.inference = inference;
        this.runner = runner;
    }

    public record EndpointsBody(List<ComputeEndpointRegistry.Incoming> endpoints) {
    }

    /** 接続先を丸ごと入れ替える（トークン込み。メモリにだけ持つ）。 */
    @PutMapping("/endpoints")
    public ResponseEntity<Map<String, Object>> replace(@RequestBody EndpointsBody body) {
        List<String> problems = registry.replaceAll(body == null ? null : body.endpoints());
        if (!problems.isEmpty()) {
            log.warn("[compute] endpoints rejected: {}", problems);
            return ResponseEntity.badRequest().body(Map.of("ok", false, "problems", problems));
        }
        // 🔴 トークンはログに出さない（id と host だけ）
        log.info("[compute] endpoints registered: {}", registry.all().stream()
                .map(e -> e.id() + "=" + e.endpoint().base().getHost()).toList());
        // 前回の実行で計算機に残った作業フォルダを、登録された接続先で消す（ブロックしない）
        recovery.cleanupRemoteAsync();
        return ResponseEntity.ok(Map.of("ok", true, "count", registry.all().size()));
    }

    /**
     * 同意画面に出す全文（main が自分で取り直す。レンダラが渡した内容は使わない）。
     * 期限切れ・決定済みなら 404。
     */
    @GetMapping("/egress/{id}")
    public ResponseEntity<?> egressDetail(@PathVariable String id) {
        if (id.startsWith(InferenceService.TICKET_PREFIX)) {
            return inference.consentDetail(id).<ResponseEntity<?>>map(ResponseEntity::ok)
                    .orElse(ResponseEntity.notFound().build());
        }
        return egress.detail(id).<ResponseEntity<?>>map(ResponseEntity::ok).orElse(ResponseEntity.notFound().build());
    }

    public record DecisionBody(boolean approve, String contentHash, String via, Long shownMs) {
    }

    /** main の同意画面の結果。承認は見せた内容のハッシュと一致するときだけ通る。 */
    @PostMapping("/egress/{id}/decision")
    public ResponseEntity<Map<String, Object>> egressDecision(@PathVariable String id, @RequestBody DecisionBody body) {
        ConsentRoute route = body == null ? ConsentRoute.UNKNOWN : new ConsentRoute(body.via(), body.shownMs());
        if (id.startsWith(InferenceService.TICKET_PREFIX)) {
            return inference.decide(id, body != null && body.approve(), body == null ? null : body.contentHash(), route)
                    ? ResponseEntity.ok(Map.of("ok", true, "status", body.approve() ? "APPROVED" : "DENIED"))
                    : ResponseEntity.status(409).body(Map.of("ok", false, "error", "not-pending-or-changed"));
        }
        return egress.decide(id, body != null && body.approve(), body == null ? null : body.contentHash(), route)
                .<ResponseEntity<Map<String, Object>>>map(s -> ResponseEntity.ok(Map.of("ok", true, "status", s.name())))
                .orElse(ResponseEntity.status(409).body(Map.of("ok", false, "error", "not-pending-or-changed")));
    }

    /** 利用者が GPU の解放を選んだ（main が解放する直前に呼ぶ）。その計算機の実行中のジョブを失敗にする。 */
    @PostMapping("/endpoints/{id}/releasing")
    public Map<String, Object> releasing(@PathVariable String id) {
        return Map.of("ok", true, "jobs", runner.releasing(id));
    }

    /** 接続テスト。実行するコードは {@link ComputeConnectionTester#PROBE} の定数だけ。 */
    @PostMapping("/endpoints/{id}/test")
    public ComputeConnectionTester.Result test(@PathVariable String id) {
        ComputeConnectionTester.Result r = tester.test(id, TEST_TIMEOUT);
        log.info("[compute] connection test {}: ok={} stage={} {}ms", id, r.ok(), r.stage(), r.elapsedMs());
        return r;
    }
}
