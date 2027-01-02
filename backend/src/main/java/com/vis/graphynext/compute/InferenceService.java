/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.vis.graphynext.aimodel.AiModelService;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Set;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 推論サーバーとのセッション。画像を作る → main の同意 → 1 回だけ送る → 点・箱や推論を何度でも → 閉じる。
 * 結果は検査を通ったものだけ持つ。サーバーの応答が合わないときは、直さずセッションを捨てる。
 */
@Service
@Profile("standalone")
public class InferenceService {

    private static final Logger log = LoggerFactory.getLogger(InferenceService.class);
    public static final String TICKET_PREFIX = "inf_";
    static final Duration CONSENT_TTL = Duration.ofMinutes(5);
    static final Duration IDLE_TTL = Duration.ofMinutes(30);
    static final int MAX_SESSIONS = 4;
    private static final int MAX_PARAMS = 64 * 1024;
    private static final int MAX_SERVER_JSON = 1 << 20;
    private static final int MAX_STROKE_POINTS = 4096;
    /** なぞりが 1 つの平面に乗るとみなす、面からのずれ（画面の座標を mm に直したときの丸めを許す）。 */
    private static final double PLANE_TOLERANCE_MM = 0.5;
    /** 本体の画面が開くセッションの持ち主。プラグインの id には使えない文字を含む。 */
    public static final String CORE_OWNER = "@core";
    static final String CORE_NAME = "GRAPHY-Next";

    enum State { PENDING, APPROVED, OPENING, OPEN, CLOSED }

    public record Label(int value, String name) {
    }

    /** 画素の結果の見出し。値は {@link #data} で取る。 */
    public record VolumeResult(String id, String kind, String dtype, List<Label> labels) {
    }

    public record ServerRef(String id, String label, String kind) {
    }

    public record Prepared(String requestId, ServerRef server, InferenceGrid grid) {
    }

    public record ModelInfo(String name, String type, List<Label> labels) {
    }

    public record Opened(String sessionId, ServerRef server, InferenceGrid grid, List<String> interactions,
                         List<ModelInfo> models, String license, String version, List<String> sliceSopUids) {
    }

    public record Outcome(boolean changed, int foreground, List<VolumeResult> results, String serverJson,
                          String model, String version) {
    }

    /** @param undone 戻すものがあって戻した */
    public record Undone(boolean undone, Outcome outcome) {
    }

    public record Status(String id, String label, String kind, String state, GpuInfo gpu, String checkedAt) {
    }

    private static final class Session {
        final String id;
        final String pluginId;
        final String pluginName;
        final InferenceServerRegistry.Entry server;
        final InferenceImages.Prepared image;
        final String contentHash;
        final Instant createdAt = Instant.now();
        volatile Instant lastUsed = createdAt;
        volatile State state = State.PENDING;
        // nnInteractive
        String lease;
        long heartbeatEveryMs = 30_000;
        volatile long lastBeat;
        byte[] mask;
        NnInteractiveClient.Capabilities capabilities;
        // MONAI Label
        String remoteSession;
        MonaiLabelClient.Info info;
        AiModelService.Declared model;
        final Map<String, byte[]> data = new ConcurrentHashMap<>();
        final Map<String, VolumeResult> results = new ConcurrentHashMap<>();

        Session(String id, String pluginId, String pluginName, InferenceServerRegistry.Entry server,
                InferenceImages.Prepared image, String contentHash) {
            this.id = id;
            this.pluginId = pluginId;
            this.pluginName = pluginName;
            this.server = server;
            this.image = image;
            this.contentHash = contentHash;
        }
    }

    private final InferenceServerRegistry servers;
    private final InferenceImages images;
    private final ComputeAuditLog audit;
    private final ObjectMapper mapper;
    private final Map<String, Session> sessions = new ConcurrentHashMap<>();
    private final Map<String, AtomicInteger> busy = new ConcurrentHashMap<>();
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "graphy-inference");
        t.setDaemon(true);
        return t;
    });

    InferenceService(InferenceServerRegistry servers, InferenceImages images, ComputeAuditLog audit,
                     ObjectMapper mapper) {
        this.servers = servers;
        this.images = images;
        this.audit = audit;
        this.mapper = mapper;
        timer.scheduleWithFixedDelay(this::sweep, 5, 5, TimeUnit.SECONDS);
    }

    // ── 準備と同意 ────────────────────────────────────────────────

    /** サーバーに届くことを画像なしで確かめてから、匿名化した画像を作る。<b>まだ送らない。</b> */
    public Prepared prepare(String pluginId, String pluginName, String serverId, String studyUid,
                            String seriesUid) {
        return prepare(pluginId, pluginName, serverId, studyUid, seriesUid, null);
    }

    /** @param model プラグインが申告したモデル（同意画面に出すだけ）。申告が無ければ null */
    public Prepared prepare(String pluginId, String pluginName, String serverId, String studyUid,
                            String seriesUid, AiModelService.Declared model) {
        sweep();
        InferenceServerRegistry.Entry server = serverId == null && servers.all().size() == 1
                ? servers.all().get(0)
                : servers.get(serverId).orElseThrow(() -> new InferenceException("unknown-server"));
        if (sessions.size() >= MAX_SESSIONS) {
            throw new InferenceException("too-many-sessions");
        }
        NnInteractiveClient.Capabilities capabilities = null;
        MonaiLabelClient.Info info = null;
        if (InferenceServerRegistry.NNINTERACTIVE.equals(server.kind())) {
            capabilities = new NnInteractiveClient(server, mapper).capabilities();
            if (!capabilities.points() && !capabilities.bbox2d()) {
                throw new InferenceException("unsupported-interaction");
            }
        } else {
            info = new MonaiLabelClient(server, mapper).info();
        }
        InferenceImages.Prepared image = images.prepare(studyUid, seriesUid, server.kind());
        String id = TICKET_PREFIX + UUID.randomUUID();
        String hash = sha256(String.join("\n", pluginId, server.id(), server.base().toString(), image.sha256(),
                String.valueOf(image.bytes())));
        Session s = new Session(id, pluginId, pluginName == null ? pluginId : pluginName, server, image, hash);
        s.capabilities = capabilities;
        s.info = info;
        s.model = model;
        sessions.put(id, s);
        audit.append(event("inference-requested", s).put("format", image.format()).put("bytes", image.bytes())
                .put("sha256", image.sha256()).put("instances", image.instances())
                .put("burnedInstances", image.burnedInstances()).put("modality", image.modality()));
        return new Prepared(id, ref(server), image.grid());
    }

    /** main が同意の窓に出す内容（外部の計算機の同意と同じ形）。 */
    public Optional<Map<String, Object>> consentDetail(String id) {
        Session s = sessions.get(id);
        if (s == null || s.state != State.PENDING || expired(s)) {
            return Optional.empty();
        }
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("pluginId", s.pluginId);
        d.put("pluginName", s.pluginName);
        d.put("endpointId", s.server.id());
        d.put("endpointLabel", s.server.label());
        d.put("endpointUrl", s.server.base().toString());
        d.put("plaintext", "http".equals(s.server.base().getScheme()));
        d.put("endpointKind", "inference");
        d.put("anonymization", ComputeEgressService.ANONYMIZATION);
        d.put("datasets", List.of(Map.of("modality", String.valueOf(s.image.modality() == null ? "?" : s.image.modality()),
                "instances", s.image.instances(), "format", s.image.format(), "bytes", s.image.bytes(),
                "burnedInstances", s.image.burnedInstances(), "sha256", s.image.sha256())));
        d.put("model", s.model);
        d.put("contentHash", s.contentHash);
        return Optional.of(d);
    }

    public boolean decide(String id, boolean approve, String contentHash) {
        return decide(id, approve, contentHash, ConsentRoute.UNKNOWN);
    }

    public boolean decide(String id, boolean approve, String contentHash, ConsentRoute route) {
        Session s = sessions.get(id);
        if (s == null) {
            return false;
        }
        synchronized (s) {
            if (s.state != State.PENDING || expired(s) || (approve && !s.contentHash.equals(contentHash))) {
                return false;
            }
            audit.append(route.addTo(event(approve ? "inference-approved" : "inference-denied", s)));
            if (approve) {
                s.state = State.APPROVED;
            } else {
                drop(s);
            }
            return true;
        }
    }

    // ── 送る ──────────────────────────────────────────────────────

    /** 承認済みの画像を 1 回だけ送る。 */
    public Opened open(String pluginId, String id) {
        Session s = owned(pluginId, id);
        synchronized (s) {
            if (s.state != State.APPROVED || expired(s)) {
                throw new InferenceException("not-approved");
            }
            s.state = State.OPENING;
            // 同意した宛先が、送る直前にも登録されたままであること
            if (!servers.get(s.server.id()).map(e -> e.base().equals(s.server.base())).orElse(false)) {
                drop(s);
                throw new InferenceException("unknown-server");
            }
            try (Busy ignored = new Busy(s.server.id())) {
                Opened opened = InferenceServerRegistry.NNINTERACTIVE.equals(s.server.kind())
                        ? openNn(s) : openMonai(s);
                s.state = State.OPEN;
                s.lastUsed = Instant.now();
                audit.append(event("inference-sent", s).put("bytes", s.image.bytes()).put("sha256", s.image.sha256()));
                return opened;
            } catch (RuntimeException e) {
                audit.append(event("inference-send-failed", s).put("reason", reason(e)));
                drop(s);
                throw e;
            } finally {
                s.image.delete();
            }
        }
    }

    private Opened openNn(Session s) {
        NnInteractiveClient c = new NnInteractiveClient(s.server, mapper);
        int[] d = s.image.grid().dims();
        NnInteractiveClient.Lease lease = c.claim();
        s.lease = lease.token();
        s.heartbeatEveryMs = (long) Math.max(1000, lease.livenessSeconds() * 500);
        s.lastBeat = System.currentTimeMillis();
        c.setImage(s.lease, s.image.file(), new long[]{1, d[2], d[1], d[0]});
        c.setTargetBuffer(s.lease, new long[]{d[2], d[1], d[0]});
        s.mask = new byte[s.image.grid().voxels()];
        List<String> interactions = new ArrayList<>();
        if (s.capabilities.points()) {
            interactions.add("point");
        }
        if (s.capabilities.bbox2d()) {
            interactions.add("box");
        }
        // なぞりと取り消しは本体の画面にだけある（プラグインの口には無い）
        if (CORE_OWNER.equals(s.pluginId)) {
            if (s.capabilities.scribble()) {
                interactions.add("scribble");
            }
            if (s.capabilities.undo() && s.capabilities.undoLevels() > 0) {
                interactions.add("undo");
            }
        }
        return new Opened(s.id, ref(s.server), s.image.grid(), interactions, List.of(), s.capabilities.license(),
                s.capabilities.version(), s.image.sliceSopUids());
    }

    private Opened openMonai(Session s) {
        s.remoteSession = new MonaiLabelClient(s.server, mapper).createSession(s.image.file());
        List<ModelInfo> models = s.info.models().entrySet().stream()
                .map(e -> new ModelInfo(e.getKey(), e.getValue().type(), declaredLabels(e.getValue().labels())))
                .toList();
        return new Opened(s.id, ref(s.server), s.image.grid(), List.of("infer"), models, "", s.info.version(), s.image.sliceSopUids());
    }

    // ── 点・箱（nnInteractive）───────────────────────────────────

    public Outcome point(String pluginId, String id, double[] lps, boolean include) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            if (!s.capabilities.points()) {
                throw new InferenceException("unsupported-interaction");
            }
            int[] p = s.image.grid().indexOf(lps);
            return prompt(s, "point", (c, shape) -> c.addPoint(s.lease, new int[]{p[2], p[1], p[0]}, include, shape));
        }
    }

    /** 2 次元の箱（1 軸の幅が 1 画素）。公式の重みは 3 次元の箱を受けない。 */
    public Outcome box(String pluginId, String id, double[] fromLps, double[] toLps, boolean include) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            if (!s.capabilities.bbox2d()) {
                throw new InferenceException("unsupported-interaction");
            }
            int[] a = s.image.grid().indexOf(fromLps);
            int[] b = s.image.grid().indexOf(toLps);
            int[][] box = new int[3][];
            int flat = 0;
            for (int axis = 0; axis < 3; axis++) { // z, y, x
                int src = 2 - axis;
                box[axis] = new int[]{Math.min(a[src], b[src]), Math.max(a[src], b[src]) + 1};
                if (box[axis][1] - box[axis][0] == 1) {
                    flat++;
                }
            }
            if (flat == 0) {
                throw new InferenceException("box-not-planar");
            }
            return prompt(s, "box", (c, shape) -> c.addBox(s.lease, box, include, shape));
        }
    }

    /**
     * 1 つの平面の上のなぞり（MPR の斜めの断面も含む）。点の列（患者座標 mm）を結んだ線を、サーバーが勧める太さで塗って送る。
     */
    public Outcome scribble(String pluginId, String id, double[][] path, boolean include) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            if (!s.capabilities.scribble()) {
                throw new InferenceException("unsupported-interaction");
            }
            Stroke k = stroke(s.image.grid(), path, s.capabilities.scribbleThickness());
            return prompt(s, "scribble",
                    (c, shape) -> c.addScribble(s.lease, k.values(), k.box(), include, shape));
        }
    }

    record Stroke(int[][] box, byte[] values) {
    }

    /**
     * なぞった線を画素にする。線が 1 つの平面に乗らないものは断る。
     *
     * <p>線の広がりが最も小さい添字の向きを「薄い向き」とし、太さは残りの 2 方向に付ける。撮った断面の上の線は
     * 1 枚のスライスに、直角な断面の上の線は 1 枚の面に収まる。斜めの断面の線は、通る位置の画素を追う。
     */
    static Stroke stroke(InferenceGrid grid, double[][] path, int[] thickness) {
        if (path == null || path.length < 2 || path.length > MAX_STROKE_POINTS) {
            throw new InferenceException("bad-request", "path");
        }
        double[][] c = new double[path.length][];
        for (int n = 0; n < path.length; n++) {
            c[n] = grid.continuousIndexOf(path[n]);
        }
        requireCoplanar(path);
        int[] d = grid.dims();
        int thin = 2;
        double least = Double.MAX_VALUE;
        for (int a : new int[]{2, 1, 0}) {
            double lo = Double.MAX_VALUE;
            double hi = -Double.MAX_VALUE;
            for (double[] p : c) {
                lo = Math.min(lo, p[a]);
                hi = Math.max(hi, p[a]);
            }
            if (hi - lo < least - 1e-6) {
                thin = a;
                least = hi - lo;
            }
        }
        // 太さは {z, y, x} の順
        double[] radius = new double[3];
        for (int a = 0; a < 3; a++) {
            radius[a] = a == thin ? 0 : Math.max(1, thickness[2 - a]) / 2.0;
        }
        Set<Integer> on = new HashSet<>();
        int[] min = {d[0], d[1], d[2]};
        int[] max = {-1, -1, -1};
        for (int n = 1; n < c.length; n++) {
            double[] step = {c[n][0] - c[n - 1][0], c[n][1] - c[n - 1][1], c[n][2] - c[n - 1][2]};
            int steps = Math.max(1, (int) Math.ceil(Math.sqrt(step[0] * step[0] + step[1] * step[1] + step[2] * step[2]) * 2));
            for (int t = 0; t <= steps; t++) {
                double[] p = new double[3];
                for (int a = 0; a < 3; a++) {
                    p[a] = c[n - 1][a] + step[a] * t / steps;
                }
                // 線の通る画素は必ず塗り、そのまわりは太さの楕円の中を塗る
                stamp(on, d, new int[]{(int) Math.round(p[0]), (int) Math.round(p[1]), (int) Math.round(p[2])}, min, max);
                int u = thin == 0 ? 1 : 0;
                int v = thin == 2 ? 1 : 2;
                for (int j = (int) Math.ceil(p[v] - radius[v]); j <= p[v] + radius[v]; j++) {
                    for (int i = (int) Math.ceil(p[u] - radius[u]); i <= p[u] + radius[u]; i++) {
                        double x = (i - p[u]) / radius[u];
                        double y = (j - p[v]) / radius[v];
                        if (x * x + y * y <= 1) {
                            int[] q = new int[3];
                            q[thin] = (int) Math.round(p[thin]);
                            q[u] = i;
                            q[v] = j;
                            stamp(on, d, q, min, max);
                        }
                    }
                }
            }
        }
        int width = max[0] - min[0] + 1;
        int height = max[1] - min[1] + 1;
        byte[] values = new byte[Math.multiplyExact(Math.multiplyExact(width, height), max[2] - min[2] + 1)];
        for (int index : on) {
            int i = index % d[0];
            int j = (index / d[0]) % d[1];
            int k = index / (d[0] * d[1]);
            values[((k - min[2]) * height + (j - min[1])) * width + (i - min[0])] = 1;
        }
        return new Stroke(new int[][]{{min[2], max[2] + 1}, {min[1], max[1] + 1}, {min[0], max[0] + 1}}, values);
    }

    /** 点の列が 1 つの平面に乗ること（患者座標 mm。直線はどれかの平面に乗る）。 */
    private static void requireCoplanar(double[][] path) {
        double[] o = path[0];
        double[] far = null;
        double length = 0;
        for (double[] p : path) {
            double[] v = {p[0] - o[0], p[1] - o[1], p[2] - o[2]};
            double l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
            if (l > length) {
                length = l;
                far = v;
            }
        }
        double[] normal = null;
        double area = 0;
        for (double[] p : path) {
            if (far == null) {
                break;
            }
            double[] v = {p[0] - o[0], p[1] - o[1], p[2] - o[2]};
            double[] x = {far[1] * v[2] - far[2] * v[1], far[2] * v[0] - far[0] * v[2], far[0] * v[1] - far[1] * v[0]};
            double a = Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
            if (a > area) {
                area = a;
                normal = x;
            }
        }
        if (normal == null || area / length <= PLANE_TOLERANCE_MM) {
            return; // 直線か 1 点
        }
        for (double[] p : path) {
            double off = ((p[0] - o[0]) * normal[0] + (p[1] - o[1]) * normal[1] + (p[2] - o[2]) * normal[2]) / area;
            if (Math.abs(off) > PLANE_TOLERANCE_MM) {
                throw new InferenceException("scribble-not-planar");
            }
        }
    }

    private static void stamp(Set<Integer> on, int[] d, int[] q, int[] min, int[] max) {
        for (int a = 0; a < 3; a++) {
            if (q[a] < 0 || q[a] >= d[a]) {
                return;
            }
        }
        on.add((q[2] * d[1] + q[1]) * d[0] + q[0]);
        for (int a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], q[a]);
            max[a] = Math.max(max[a], q[a]);
        }
    }

    // ── 取り消し・全消去・切断の確認 ─────────────────────────────

    public Undone undo(String pluginId, String id) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            if (!s.capabilities.undo()) {
                throw new InferenceException("unsupported-interaction");
            }
            boolean[] ran = new boolean[1];
            Outcome o = prompt(s, "undo", (c, shape) -> {
                NnInteractiveClient.Diff diff = c.undo(s.lease, shape);
                ran[0] = diff.ran();
                return diff;
            });
            return new Undone(ran[0], o);
        }
    }

    public Outcome reset(String pluginId, String id) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            int[] d = s.image.grid().dims();
            return prompt(s, "reset", (c, shape) -> {
                c.resetInteractions(s.lease);
                return new NnInteractiveClient.Diff(new int[][]{{0, d[2]}, {0, d[1]}, {0, d[0]}},
                        new byte[s.image.grid().voxels()], true);
            });
        }
    }

    /** サーバーとのつながりをその場で確かめる。切れていればセッションごと捨てる。 */
    public void alive(String pluginId, String id) {
        Session s = open(pluginId, id, InferenceServerRegistry.NNINTERACTIVE);
        synchronized (s) {
            requireOpen(s);
            try {
                new NnInteractiveClient(s.server, mapper).heartbeat(s.lease);
                s.lastBeat = System.currentTimeMillis();
            } catch (InferenceException e) {
                fail(s, e);
                throw e;
            }
        }
    }

    private interface Prompt {
        NnInteractiveClient.Diff send(NnInteractiveClient c, int[] shape);
    }

    private Outcome prompt(Session s, String type, Prompt p) {
        int[] d = s.image.grid().dims();
        int[] shape = {d[2], d[1], d[0]};
        try (Busy ignored = new Busy(s.server.id())) {
            NnInteractiveClient.Diff diff = p.send(new NnInteractiveClient(s.server, mapper), shape);
            boolean changed = false;
            if (diff.bbox() != null) {
                int[][] b = diff.bbox();
                int w = b[2][1] - b[2][0];
                int at = 0;
                for (int z = b[0][0]; z < b[0][1]; z++) {
                    for (int y = b[1][0]; y < b[1][1]; y++, at += w) {
                        int off = (z * shape[1] + y) * shape[2] + b[2][0];
                        changed |= !java.util.Arrays.equals(s.mask, off, off + w, diff.values(), at, at + w);
                        System.arraycopy(diff.values(), at, s.mask, off, w);
                    }
                }
            }
            s.lastUsed = Instant.now();
            int fg = 0;
            for (byte v : s.mask) {
                fg += v;
            }
            VolumeResult r = new VolumeResult("mask", "mask", "uint8", List.of(new Label(1, "mask")));
            s.results.put(r.id(), r);
            s.data.put(r.id(), s.mask.clone());
            audit.append(event("inference-prompt", s).put("type", type));
            return new Outcome(changed, fg, List.of(r), null, "nnInteractive", s.capabilities.version());
        } catch (InferenceException e) {
            // 手元とサーバーの状態が合わなくなるので、続けない
            fail(s, e);
            throw e;
        }
    }

    // ── 推論（MONAI Label）────────────────────────────────────────

    /**
     * @param output 画像の結果の種類（mask / probability / image）。null はモデルの種類から決める
     * @param labels マスクの番号の宣言。null はサーバーの /info の宣言
     */
    public Outcome infer(String pluginId, String id, String model, JsonNode params, String output,
                         List<Label> labels) {
        Session s = open(pluginId, id, InferenceServerRegistry.MONAILABEL);
        synchronized (s) {
            requireOpen(s);
            MonaiLabelClient.Model m = model == null ? null : s.info.models().get(model);
            if (m == null) {
                throw new InferenceException("unknown-model");
            }
            if (params != null && (!params.isObject() || params.has("image") || params.has("session")
                    || params.toString().getBytes(StandardCharsets.UTF_8).length > MAX_PARAMS)) {
                throw new InferenceException("bad-request", "params");
            }
            String kind = output != null ? output
                    : List.of("segmentation", "annotation", "deepgrow", "deepedit", "scribbles").contains(m.type())
                    ? "mask" : "image";
            if (!List.of("mask", "probability", "image").contains(kind)) {
                throw new InferenceException("unknown-result-kind");
            }
            List<Label> declared = labels != null && !labels.isEmpty() ? labels : declaredLabels(m.labels());
            if (declared.stream().anyMatch(l -> l == null || l.value() < 1 || l.value() > 255 || l.name() == null)) {
                throw new InferenceException("bad-request", "labels");
            }
            try (Busy ignored = new Busy(s.server.id())) {
                MonaiLabelClient.Result r = new MonaiLabelClient(s.server, mapper)
                        .infer(model, s.remoteSession, params == null ? "{}" : params.toString());
                s.lastUsed = Instant.now();
                if (r.json() != null && r.json().length() > MAX_SERVER_JSON) {
                    throw new InferenceException("too-large", "json");
                }
                List<VolumeResult> results = new ArrayList<>();
                byte[] data = null;
                int fg = 0;
                if (r.file() != null) {
                    String rid = kind + "-" + UUID.randomUUID().toString().substring(0, 8);
                    if (kind.equals("mask")) {
                        if (declared.isEmpty()) {
                            throw new InferenceException("no-label-declaration");
                        }
                        data = InferenceResultFile.mask(r.file(), r.fileName(), s.image.grid(),
                                declared.stream().map(Label::value).collect(java.util.stream.Collectors.toSet()));
                        for (byte v : data) {
                            fg += v == 0 ? 0 : 1;
                        }
                        results.add(new VolumeResult(rid, kind, "uint8", declared));
                    } else {
                        float[] f = InferenceResultFile.floats(r.file(), r.fileName(), s.image.grid(),
                                kind.equals("probability"));
                        ByteBuffer b = ByteBuffer.allocate(f.length * 4).order(ByteOrder.LITTLE_ENDIAN);
                        b.asFloatBuffer().put(f);
                        data = b.array();
                        results.add(new VolumeResult(rid, kind, "float32", List.of()));
                    }
                }
                s.data.clear(); // 前の推論の画素は持ち続けない
                s.results.clear();
                if (data != null) {
                    s.data.put(results.get(0).id(), data);
                    s.results.put(results.get(0).id(), results.get(0));
                }
                audit.append(event("inference-infer", s).put("model", model));
                return new Outcome(!results.isEmpty(), fg, results, r.json(), model, s.info.version());
            } catch (InferenceException e) {
                fail(s, e);
                throw e;
            }
        }
    }

    // ── 取り出し・閉じる・状態 ────────────────────────────────────

    public byte[] data(String pluginId, String id, String resultId) {
        byte[] d = owned(pluginId, id).data.get(resultId);
        if (d == null) {
            throw new InferenceException("unknown-result");
        }
        return d;
    }

    public void close(String pluginId, String id) {
        Session s = sessions.get(id);
        if (s == null) {
            return;
        }
        if (!s.pluginId.equals(pluginId)) {
            throw new InferenceException("unknown-session");
        }
        synchronized (s) {
            audit.append(event("inference-closed", s));
            drop(s);
        }
    }

    public List<Status> status() {
        return servers.all().parallelStream().map(this::statusOf).toList();
    }

    Status statusOf(InferenceServerRegistry.Entry e) {
        String state;
        GpuInfo gpu = null;
        try {
            if (InferenceServerRegistry.NNINTERACTIVE.equals(e.kind())) {
                if (!new NnInteractiveClient(e, mapper).healthy()) {
                    throw new InferenceException("server-unreachable");
                }
                // healthz は鍵なしで通る。鍵の誤りは capabilities で分かる
                new NnInteractiveClient(e, mapper).capabilities();
            } else {
                MonaiLabelClient c = new MonaiLabelClient(e, mapper);
                c.info();
                gpu = c.gpu();
            }
            AtomicInteger n = busy.get(e.id());
            state = n != null && n.get() > 0 ? "running" : "idle";
        } catch (InferenceException ex) {
            state = ex.reason().equals("server-unauthorized") ? "unauthorized" : "unreachable";
        }
        return new Status(e.id(), e.label(), e.kind(), state, gpu, Instant.now().toString());
    }

    // ── 内部 ──────────────────────────────────────────────────────

    private final class Busy implements AutoCloseable {
        private final AtomicInteger n;

        Busy(String serverId) {
            n = busy.computeIfAbsent(serverId, k -> new AtomicInteger());
            n.incrementAndGet();
        }

        @Override
        public void close() {
            n.decrementAndGet();
        }
    }

    private Session owned(String pluginId, String id) {
        Session s = id == null ? null : sessions.get(id);
        if (s == null || !s.pluginId.equals(pluginId)) {
            throw new InferenceException("unknown-session");
        }
        return s;
    }

    private Session open(String pluginId, String id, String kind) {
        Session s = owned(pluginId, id);
        if (!s.server.kind().equals(kind)) {
            throw new InferenceException("unsupported-interaction");
        }
        return s;
    }

    private static void requireOpen(Session s) {
        if (s.state != State.OPEN) {
            throw new InferenceException("unknown-session");
        }
    }

    private void fail(Session s, InferenceException e) {
        audit.append(event("inference-failed", s).put("reason", e.reason()));
        log.info("[inference] session failed: {} {}", s.server.id(), e.getMessage());
        drop(s);
    }

    private void drop(Session s) {
        State was = s.state;
        s.state = State.CLOSED;
        sessions.remove(s.id);
        s.image.delete();
        s.data.clear();
        s.mask = null;
        if (was == State.OPENING || was == State.OPEN) {
            try {
                if (s.lease != null) {
                    new NnInteractiveClient(s.server, mapper).release(s.lease);
                }
                if (s.remoteSession != null) {
                    new MonaiLabelClient(s.server, mapper).deleteSession(s.remoteSession);
                }
            } catch (InferenceException e) {
                log.debug("[inference] cannot release on {}: {}", s.server.id(), e.getMessage());
            }
        }
    }

    private boolean expired(Session s) {
        return s.createdAt.plus(CONSENT_TTL).isBefore(Instant.now());
    }

    private void sweep() {
        try {
            for (Session s : List.copyOf(sessions.values())) {
                if ((s.state == State.PENDING || s.state == State.APPROVED) && expired(s)) {
                    audit.append(event("inference-expired", s));
                    drop(s);
                } else if (s.state == State.OPEN && s.lastUsed.plus(IDLE_TTL).isBefore(Instant.now())) {
                    drop(s);
                } else if (s.state == State.OPEN && s.lease != null
                        && System.currentTimeMillis() - s.lastBeat >= s.heartbeatEveryMs) {
                    s.lastBeat = System.currentTimeMillis();
                    try {
                        new NnInteractiveClient(s.server, mapper).heartbeat(s.lease);
                    } catch (InferenceException e) {
                        // 次の操作で理由が出る
                        log.debug("[inference] heartbeat failed: {}", e.getMessage());
                    }
                }
            }
        } catch (RuntimeException e) {
            log.warn("[inference] sweep failed", e);
        }
    }

    @PreDestroy
    void shutdown() {
        timer.shutdownNow();
        List.copyOf(sessions.values()).forEach(this::drop);
    }

    private ObjectNode event(String type, Session s) {
        return audit.event(type).put("requestId", s.id).put("pluginId", s.pluginId).put("endpointId", s.server.id())
                .put("endpointKind", s.server.kind()).put("host", s.server.base().getHost())
                .put("plaintext", "http".equals(s.server.base().getScheme()));
    }

    /** サーバーの /info の番号の宣言（名前→番号）。番号が分からない形は空。 */
    private static List<Label> declaredLabels(Object labels) {
        List<Label> out = new ArrayList<>();
        if (labels instanceof Map<?, ?> map) {
            for (var e : map.entrySet()) {
                if (e.getValue() instanceof Integer v && v >= 1 && v <= 255) {
                    out.add(new Label(v, String.valueOf(e.getKey())));
                }
            }
        }
        out.sort(java.util.Comparator.comparingInt(Label::value));
        return out;
    }

    private static ServerRef ref(InferenceServerRegistry.Entry e) {
        return new ServerRef(e.id(), e.label(), e.kind());
    }

    private static String reason(RuntimeException e) {
        return e instanceof InferenceException i ? i.reason() : e.getClass().getSimpleName();
    }

    private static String sha256(String s) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
