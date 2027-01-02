/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

import static com.vis.graphynext.compute.DatasetFixture.CT_SERIES;
import static com.vis.graphynext.compute.DatasetFixture.PHI_ID;
import static com.vis.graphynext.compute.DatasetFixture.PHI_NAME;
import static com.vis.graphynext.compute.DatasetFixture.STUDY;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 偽の推論サーバー（公式の口の形を真似る）で、画像 1 回・差分複数回・位置の一致と、止める場合を確かめる。
 * 画像は合成の CT（列 4・行 3・3 枚。値 = 100z + 10y + x − 1024）。
 */
class InferenceServiceTest {

    @TempDir
    Path dir;

    private final ObjectMapper mapper = new ObjectMapper();
    private HttpServer http;
    private InferenceServerRegistry registry;
    private InferenceService service;
    private final List<String> calls = new CopyOnWriteArrayList<>();
    private volatile byte[] uploaded;
    private volatile String mode = "ok";
    private volatile byte[] resultNifti;
    private volatile int[][] lastBox;
    private volatile boolean scribbleInclude;
    private Path audit;

    @BeforeEach
    void start() throws Exception {
        DatasetFixture fx = new DatasetFixture(dir);
        fx.relativeUris = true; // 取り込んだ実物と同じ形
        fx.writeCtSeries();
        http = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        http.createContext("/", this::serve);
        http.start();
        String url = "http://127.0.0.1:" + http.getAddress().getPort();
        registry = new InferenceServerRegistry();
        assertTrue(registry.replaceAll(List.of(
                new InferenceServerRegistry.Incoming("nn", "院内 GPU 機", "nninteractive", url, "secret-token"),
                new InferenceServerRegistry.Incoming("ml", "MONAI", "monailabel", url, null))).isEmpty());
        audit = dir.resolve("audit.jsonl");
        service = new InferenceService(registry, new InferenceImages(fx.service(), fx.repository(), fx.layout()),
                new ComputeAuditLog(audit.toString(), mapper), mapper);
    }

    @AfterEach
    void stop() {
        service.shutdown();
        http.stop(0);
    }

    // ── 偽サーバー ────────────────────────────────────────────

    private void serve(HttpExchange x) throws IOException {
        String path = x.getRequestURI().getPath().substring(1);
        byte[] body = x.getRequestBody().readAllBytes();
        calls.add(x.getRequestMethod() + " " + path);
        switch (path) {
            case "capabilities" -> {
                assertEquals("Bearer secret-token", x.getRequestHeaders().getFirst("Authorization"));
                json(x, "{\"supported_interactions\":{\"points\":true,\"bbox2d\":true,\"scribble\":true},"
                        + "\"supports_undo\":true,\"undo_levels\":10,\"preferred_scribble_thickness\":[1,1,1],"
                        + "\"license\":\"CC BY-NC-SA 4.0\"}");
            }
            case "healthz" -> json(x, "{\"ok\":true}");
            case "claim" -> json(x, "{\"lease_token\":\"abc123\",\"liveness_timeout_seconds\":60}");
            case "set_image" -> {
                uploaded = body;
                json(x, "{\"original_image_shape\":[1,3,3,4]}");
            }
            case "set_target_buffer", "release", "heartbeat" -> json(x, "{}");
            case "add_point_interaction", "add_bbox_interaction" -> {
                if (mode.equals("disconnect")) {
                    x.close();
                    return;
                }
                JsonNode q = mapper.readTree(body);
                int[][] box = new int[3][2];
                for (int a = 0; a < 3; a++) {
                    box[a][0] = path.startsWith("add_point") ? q.get("coordinates").get(a).asInt()
                            : q.get("bbox_coords").get(a).get(0).asInt();
                    box[a][1] = path.startsWith("add_point") ? box[a][0] + 1 : q.get("bbox_coords").get(a).get(1).asInt();
                }
                if (mode.equals("bbox-outside")) {
                    box[0] = new int[]{2, 9};
                }
                int n = 1;
                for (int[] r : box) {
                    n *= r[1] - r[0];
                }
                byte[] v = new byte[n];
                java.util.Arrays.fill(v, (byte) (mode.equals("label-2") ? 2 : 1));
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                long[] shape = {box[0][1] - box[0][0], box[1][1] - box[1][0], box[2][1] - box[2][0]};
                BlosArrays.Writer w = new BlosArrays.Writer(out, "uint8", shape, n, 1);
                w.write(v, n);
                w.finish();
                x.getResponseHeaders().add("X-Meta", "{\"ran_prediction\":true,\"bbox\":" + mapper.writeValueAsString(box) + "}");
                reply(x, "application/octet-stream", out.toByteArray());
            }
            case "add_scribble_interaction" -> {
                JsonNode meta = mapper.readTree(x.getRequestHeaders().getFirst("X-Meta"));
                assertEquals("application/octet-stream", x.getRequestHeaders().getFirst("Content-Type"));
                BlosArrays.Array a = BlosArrays.readBytesArray(body, 1000);
                int[][] box = mapper.treeToValue(meta.get("interaction_bbox"), int[][].class);
                for (int i = 0; i < 3; i++) {
                    assertEquals(box[i][1] - box[i][0], a.shape()[i], "配列の大きさは箱と同じ");
                }
                scribbleInclude = meta.get("include_interaction").asBoolean();
                lastBox = box;
                diff(x, box, a.data());
            }
            case "undo" -> {
                assertEquals("{}", new String(body, StandardCharsets.UTF_8));
                if (lastBox == null) {
                    x.getResponseHeaders().add("X-Meta", "{\"ran_prediction\":false,\"bbox\":null}");
                    reply(x, "application/octet-stream", new byte[0]);
                    return;
                }
                int[][] box = lastBox;
                lastBox = null;
                diff(x, box, new byte[(box[0][1] - box[0][0]) * (box[1][1] - box[1][0]) * (box[2][1] - box[2][0])]);
            }
            case "reset_interactions" -> json(x, "{}");
            case "info/" -> json(x, "{\"name\":\"app\",\"version\":\"1\",\"models\":{\"seg\":{\"type\":\"segmentation\","
                    + "\"labels\":{\"liver\":1}},\"prob\":{\"type\":\"others\",\"labels\":[]}}}");
            case "logs/gpu" -> reply(x, "text/plain", SMI.getBytes(StandardCharsets.UTF_8));
            case "session/" -> {
                uploaded = body;
                json(x, "{\"session_id\":\"s1\"}");
            }
            case "session/s1" -> json(x, "{}");
            case "infer/seg", "infer/prob" -> {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                out.write(("--B\r\nContent-Disposition: form-data; name=\"params\"\r\n\r\n{\"latency\":1}\r\n--B\r\n"
                        + "Content-Disposition: form-data; name=\"image\"; filename=\"r.nii.gz\"\r\n\r\n")
                        .getBytes(StandardCharsets.US_ASCII));
                out.write(resultNifti);
                out.write("\r\n--B--\r\n".getBytes(StandardCharsets.US_ASCII));
                reply(x, "multipart/form-data; boundary=B", out.toByteArray());
            }
            default -> {
                x.sendResponseHeaders(404, -1);
                x.close();
            }
        }
    }

    private void diff(HttpExchange x, int[][] box, byte[] v) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        long[] shape = {box[0][1] - box[0][0], box[1][1] - box[1][0], box[2][1] - box[2][0]};
        BlosArrays.Writer w = new BlosArrays.Writer(out, "uint8", shape, v.length, 1);
        w.write(v, v.length);
        w.finish();
        x.getResponseHeaders().add("X-Meta", "{\"ran_prediction\":true,\"bbox\":" + mapper.writeValueAsString(box) + "}");
        reply(x, "application/octet-stream", out.toByteArray());
    }

    static final String SMI = """
            |-----------------------------------------+------------------------+----------------------+
            |   0  NVIDIA RTX A4000               Off |   00000000:01:00.0 Off |                  Off |
            | 41%   36C    P8             13W /  140W |    3174MiB /  16376MiB |      2%      Default |
            |-----------------------------------------+------------------------+----------------------+
            """;

    private void json(HttpExchange x, String s) throws IOException {
        reply(x, "application/json", s.getBytes(StandardCharsets.UTF_8));
    }

    private void reply(HttpExchange x, String type, byte[] body) throws IOException {
        x.getResponseHeaders().add("Content-Type", type);
        x.sendResponseHeaders(200, body.length);
        x.getResponseBody().write(body);
        x.close();
    }

    // ── 道具 ─────────────────────────────────────────────────

    private String openSession(String server) {
        InferenceService.Prepared p = service.prepare("plg", "作例", server, STUDY, CT_SERIES);
        String hash = (String) service.consentDetail(p.requestId()).orElseThrow().get("contentHash");
        assertTrue(service.decide(p.requestId(), true, hash));
        return service.open("plg", p.requestId()).sessionId();
    }

    private long count(String call) {
        return calls.stream().filter(c -> c.endsWith(" " + call)).count();
    }

    private static String reason(Runnable r) {
        return assertThrows(InferenceException.class, r::run).reason();
    }

    // ── 本体の画面の対話型セッション ───────────────────────────

    private InferenceService.Opened openCore() {
        InferenceService.Prepared p = service.prepare(InferenceService.CORE_OWNER, InferenceService.CORE_NAME, "nn",
                STUDY, CT_SERIES);
        String hash = (String) service.consentDetail(p.requestId()).orElseThrow().get("contentHash");
        assertEquals("not-approved", reason(() -> service.open(InferenceService.CORE_OWNER, p.requestId())));
        assertEquals(0, count("set_image"), "同意の前は送らない");
        assertTrue(service.decide(p.requestId(), true, hash));
        return service.open(InferenceService.CORE_OWNER, p.requestId());
    }

    /** 画素 (i, j, k) の患者座標。格子は sendsTheImageOnce… で確かめた値。 */
    private static double[] lps(double i, double j, double k) {
        return new double[]{-10 + 0.5 * i, -20 + 0.8 * j, 5 + 2.5 * k};
    }

    private static List<Integer> on(byte[] mask) {
        List<Integer> out = new ArrayList<>();
        for (int i = 0; i < mask.length; i++) {
            if (mask[i] != 0) {
                out.add(i);
            }
        }
        return out;
    }

    private byte[] mask(String sid) {
        return service.data(InferenceService.CORE_OWNER, sid, "mask");
    }

    @Test
    void scribblePaintsTheDrawnColumnAndUndoAndResetTakeItBack() {
        InferenceService.Opened o = openCore();
        assertTrue(o.interactions().containsAll(List.of("point", "box", "scribble", "undo")));
        // 列 3 を行 0 から 2 まで縦になぞる（列 4・行 3 なので、行と列を入れ替えると画像の外か別の画素になる）
        InferenceService.Outcome r = service.scribble(InferenceService.CORE_OWNER, o.sessionId(),
                new double[][]{lps(3, 0, 1), lps(3, 2, 1)}, false);
        assertFalse(scribbleInclude, "除くの指定がそのまま届く");
        assertArrayEquals(new int[][]{{1, 2}, {0, 3}, {3, 4}}, lastBox);
        assertEquals(List.of(12 + 3, 12 + 7, 12 + 11), on(mask(o.sessionId())));
        assertEquals(3, r.foreground());

        InferenceService.Undone u = service.undo(InferenceService.CORE_OWNER, o.sessionId());
        assertTrue(u.undone());
        assertEquals(0, u.outcome().foreground());
        assertFalse(service.undo(InferenceService.CORE_OWNER, o.sessionId()).undone(), "戻すものが無い");

        service.scribble(InferenceService.CORE_OWNER, o.sessionId(), new double[][]{lps(0, 1, 0), lps(3, 1, 0)}, true);
        assertEquals(List.of(4, 5, 6, 7), on(mask(o.sessionId())));
        assertEquals(0, service.reset(InferenceService.CORE_OWNER, o.sessionId()).foreground());
        assertEquals(1, count("reset_interactions"));
        assertEquals(1, count("set_image"), "画像の送信は 1 回だけ");
    }

    @Test
    void strokeOnAnOrthogonalOrObliqueSectionKeepsItsVoxels() {
        InferenceGrid grid = new InferenceGrid(new int[]{4, 3, 3}, new double[]{0.5, 0.8, 2.5},
                new double[]{-10, -20, 5}, new double[]{1, 0, 0, 0, 1, 0}, new double[]{0, 0, 2.5});
        int[] thin = {1, 1, 1};
        // 直角な断面（行が一定の面）の線は、1 枚の面に収まる
        InferenceService.Stroke coronal = InferenceService.stroke(grid, new double[][]{lps(0, 1, 0), lps(2, 1, 2)}, thin);
        assertEquals("[[0, 3], [1, 2], [0, 3]]", java.util.Arrays.deepToString(coronal.box()));
        assertEquals("[1, 0, 0, 0, 1, 0, 0, 0, 1]", java.util.Arrays.toString(coronal.values()));
        // 斜めの断面の線は、通る画素を追う
        InferenceService.Stroke oblique = InferenceService.stroke(grid,
                new double[][]{lps(0, 0, 0), lps(3, 1, 1), lps(3, 2, 2)}, thin);
        assertEquals("[[0, 3], [0, 3], [0, 4]]", java.util.Arrays.deepToString(oblique.box()));
        // 値の並びは z, y, x。始点 (0,0,0)・折れ点 (i3,j1,k1)・終点 (i3,j2,k2) は塗られる
        assertEquals(1, oblique.values()[0]);
        assertEquals(1, oblique.values()[(1 * 3 + 1) * 4 + 3]);
        assertEquals(1, oblique.values()[(2 * 3 + 2) * 4 + 3]);
    }

    @Test
    void scribbleOffOnePlaneIsRefusedWithoutSending() {
        InferenceService.Opened o = openCore();
        assertEquals("scribble-not-planar", reason(() -> service.scribble(InferenceService.CORE_OWNER, o.sessionId(),
                new double[][]{lps(0, 0, 0), lps(3, 0, 0), lps(0, 2, 0), lps(0, 0, 2)}, true)));
        assertEquals("point-outside", reason(() -> service.scribble(InferenceService.CORE_OWNER, o.sessionId(),
                new double[][]{lps(0, 0, 0), lps(9, 0, 0)}, true)));
        assertEquals(0, count("add_scribble_interaction"));
    }

    @Test
    void disconnectDropsTheCoreSessionAndItsMask() {
        InferenceService.Opened o = openCore();
        service.alive(InferenceService.CORE_OWNER, o.sessionId());
        service.point(InferenceService.CORE_OWNER, o.sessionId(), lps(1, 1, 1), true);
        http.stop(0);
        assertEquals("server-unreachable", reason(() -> service.alive(InferenceService.CORE_OWNER, o.sessionId())));
        assertEquals("unknown-session", reason(() -> mask(o.sessionId())), "途中のマスクを残さない");
    }

    @Test
    void pluginSessionsDoNotGetTheCoreOnlyInteractions() {
        String sid = openSession("nn");
        assertEquals("unknown-session", reason(() -> service.alive(InferenceService.CORE_OWNER, sid)));
    }

    // ── 正例 ─────────────────────────────────────────────────

    @Test
    void sendsTheImageOnceAndAppliesDifferencesAtTheRightPlace() throws Exception {
        InferenceService.Prepared p = service.prepare("plg", "作例", "nn", STUDY, CT_SERIES);
        assertEquals(0, count("set_image"), "準備では画像を送らない");
        assertArrayEquals(new int[]{4, 3, 3}, p.grid().dims());
        assertArrayEquals(new double[]{-10, -20, 5}, p.grid().ipp(), 1e-9);
        assertArrayEquals(new double[]{0.5, 0.8, 2.5}, p.grid().spacing(), 1e-9);
        var detail = service.consentDetail(p.requestId()).orElseThrow();
        assertEquals("inference", detail.get("endpointKind"));
        assertEquals(true, detail.get("plaintext"));
        assertTrue(service.decide(p.requestId(), true, (String) detail.get("contentHash")));
        var opened = service.open("plg", p.requestId());
        assertEquals(List.of("point", "box"), opened.interactions());
        // スライス順（位置の順）の元の SOP。索引の順は {2, 0, 1}
        assertEquals(List.of(CT_SERIES + ".2", CT_SERIES + ".3", CT_SERIES + ".1"), opened.sliceSopUids());

        // 送った配列: [1, z, y, x] の int16。値は校正後の値
        ByteBuffer b = ByteBuffer.wrap(uploaded).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals("NNIA", new String(uploaded, 0, 4, StandardCharsets.US_ASCII));
        assertEquals("int16", new String(uploaded, 8, 5, StandardCharsets.US_ASCII));
        assertEquals(1, b.getLong(13));
        assertEquals(3, b.getLong(21));
        assertEquals(3, b.getLong(29));
        assertEquals(4, b.getLong(37));
        int data = 45 + 4 + 16 + 32;
        assertEquals(2 * 36, uploaded.length - data);
        assertEquals(-1024, b.getShort(data));
        assertEquals(212 - 1024, b.getShort(data + 2 * (2 * 12 + 1 * 4 + 2))); // (x=2, y=1, z=2)
        String all = new String(uploaded, StandardCharsets.ISO_8859_1);
        assertFalse(all.contains(PHI_NAME) || all.contains(PHI_ID) || all.contains(STUDY));

        // 点 (i=2, j=1, k=2) の患者座標 = ipp + (2*0.5, 1*0.8, 2*2.5)
        var r1 = service.point("plg", opened.sessionId(), new double[]{-9, -19.2, 10}, true);
        assertTrue(r1.changed());
        assertEquals(1, r1.foreground());
        // 箱（k=0 の面内 2×2）
        var r2 = service.box("plg", opened.sessionId(), new double[]{-10, -20, 5}, new double[]{-9.5, -19.2, 5}, true);
        assertEquals(5, r2.foreground());
        byte[] mask = service.data("plg", opened.sessionId(), "mask");
        byte[] want = new byte[36];
        want[2 * 12 + 4 + 2] = 1;
        want[0] = want[1] = want[4] = want[5] = 1;
        assertArrayEquals(want, mask);
        assertEquals(1, count("set_image"), "点や箱で画像を送り直さない");

        service.close("plg", opened.sessionId());
        assertEquals(1, count("release"));
        assertEquals("unknown-session", reason(() -> service.data("plg", opened.sessionId(), "mask")));
        String log = Files.readString(audit);
        assertTrue(log.contains("inference-approved") && log.contains("inference-sent"));
        assertFalse(log.contains("secret-token") || log.contains(PHI_NAME));
    }

    // ── 負例 ─────────────────────────────────────────────────

    private String auditText() {
        try {
            return Files.readString(audit);
        } catch (IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    @Test
    void nothingIsSentWithoutConsent() {
        InferenceService.Prepared p = service.prepare("plg", "作例", "nn", STUDY, CT_SERIES);
        assertEquals("not-approved", reason(() -> service.open("plg", p.requestId())));
        assertFalse(service.decide(p.requestId(), true, "another-hash"));
        assertEquals("not-approved", reason(() -> service.open("plg", p.requestId())));
        assertTrue(service.decide(p.requestId(), false, null, new ConsentRoute("closed", 2500L)));
        assertTrue(auditText().lines().anyMatch(l -> l.contains("inference-denied") && l.contains("\"via\":\"closed\"")
                && l.contains("\"shownMs\":2500")));
        assertEquals("unknown-session", reason(() -> service.open("plg", p.requestId())));
        assertEquals(0, count("claim"));
        assertEquals(0, count("set_image"));
    }

    @Test
    void anotherPluginCannotUseTheSession() {
        String sid = openSession("nn");
        assertEquals("unknown-session", reason(() -> service.point("other", sid, new double[]{-10, -20, 5}, true)));
    }

    @Test
    void aPointOutsideTheImageIsNotSent() {
        String sid = openSession("nn");
        assertEquals("point-outside", reason(() -> service.point("plg", sid, new double[]{100, -20, 5}, true)));
        assertEquals("box-not-planar", reason(() -> service.box("plg", sid, new double[]{-10, -20, 5},
                new double[]{-9, -19.2, 10}, true)));
        assertEquals(0, count("add_point_interaction") + count("add_bbox_interaction"));
        assertNotNull(service.point("plg", sid, new double[]{-10, -20, 5}, true));
    }

    @Test
    void badResponsesStopTheSessionWithoutCorrection() {
        for (String[] c : new String[][]{{"label-2", "label-out-of-range"}, {"bbox-outside", "bad-grid"},
                {"disconnect", "server-unreachable"}}) {
            mode = "ok";
            String sid = openSession("nn");
            mode = c[0];
            assertEquals(c[1], reason(() -> service.point("plg", sid, new double[]{-10, -20, 5}, true)), c[0]);
            assertEquals("unknown-session", reason(() -> service.data("plg", sid, "mask")), "結果は残さない");
        }
    }

    @Test
    void monaiResultsAreCheckedAgainstTheSentGrid() throws Exception {
        String sid = openSession("ml");
        byte[] sent = niftiInUpload();
        // ラベル: 送った画像と同じヘッダで、値を 0/1 にする
        resultNifti = withVoxels(sent, i -> i == 7 ? 1f : 0f);
        var out = service.infer("plg", sid, "seg", null, null, null);
        assertEquals("mask", out.results().get(0).kind());
        assertEquals(1, out.foreground());
        assertEquals("{\"latency\":1}", out.serverJson());
        assertEquals(1, service.data("plg", sid, out.results().get(0).id())[7]);
        assertEquals(1, count("session/"), "画像は 1 回");

        resultNifti = withVoxels(sent, i -> i / 40f);
        var prob = service.infer("plg", sid, "prob", null, "probability", null);
        assertEquals("float32", prob.results().get(0).dtype());

        resultNifti = withVoxels(sent, i -> i == 3 ? 1.5f : 0f);
        assertEquals("value-out-of-range", reason(() -> service.infer("plg", sid, "prob", null, "probability", null)));

        for (String[] c : new String[][]{{"label", "label-out-of-range"}, {"affine", "bad-grid"}}) {
            String s = openSession("ml");
            byte[] bad = withVoxels(niftiInUpload(), i -> c[0].equals("label") && i == 0 ? 2f : 0f);
            if (c[0].equals("affine")) {
                bad = shiftedOrigin(bad);
            }
            resultNifti = bad;
            assertEquals(c[1], reason(() -> service.infer("plg", s, "seg", null, null, null)), c[0]);
        }
    }

    @Test
    void statusReportsGpuOnlyWhereTheServerReturnsIt() {
        var list = service.status();
        var nn = list.stream().filter(s -> s.id().equals("nn")).findFirst().orElseThrow();
        var ml = list.stream().filter(s -> s.id().equals("ml")).findFirst().orElseThrow();
        assertEquals("idle", nn.state());
        assertNull(nn.gpu());
        assertEquals("NVIDIA RTX A4000", ml.gpu().name());
        assertEquals(3174, ml.gpu().memoryUsedMiB());
        assertEquals(2, ml.gpu().utilizationPercent());
        assertNull(GpuInfo.parseNvidiaSmi("No GPU SMI tool found (nvidia-smi / rocm-smi)"));
        http.stop(0);
        assertEquals("unreachable", service.status().get(0).state());
    }

    // ── NIfTI の小道具 ────────────────────────────────────────

    private byte[] niftiInUpload() throws IOException {
        int at = -1;
        for (int i = 0; i < uploaded.length - 1; i++) {
            if (uploaded[i] == 0x1f && uploaded[i + 1] == (byte) 0x8b) {
                at = i;
                break;
            }
        }
        var in = new GZIPInputStream(new java.io.ByteArrayInputStream(uploaded, at, uploaded.length - at)) {
            @Override
            public int available() {
                return 0; // 後ろの multipart の境界を次の gzip として読まない
            }
        };
        return in.readNBytes(352 + 36 * 4);
    }

    private static byte[] withVoxels(byte[] nifti, java.util.function.IntFunction<Float> v) throws IOException {
        byte[] n = nifti.clone();
        ByteBuffer b = ByteBuffer.wrap(n).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 36; i++) {
            b.putFloat(352 + i * 4, v.apply(i));
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(out)) {
            gz.write(n);
        }
        return out.toByteArray();
    }

    private static byte[] shiftedOrigin(byte[] gzipped) throws IOException {
        byte[] n = new GZIPInputStream(new java.io.ByteArrayInputStream(gzipped)).readAllBytes();
        ByteBuffer b = ByteBuffer.wrap(n).order(ByteOrder.LITTLE_ENDIAN);
        b.putFloat(280 + 12, b.getFloat(280 + 12) + 1f);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gz = new GZIPOutputStream(out)) {
            gz.write(n);
        }
        return out.toByteArray();
    }
}
