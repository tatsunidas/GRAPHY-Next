/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import com.vis.graphynext.plugin.PluginManifest;
import com.vis.graphynext.plugin.PluginRegistry;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * <ul>
 *   <li>{@code POST /api/plugins/{id}/findings} … 実行 1 回と所見を足す（0 件も可）</li>
 *   <li>{@code GET  /api/ai-findings?seriesInstanceUid=} … 記録（古い順）</li>
 * </ul>
 * 更新・削除の口は作らない。
 */
@RestController
@Profile("standalone")
public class AiFindingController {

    private final PluginRegistry plugins;
    private final AiFindingService findings;

    public AiFindingController(PluginRegistry plugins, AiFindingService findings) {
        this.plugins = plugins;
        this.findings = findings;
    }

    @PostMapping("/api/plugins/{id}/findings")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> record(@PathVariable String id, @RequestBody AiFindingService.RecordRequest request) {
        // 出所はプラグインに名乗らせず、入っているマニフェストから取る
        PluginManifest m = plugins.manifests().stream().filter(x -> x.id().equals(id)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("そのプラグインはありません"));
        AiFindingRun run = findings.record(m.id(), m.version(), request);
        return Map.of("runId", run.getId(), "count", run.getFindingCount());
    }

    @GetMapping("/api/ai-findings")
    public List<AiFindingService.Run> list(@RequestParam(required = false) String seriesInstanceUid) {
        return findings.list(seriesInstanceUid);
    }
}
