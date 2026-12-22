/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PluginCallAuditControllerTest {

    private static Map<String, Object> ok() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("callerId", "vis-ai-orchestrator");
        m.put("targetId", "vis-monai");
        m.put("service", "segment_organs");
        m.put("capability", "segmentation.organs");
        m.put("contract", "1.0");
        m.put("ok", true);
        return m;
    }

    @Test
    void anythingOutsideTheClosedShapeIsRefusedAndNothingIsWritten(@TempDir Path dir) throws Exception {
        Path f = dir.resolve("audit.jsonl");
        var c = new PluginCallAuditController(f.toString(), new ObjectMapper());
        List<Map<String, Object>> bad = new java.util.ArrayList<>();
        for (String k : List.of("callerId", "targetId", "service", "capability", "contract", "ok")) {
            Map<String, Object> m = ok(); m.remove(k); bad.add(m);
        }
        Map<String, Object> extra = ok(); extra.put("patientName", "X"); bad.add(extra);          // 未知の項目（患者情報など）
        Map<String, Object> args = ok(); args.put("args", Map.of("organs", "lung")); bad.add(args); // 引数は受けない
        Map<String, Object> weird = ok(); weird.put("service", "Seg ment\n"); bad.add(weird);
        Map<String, Object> err = ok(); err.put("error", "fail: C:\\Users\\x"); bad.add(err);
        for (Map<String, Object> m : bad) assertEquals(400, c.audit(m).getStatusCode().value(), m.toString());
        assertFalse(Files.exists(f));
    }

    @Test
    void validEntryIsAppendedAsOneLine(@TempDir Path dir) throws Exception {
        Path f = dir.resolve("audit.jsonl");
        var c = new PluginCallAuditController(f.toString(), new ObjectMapper());
        assertEquals(204, c.audit(ok()).getStatusCode().value());
        Map<String, Object> e = ok(); e.put("ok", false); e.put("error", "contract-mismatch");
        assertEquals(204, c.audit(e).getStatusCode().value());
        List<String> lines = Files.readAllLines(f);
        assertEquals(2, lines.size());
        assertTrue(lines.get(0).contains("\"targetId\":\"vis-monai\"") && lines.get(1).contains("contract-mismatch"));
    }
}
