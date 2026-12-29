/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.http.HttpRequest.BodyPublishers;
import java.nio.file.Path;
import java.time.Duration;

/**
 * nnInteractive の推論サーバーの口（公式の server/client、版は fw/inference-server-design.md）。
 * 画像は 1 回だけ送り、その後は点・箱・なぞり・取り消し・全消去を送る。
 */
final class NnInteractiveClient {

    private static final Duration SHORT = Duration.ofSeconds(10);
    private static final Duration PREDICT = Duration.ofSeconds(120);
    private static final Duration UPLOAD = Duration.ofMinutes(10);
    private static final int JSON_MAX = 1 << 20;
    static final String LEASE = "X-Lease-Token";

    /** 変わった部分。{@code bbox} が null なら変化なし。{@code values} は bbox の中の 0/1。 */
    record Diff(int[][] bbox, byte[] values, boolean ran) {
    }

    /** @param scribbleThickness 画像の軸 [z, y, x] ごとの、サーバーが勧めるなぞりの太さ（画素） */
    record Capabilities(boolean points, boolean bbox2d, boolean scribble, boolean undo, int undoLevels,
                        int[] scribbleThickness, String license, String version) {
    }

    record Lease(String token, double livenessSeconds) {
    }

    private final InferenceServerRegistry.Entry server;
    private final ObjectMapper mapper;

    NnInteractiveClient(InferenceServerRegistry.Entry server, ObjectMapper mapper) {
        this.server = server;
        this.mapper = mapper;
    }

    Capabilities capabilities() {
        JsonNode j = json(InferenceHttp.send(InferenceHttp.request(server, "capabilities", SHORT).GET(), JSON_MAX));
        JsonNode s = j.path("supported_interactions");
        if (!s.isObject()) {
            throw new InferenceException("bad-response", "capabilities");
        }
        boolean undo = j.path("supports_undo").asBoolean(false);
        return new Capabilities(s.path("points").asBoolean(false), s.path("bbox2d").asBoolean(false),
                s.path("scribble").asBoolean(false), undo, undo ? Math.max(0, j.path("undo_levels").asInt(1)) : 0,
                thickness(j.path("preferred_scribble_thickness")), text(j.path("license")),
                text(j.path("inference_session_version")));
    }

    /** 数 1 つか、軸ごとの 3 つ。宣言が無い・外れた値のときは公式の既定の 2。 */
    private static int[] thickness(JsonNode n) {
        int[] out = {2, 2, 2};
        for (int i = 0; i < 3; i++) {
            JsonNode v = n.isArray() && n.size() == 3 ? n.get(i) : n;
            if (v.isNumber() && v.asDouble() >= 1 && v.asDouble() <= 32) {
                out[i] = (int) Math.round(v.asDouble());
            }
        }
        return out;
    }

    Lease claim() {
        JsonNode j = json(InferenceHttp.send(InferenceHttp.request(server, "claim", SHORT)
                .POST(BodyPublishers.noBody()), JSON_MAX));
        String token = j.path("lease_token").asText("");
        if (!token.matches("[A-Za-z0-9_-]{1,128}")) {
            throw new InferenceException("bad-response", "lease");
        }
        return new Lease(token, j.path("liveness_timeout_seconds").asDouble(60));
    }

    void setImage(String lease, Path packed, long[] shape) {
        try {
            JsonNode j = json(InferenceHttp.send(InferenceHttp.request(server, "set_image", UPLOAD)
                    .header(LEASE, lease)
                    .header("X-Meta", "{\"image_properties\":{}}")
                    .header("Content-Type", "application/octet-stream")
                    .POST(BodyPublishers.ofFile(packed)), JSON_MAX));
            JsonNode got = j.path("original_image_shape");
            if (got.size() != shape.length) {
                throw new InferenceException("bad-grid", "original_image_shape");
            }
            for (int i = 0; i < shape.length; i++) {
                if (got.get(i).asLong(-1) != shape[i]) {
                    throw new InferenceException("bad-grid", "original_image_shape");
                }
            }
        } catch (IOException e) {
            throw new InferenceException("server-error", "payload");
        }
    }

    void setTargetBuffer(String lease, long[] shape) {
        ObjectNode b = mapper.createObjectNode().put("dtype", "uint8");
        var a = b.putArray("shape");
        for (long s : shape) {
            a.add(s);
        }
        InferenceHttp.send(post(lease, "set_target_buffer", b, SHORT), JSON_MAX);
    }

    /** @param at 送った配列の添字 [z, y, x] */
    Diff addPoint(String lease, int[] at, boolean include, int[] shape) {
        ObjectNode b = mapper.createObjectNode().put("include_interaction", include).put("run_prediction", true);
        var a = b.putArray("coordinates");
        for (int v : at) {
            a.add(v);
        }
        return diff(post(lease, "add_point_interaction", b, PREDICT), shape);
    }

    /** @param box 半開区間 [[lo,hi] × (z, y, x)] */
    Diff addBox(String lease, int[][] box, boolean include, int[] shape) {
        ObjectNode b = mapper.createObjectNode().put("include_interaction", include).put("run_prediction", true);
        var a = b.putArray("bbox_coords");
        for (int[] r : box) {
            a.addArray().add(r[0]).add(r[1]);
        }
        return diff(post(lease, "add_bbox_interaction", b, PREDICT), shape);
    }

    /**
     * @param values 箱の中の 0/1（z が最も遅い）。1 がなぞった画素
     * @param box    半開区間 [[lo,hi] × (z, y, x)]。{@code values} の大きさはこの箱と同じ
     */
    Diff addScribble(String lease, byte[] values, int[][] box, boolean include, int[] shape) {
        ObjectNode meta = mapper.createObjectNode().put("include_interaction", include).put("run_prediction", true)
                .put("override_capability_checks", false);
        var a = meta.putArray("interaction_bbox");
        long[] sub = new long[3];
        for (int i = 0; i < 3; i++) {
            a.addArray().add(box[i][0]).add(box[i][1]);
            sub[i] = box[i][1] - box[i][0];
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(values.length + 128);
        try {
            BlosArrays.Writer w = new BlosArrays.Writer(out, "uint8", sub, values.length, 1);
            w.write(values, values.length);
            w.finish();
        } catch (IOException e) {
            throw new InferenceException("bad-request", "scribble");
        }
        return diff(InferenceHttp.request(server, "add_scribble_interaction", PREDICT).header(LEASE, lease)
                .header("X-Meta", meta.toString())
                .header("Content-Type", "application/octet-stream")
                .POST(BodyPublishers.ofByteArray(out.toByteArray())), shape);
    }

    /** 直前の指定を戻す。戻すものが無ければ {@link Diff#ran()} が false。 */
    Diff undo(String lease, int[] shape) {
        return diff(post(lease, "undo", mapper.createObjectNode(), PREDICT), shape);
    }

    /** サーバー側の指定と結果を全部消す。 */
    void resetInteractions(String lease) {
        InferenceHttp.send(post(lease, "reset_interactions", mapper.createObjectNode(), PREDICT), JSON_MAX);
    }

    void heartbeat(String lease) {
        InferenceHttp.send(InferenceHttp.request(server, "heartbeat", SHORT).header(LEASE, lease)
                .POST(BodyPublishers.noBody()), JSON_MAX);
    }

    void release(String lease) {
        InferenceHttp.send(InferenceHttp.request(server, "release", SHORT).header(LEASE, lease)
                .POST(BodyPublishers.noBody()), JSON_MAX);
    }

    boolean healthy() {
        return json(InferenceHttp.send(InferenceHttp.request(server, "healthz", Duration.ofSeconds(5)).GET(),
                JSON_MAX)).path("ok").asBoolean(false);
    }

    private java.net.http.HttpRequest.Builder post(String lease, String path, ObjectNode body, Duration timeout) {
        return InferenceHttp.request(server, path, timeout).header(LEASE, lease)
                .header("Content-Type", "application/json").POST(BodyPublishers.ofString(body.toString()));
    }

    /** 応答を読み、依頼した配列の中の 0/1 の差分であることを確かめる。外れたら直さず断る。 */
    private Diff diff(java.net.http.HttpRequest.Builder req, int[] shape) {
        long n = (long) shape[0] * shape[1] * shape[2];
        int max = (int) Math.min(Integer.MAX_VALUE - 16, n + (n >> 7) + 65536);
        InferenceHttp.Response r = InferenceHttp.send(req, max);
        if (r.meta() == null) {
            throw new InferenceException("bad-response", "no meta");
        }
        JsonNode meta = parse(r.meta().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if (!meta.path("ran_prediction").isBoolean() || !meta.has("bbox")) {
            throw new InferenceException("bad-response", "meta");
        }
        if (meta.get("bbox").isNull() || !meta.get("ran_prediction").asBoolean()) {
            return new Diff(null, null, meta.get("ran_prediction").asBoolean());
        }
        JsonNode bb = meta.get("bbox");
        if (bb.size() != 3) {
            throw new InferenceException("bad-grid", "bbox");
        }
        int[][] box = new int[3][2];
        for (int i = 0; i < 3; i++) {
            JsonNode p = bb.get(i);
            if (p.size() != 2 || !p.get(0).canConvertToExactIntegral() || !p.get(1).canConvertToExactIntegral()) {
                throw new InferenceException("bad-grid", "bbox");
            }
            box[i][0] = p.get(0).asInt();
            box[i][1] = p.get(1).asInt();
            if (box[i][0] < 0 || box[i][1] > shape[i] || box[i][0] >= box[i][1]) {
                throw new InferenceException("bad-grid", "bbox outside the image");
            }
        }
        BlosArrays.Array a = BlosArrays.readBytesArray(r.body(), n);
        if (a.shape().length != 3) {
            throw new InferenceException("bad-grid", "shape");
        }
        for (int i = 0; i < 3; i++) {
            if (a.shape()[i] != box[i][1] - box[i][0]) {
                throw new InferenceException("bad-grid", "shape does not match bbox");
            }
        }
        for (byte v : a.data()) {
            if (v != 0 && v != 1) {
                throw new InferenceException("label-out-of-range");
            }
        }
        return new Diff(box, a.data(), true);
    }

    private JsonNode json(InferenceHttp.Response r) {
        return parse(r.body());
    }

    private JsonNode parse(byte[] b) {
        try {
            JsonNode j = mapper.readTree(b);
            if (j == null || !j.isObject()) {
                throw new InferenceException("bad-response", "not a JSON object");
            }
            return j;
        } catch (IOException e) {
            throw new InferenceException("bad-response", "not JSON");
        }
    }

    private static String text(JsonNode n) {
        String s = n.isNull() || n.isMissingNode() ? "" : n.asText("");
        return s.length() > 100 ? s.substring(0, 100) : s;
    }
}
