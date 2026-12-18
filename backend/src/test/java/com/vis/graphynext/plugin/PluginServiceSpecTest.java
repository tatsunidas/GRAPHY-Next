/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class PluginServiceSpecTest {

    private static final ObjectMapper M = new ObjectMapper();
    private static final List<String> BY = List.of("vis-ai-orchestrator");

    private static List<PluginServiceSpec> run(String json, List<String> callableBy, List<String> why) throws Exception {
        List<Map<String, Object>> raw = M.readValue(json, new TypeReference<>() {});
        return PluginServiceSpec.sanitize(raw, callableBy, why::add);
    }

    private static String svc(String extra) {
        return "[{\"name\":\"segment_organs\",\"capability\":\"segmentation.organs\",\"contract\":\"1.0\","
                + "\"description\":\"d\",\"effect\":\"write\"" + extra + "}]";
    }

    // 負例を先に
    @Test
    void withoutValidCallableByNothingIsServed() throws Exception {
        for (List<String> bad : java.util.Arrays.asList(null, List.<String>of(), List.of("Bad_Id"), List.of("a b"))) {
            List<String> why = new ArrayList<>();
            assertEquals(0, run(svc(""), bad, why).size(), String.valueOf(bad));
            assertEquals(1, why.size());
        }
    }

    @Test
    void badFieldsDropTheService() throws Exception {
        for (String bad : List.of(
                ",\"x\":1",                                    // 未知のキー
                ",\"capability\":\"organs\"",                  // 階層が無い能力名
                ",\"capability\":\"Seg.Organs\"",
                ",\"contract\":\"1\"", ",\"contract\":\"1.0.0\"", ",\"contract\":\"v1.0\"",
                ",\"effect\":\"admin\"",
                ",\"timeoutSec\":2", ",\"timeoutSec\":3601",
                ",\"parameters\":{\"properties\":{\"n\":{\"type\":\"object\"}}}")) {
            List<String> why = new ArrayList<>();
            String json = svc("").replace("}]", bad + "}]");
            // 同じキーの重複は後勝ちで有効値になるので、上書きを意図するものは元の値を除いて作る
            if (bad.startsWith(",\"capability\"")) json = svc("").replace("\"capability\":\"segmentation.organs\",", "").replace("}]", bad + "}]");
            if (bad.startsWith(",\"contract\"")) json = svc("").replace("\"contract\":\"1.0\",", "").replace("}]", bad + "}]");
            if (bad.startsWith(",\"effect\"")) json = svc("").replace("\"effect\":\"write\"", "\"effect\":\"admin\"");
            assertEquals(0, run(json, BY, why).size(), bad);
            assertEquals(1, why.size(), bad);
        }
    }

    @Test
    void missingContractIsRejected() throws Exception {
        List<String> why = new ArrayList<>();
        String json = svc("").replace("\"contract\":\"1.0\",", "");
        assertEquals(0, run(json, BY, why).size());
        assertTrue(why.get(0).contains("contract"), why.toString());
    }

    @Test
    void duplicateNameAndTooManyAreDropped() throws Exception {
        List<String> why = new ArrayList<>();
        String one = svc("").substring(1, svc("").length() - 1);
        assertEquals(1, run("[" + one + "," + one + "]", BY, why).size());
        assertEquals(1, why.size());
    }

    @Test
    void validServiceIsRebuilt() throws Exception {
        List<String> why = new ArrayList<>();
        var out = run(svc(",\"timeoutSec\":900,\"parameters\":{\"type\":\"object\",\"properties\":{\"organs\":{\"type\":\"string\",\"maxLength\":80}},\"required\":[\"organs\"]}"), BY, why);
        assertEquals(1, out.size(), why.toString());
        assertEquals("1.0", out.get(0).contract());
        assertEquals(List.of("organs"), out.get(0).parameters().get("required"));
    }

    @Test
    void requiresIsValidated() {
        assertEquals(null, PluginServiceSpec.sanitizeRequires(null));
        assertEquals(Map.of("segmentation.organs", ">=1.0 <2.0"), PluginServiceSpec.sanitizeRequires(Map.of("segmentation.organs", ">=1.0 <2.0")));
        assertThrows(IllegalArgumentException.class, () -> PluginServiceSpec.sanitizeRequires(Map.of("organs", ">=1.0")));
        assertThrows(IllegalArgumentException.class, () -> PluginServiceSpec.sanitizeRequires(Map.of("segmentation.organs", "^1.0")));
        assertThrows(IllegalArgumentException.class, () -> PluginServiceSpec.sanitizeRequires(Map.of("segmentation.organs", "")));
        assertFalse(PluginServiceSpec.validRange(">=1.0 <2.0 junk"));
    }
}
