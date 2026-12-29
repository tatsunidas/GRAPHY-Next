/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.JsonNode;
import com.vis.graphynext.aimodel.AiModelService;
import com.vis.graphynext.plugin.PluginManifest;
import com.vis.graphynext.plugin.PluginRegistry;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 推論サーバーの口。画像を送ってよいかは main が自分の窓で聞く（{@link ComputeInternalController} の札の口）。
 * プラグインの権限は外部の計算機と同じ {@code remote-compute}。
 * {@code /api/inference/interactive} は本体の画面（点・箱・なぞりでマスクを作る）が使う口で、
 * 送る前の同意と監査はプラグインの口と同じ。
 */
@RestController
@Profile("standalone")
public class InferenceController {

    private final PluginRegistry plugins;
    private final InferenceService inference;
    private final InferenceServerRegistry servers;
    private final com.fasterxml.jackson.databind.ObjectMapper mapper;
    private final AiModelService models;

    public InferenceController(PluginRegistry plugins, InferenceService inference, InferenceServerRegistry servers,
                               com.fasterxml.jackson.databind.ObjectMapper mapper, AiModelService models) {
        this.models = models;
        this.mapper = mapper;
        this.plugins = plugins;
        this.inference = inference;
        this.servers = servers;
    }

    public record ServersBody(List<InferenceServerRegistry.Incoming> servers) {
    }

    /** main だけ（{@link MainChannelFilter}）。 */
    @PutMapping("/api/internal/inference/servers")
    public ResponseEntity<Map<String, Object>> replace(@RequestBody ServersBody body) {
        List<String> problems = servers.replaceAll(body == null ? null : body.servers());
        return problems.isEmpty()
                ? ResponseEntity.ok(Map.of("ok", true))
                : ResponseEntity.badRequest().body(Map.of("ok", false, "problems", problems));
    }

    /** main の「接続を確かめる」。画像は送らない。 */
    @PostMapping("/api/internal/inference/servers/{id}/test")
    public Map<String, Object> test(@PathVariable String id) {
        InferenceServerRegistry.Entry e = servers.get(id).orElseThrow(() -> new InferenceException("unknown-server"));
        long t0 = System.currentTimeMillis();
        InferenceService.Status s = inference.statusOf(e);
        long ms = System.currentTimeMillis() - t0;
        Map<String, Object> out = new java.util.LinkedHashMap<>();
        out.put("ok", !s.state().equals("unreachable") && !s.state().equals("unauthorized"));
        out.put("state", s.state());
        out.put("elapsedMs", ms);
        out.put("gpu", s.gpu());
        if (Boolean.TRUE.equals(out.get("ok"))) {
            if (InferenceServerRegistry.NNINTERACTIVE.equals(e.kind())) {
                var c = new NnInteractiveClient(e, mapper).capabilities();
                out.put("models", List.of());
                out.put("license", c.license());
                out.put("version", c.version());
            } else {
                var info = new MonaiLabelClient(e, mapper).info();
                out.put("models", List.copyOf(info.models().keySet()));
                out.put("version", info.version());
            }
        }
        return out;
    }

    @GetMapping("/api/inference/status")
    public List<InferenceService.Status> status() {
        return inference.status();
    }

    @GetMapping("/api/inference/servers")
    public List<InferenceService.ServerRef> list() {
        return servers.all().stream().map(e -> new InferenceService.ServerRef(e.id(), e.label(), e.kind())).toList();
    }

    /** @param model 使うモデルの申告。省略可 */
    public record CreateBody(String serverId, String studyUid, String seriesUid, AiModelService.Declaration model) {
    }

    @PostMapping("/api/plugins/{id}/inference/sessions")
    public ResponseEntity<?> prepare(@PathVariable String id, @RequestBody CreateBody b) {
        PluginManifest m = allowed(id);
        // 「確認済みだけ使う」で使えないモデルは、サーバーに触る前・画像を用意する前に断る
        AiModelService.Declared model = null;
        if (b.model() != null) {
            try {
                model = models.declare(m.id(), b.model());
            } catch (AiModelService.BadDeclaration e) {
                throw new InferenceException("bad-model");
            }
            if (!model.allowed()) {
                return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY)
                        .body(Map.of("ok", false, "error", "model-not-confirmed", "model", model));
            }
        }
        return ResponseEntity.ok(inference.prepare(m.id(), m.name(), b.serverId(), b.studyUid(), b.seriesUid(), model));
    }

    @PostMapping("/api/plugins/{id}/inference/sessions/{sid}/open")
    public InferenceService.Opened open(@PathVariable String id, @PathVariable String sid) {
        allowed(id);
        return inference.open(id, sid);
    }

    public record PointBody(double[] lps, Boolean include) {
    }

    @PostMapping("/api/plugins/{id}/inference/sessions/{sid}/point")
    public InferenceService.Outcome point(@PathVariable String id, @PathVariable String sid,
                                          @RequestBody PointBody b) {
        allowed(id);
        return inference.point(id, sid, b.lps(), b.include() == null || b.include());
    }

    public record BoxBody(double[] fromLps, double[] toLps, Boolean include) {
    }

    @PostMapping("/api/plugins/{id}/inference/sessions/{sid}/box")
    public InferenceService.Outcome box(@PathVariable String id, @PathVariable String sid, @RequestBody BoxBody b) {
        allowed(id);
        return inference.box(id, sid, b.fromLps(), b.toLps(), b.include() == null || b.include());
    }

    public record InferBody(String model, JsonNode params, String output, List<InferenceService.Label> labels) {
    }

    @PostMapping("/api/plugins/{id}/inference/sessions/{sid}/infer")
    public InferenceService.Outcome infer(@PathVariable String id, @PathVariable String sid, @RequestBody InferBody b) {
        allowed(id);
        return inference.infer(id, sid, b.model(), b.params(), b.output(), b.labels());
    }

    @GetMapping(value = "/api/plugins/{id}/inference/sessions/{sid}/results/{rid}",
            produces = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public byte[] data(@PathVariable String id, @PathVariable String sid, @PathVariable String rid) {
        allowed(id);
        return inference.data(id, sid, rid);
    }

    @DeleteMapping("/api/plugins/{id}/inference/sessions/{sid}")
    public Map<String, Object> close(@PathVariable String id, @PathVariable String sid) {
        inference.close(id, sid);
        return Map.of("ok", true);
    }

    // ── 本体の画面の対話型セッション（nnInteractive）───────────────

    public record InteractiveBody(String serverId, String studyUid, String seriesUid) {
    }

    @PostMapping("/api/inference/interactive/sessions")
    public InferenceService.Prepared prepareInteractive(@RequestBody InteractiveBody b) {
        if (servers.get(b.serverId()).map(e -> !InferenceServerRegistry.NNINTERACTIVE.equals(e.kind())).orElse(true)) {
            throw new InferenceException("unknown-server");
        }
        return inference.prepare(InferenceService.CORE_OWNER, InferenceService.CORE_NAME, b.serverId(), b.studyUid(),
                b.seriesUid());
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/open")
    public InferenceService.Opened openInteractive(@PathVariable String sid) {
        return inference.open(InferenceService.CORE_OWNER, sid);
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/point")
    public InferenceService.Outcome interactivePoint(@PathVariable String sid, @RequestBody PointBody b) {
        return inference.point(InferenceService.CORE_OWNER, sid, b.lps(), b.include() == null || b.include());
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/box")
    public InferenceService.Outcome interactiveBox(@PathVariable String sid, @RequestBody BoxBody b) {
        return inference.box(InferenceService.CORE_OWNER, sid, b.fromLps(), b.toLps(),
                b.include() == null || b.include());
    }

    /** @param path なぞった点の列（患者座標 mm）。1 枚の面内 */
    public record ScribbleBody(double[][] path, Boolean include) {
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/scribble")
    public InferenceService.Outcome interactiveScribble(@PathVariable String sid, @RequestBody ScribbleBody b) {
        return inference.scribble(InferenceService.CORE_OWNER, sid, b.path(), b.include() == null || b.include());
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/undo")
    public InferenceService.Undone interactiveUndo(@PathVariable String sid) {
        return inference.undo(InferenceService.CORE_OWNER, sid);
    }

    @PostMapping("/api/inference/interactive/sessions/{sid}/reset")
    public InferenceService.Outcome interactiveReset(@PathVariable String sid) {
        return inference.reset(InferenceService.CORE_OWNER, sid);
    }

    @GetMapping("/api/inference/interactive/sessions/{sid}/alive")
    public Map<String, Object> interactiveAlive(@PathVariable String sid) {
        inference.alive(InferenceService.CORE_OWNER, sid);
        return Map.of("ok", true);
    }

    @GetMapping(value = "/api/inference/interactive/sessions/{sid}/mask",
            produces = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public byte[] interactiveMask(@PathVariable String sid) {
        return inference.data(InferenceService.CORE_OWNER, sid, "mask");
    }

    @DeleteMapping("/api/inference/interactive/sessions/{sid}")
    public Map<String, Object> closeInteractive(@PathVariable String sid) {
        inference.close(InferenceService.CORE_OWNER, sid);
        return Map.of("ok", true);
    }

    private PluginManifest allowed(String id) {
        PluginManifest m = plugins.manifests().stream().filter(x -> x.id().equals(id)).findFirst()
                .orElseThrow(() -> new InferenceException("unknown-plugin"));
        if (m.permissions() == null || !m.permissions().contains(ComputeEgressController.PERMISSION)) {
            throw new InferenceException("permission-denied");
        }
        return m;
    }

    @ExceptionHandler(InferenceException.class)
    ResponseEntity<Map<String, Object>> refused(InferenceException e) {
        HttpStatus s = switch (e.reason()) {
            case "permission-denied" -> HttpStatus.FORBIDDEN;
            case "unknown-plugin", "unknown-server", "unknown-session", "unknown-result" -> HttpStatus.NOT_FOUND;
            default -> HttpStatus.UNPROCESSABLE_ENTITY;
        };
        return ResponseEntity.status(s).body(Map.of("ok", false, "error", e.reason()));
    }

    @ExceptionHandler(ComputeDatasetService.DatasetRefused.class)
    ResponseEntity<Map<String, Object>> refused(ComputeDatasetService.DatasetRefused e) {
        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(Map.of("ok", false, "error", e.reason()));
    }
}
