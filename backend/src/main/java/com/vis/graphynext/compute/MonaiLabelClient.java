/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URLEncoder;
import java.net.http.HttpRequest.BodyPublishers;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** MONAI Label の口（info・session・infer・logs/gpu。版は fw/inference-server-design.md）。 */
final class MonaiLabelClient {

    private static final Duration SHORT = Duration.ofSeconds(10);
    private static final Duration INFER = Duration.ofMinutes(10);
    private static final int JSON_MAX = 4 << 20;
    static final int RESULT_MAX = 512 << 20;

    record Model(String type, Object labels, int dimension) {
    }

    record Info(String name, String version, Map<String, Model> models) {
    }

    /** 画像の結果（無ければ null）と、アプリ固有の JSON（形は決まっていない）。 */
    record Result(String json, String fileName, byte[] file) {
    }

    private final InferenceServerRegistry.Entry server;
    private final ObjectMapper mapper;

    MonaiLabelClient(InferenceServerRegistry.Entry server, ObjectMapper mapper) {
        this.server = server;
        this.mapper = mapper;
    }

    Info info() {
        JsonNode j = parse(InferenceHttp.send(InferenceHttp.request(server, "info/", SHORT).GET(), JSON_MAX).body());
        JsonNode models = j.path("models");
        if (!models.isObject()) {
            throw new InferenceException("bad-response", "info");
        }
        Map<String, Model> out = new LinkedHashMap<>();
        models.properties().forEach(e -> {
            JsonNode m = e.getValue();
            Object labels = null;
            try {
                labels = mapper.treeToValue(m.path("labels"), Object.class);
            } catch (IOException ignored) {
                // 番号の宣言が読めないモデルは、呼び出し側が番号を宣言する
            }
            out.put(e.getKey(), new Model(m.path("type").asText(""), labels, m.path("dimension").asInt(3)));
        });
        return new Info(j.path("name").asText(""), j.path("version").asText(""), out);
    }

    /** 画像を 1 度送る。 */
    String createSession(Path nifti) {
        String boundary = "graphy-" + UUID.randomUUID();
        byte[] head = ("--" + boundary + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\"image.nii.gz\"\r\n"
                + "Content-Type: application/gzip\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
        byte[] tail = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.US_ASCII);
        try {
            JsonNode j = parse(InferenceHttp.send(InferenceHttp.request(server, "session/?expiry=3600", INFER)
                    .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .PUT(BodyPublishers.concat(BodyPublishers.ofByteArray(head), BodyPublishers.ofFile(nifti),
                            BodyPublishers.ofByteArray(tail))), JSON_MAX).body());
            String id = j.path("session_id").asText("");
            if (!id.matches("[A-Za-z0-9_-]{1,128}")) {
                throw new InferenceException("bad-response", "session_id");
            }
            return id;
        } catch (IOException e) {
            throw new InferenceException("server-error", "payload");
        }
    }

    Result infer(String model, String sessionId, String paramsJson) {
        String boundary = "graphy-" + UUID.randomUUID();
        String body = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"params\"\r\n\r\n" + paramsJson
                + "\r\n--" + boundary + "--\r\n";
        InferenceHttp.Response r = InferenceHttp.send(InferenceHttp.request(server,
                "infer/" + enc(model) + "?session_id=" + enc(sessionId), INFER)
                .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                .POST(BodyPublishers.ofString(body)), RESULT_MAX);
        String type = r.contentType();
        if (type.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {
            parseAny(r.body());
            return new Result(new String(r.body(), StandardCharsets.UTF_8), null, null);
        }
        String json = null;
        String fileName = null;
        byte[] file = null;
        for (Part p : multipart(type, r.body())) {
            if ("params".equals(p.name())) {
                parseAny(p.body());
                json = new String(p.body(), StandardCharsets.UTF_8);
            } else if ("image".equals(p.name())) {
                fileName = p.fileName();
                file = p.body();
            } else {
                throw new InferenceException("bad-response", "unknown part");
            }
        }
        if (file == null && json == null) {
            throw new InferenceException("bad-response", "empty result");
        }
        return new Result(json, fileName, file);
    }

    void deleteSession(String sessionId) {
        InferenceHttp.send(InferenceHttp.request(server, "session/" + enc(sessionId), SHORT).DELETE(), JSON_MAX);
    }

    /** 権限が無い・口が無い・読めない形は null。 */
    GpuInfo gpu() {
        try {
            return GpuInfo.parseNvidiaSmi(new String(InferenceHttp.send(
                    InferenceHttp.request(server, "logs/gpu", Duration.ofSeconds(5)).GET(), JSON_MAX).body(),
                    StandardCharsets.UTF_8));
        } catch (InferenceException e) {
            return null;
        }
    }

    record Part(String name, String fileName, byte[] body) {
    }

    static List<Part> multipart(String contentType, byte[] body) {
        int at = contentType.indexOf("boundary=");
        if (!contentType.startsWith("multipart/form-data") || at < 0) {
            throw new InferenceException("bad-response", "content type");
        }
        String boundary = contentType.substring(at + 9).replace("\"", "").split(";")[0].strip();
        // 本文はバイト列なので、1 バイト = 1 文字の ISO-8859-1 で位置を探す
        String s = new String(body, StandardCharsets.ISO_8859_1);
        String delim = "--" + boundary;
        List<Part> parts = new ArrayList<>();
        int p = s.indexOf(delim);
        while (p >= 0 && !s.startsWith("--", p + delim.length())) {
            int head = p + delim.length() + 2;
            int blank = s.indexOf("\r\n\r\n", head);
            int end = blank < 0 ? -1 : s.indexOf("\r\n" + delim, blank + 4);
            if (end < 0) {
                throw new InferenceException("bad-response", "truncated multipart");
            }
            String headers = s.substring(head, blank);
            parts.add(new Part(attr(headers, "name"), attr(headers, "filename"),
                    java.util.Arrays.copyOfRange(body, blank + 4, end)));
            p = end + 2;
        }
        if (p < 0 || parts.isEmpty()) {
            throw new InferenceException("bad-response", "truncated multipart");
        }
        return parts;
    }

    private static String attr(String headers, String key) {
        var m = java.util.regex.Pattern.compile("[;\\s]" + key + "=\"?([^\";\r\n]*)\"?").matcher(headers);
        return m.find() ? m.group(1) : null;
    }

    private static String enc(String s) {
        return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private JsonNode parseAny(byte[] b) {
        try {
            return mapper.readTree(b);
        } catch (IOException e) {
            throw new InferenceException("bad-response", "not JSON");
        }
    }

    private JsonNode parse(byte[] b) {
        JsonNode j = parseAny(b);
        if (j == null || !j.isObject()) {
            throw new InferenceException("bad-response", "not a JSON object");
        }
        return j;
    }
}
