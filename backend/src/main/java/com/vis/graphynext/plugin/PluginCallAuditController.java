/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * プラグイン間の呼び出し（H80）の監査。フロントが呼び出しのたびに 1 行だけ送り、{@code plugin-call-audit.jsonl} へ<b>追記</b>する。
 *
 * <p>残すのは「いつ・どのプラグインが・どのプラグインの・どのサービス（能力・契約の版）を・成功したか」だけ。
 * <b>引数・結果・画素・患者情報は受け取らない</b>（受け付ける項目を閉じた形で検査し、形が合わなければ 400）。
 */
@RestController
public class PluginCallAuditController {

    private static final Logger log = LoggerFactory.getLogger(PluginCallAuditController.class);
    private static final Pattern ID = Pattern.compile("^[a-z][a-z0-9-]{0,59}$");
    private static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9_]{0,39}$");
    private static final Pattern CONTRACT = Pattern.compile("^\\d{1,3}\\.\\d{1,3}$");
    private static final Pattern ERROR = Pattern.compile("^[a-z][a-z-]{0,30}$");

    private final Path file;
    private final ObjectMapper mapper;

    public PluginCallAuditController(@Value("${graphy.plugins.call-audit-file:plugin-call-audit.jsonl}") String file, ObjectMapper mapper) {
        this.file = Path.of(file);
        this.mapper = mapper;
    }

    @PostMapping("/api/plugins/call-audit")
    public ResponseEntity<Void> audit(@RequestBody Map<String, Object> body) {
        if (body == null || !body.keySet().stream().allMatch(k -> java.util.List.of("callerId", "targetId", "service", "capability", "contract", "ok", "error").contains(k))
                || !matches(ID, body.get("callerId")) || !matches(ID, body.get("targetId")) || !matches(NAME, body.get("service"))
                || !PluginServiceSpec.validCapability(body.get("capability") instanceof String c ? c : null)
                || !matches(CONTRACT, body.get("contract")) || !(body.get("ok") instanceof Boolean)
                || (body.get("error") != null && !matches(ERROR, body.get("error")))) {
            return ResponseEntity.badRequest().build();
        }
        ObjectNode line = mapper.createObjectNode().put("time", Instant.now().toString());
        for (String k : java.util.List.of("callerId", "targetId", "service", "capability", "contract")) line.put(k, (String) body.get(k));
        line.put("ok", (Boolean) body.get("ok"));
        if (body.get("error") != null) line.put("error", (String) body.get("error"));
        append(line);
        return ResponseEntity.noContent().build();
    }

    private static boolean matches(Pattern p, Object v) {
        return v instanceof String s && p.matcher(s).matches();
    }

    private synchronized void append(ObjectNode line) {
        try {
            Files.writeString(file, mapper.writeValueAsString(line) + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        } catch (IOException e) {
            log.error("[plugins] 呼び出しの監査ログに書けません ({}): {}", file.toAbsolutePath(), e.getMessage());
        }
    }
}
