/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import com.vis.graphynext.activity.ActiveWork;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.importer.ImportService;
import com.vis.graphynext.plugin.NetworkSpec;
import com.vis.graphynext.plugin.PluginProperties;
import com.vis.graphynext.plugin.net.PluginNetPolicy.Refused;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.LongSupplier;

/**
 * プラグインに代わって外部と通信する（公開データの検索・取得）。プラグインの画面は CSP で外へ出られないので、
 * 通信先を {@code plugin.json} に宣言させ、本体がその範囲だけを代行する。
 *
 * <p>安全:
 * <ul>
 *   <li>出てよい相手は {@link PluginNetPolicy} が決める（宣言したホスト・https・公開のアドレス）。
 *       リダイレクトは自前で辿り、1 回ずつ同じ検査を通す。</li>
 *   <li>送る見出しは {@code Accept} と、秘密（API キー）から作る {@code Authorization} だけ。Cookie は送らない。
 *       秘密は Electron main が内部の口（{@code /api/internal/**}）から預け、<b>宣言した相手のホストにだけ</b>付ける
 *       （リダイレクトで別のホストへ移ったら付けない）。値は応答にもログにも出さない。</li>
 *   <li>取得したファイルは、大きさとチェックサムを照合してから取り込む。取り込みは {@link ImportService}
 *       （DICOM・ZIP。ZIP の上限は {@code ZipDicomImporter}）。済んだら一時ファイルを消す。</li>
 *   <li>standalone だけ（サーバーに任意の相手へ通信させない）。URL のクエリはログに出さない。</li>
 * </ul>
 */
@Service
@Profile("standalone")
public class PluginNetService implements ActiveWork {

    private static final Logger log = LoggerFactory.getLogger(PluginNetService.class);

    /** 検索・メタデータの応答の上限。これを超える応答は取得（download）で扱う。 */
    static final int MAX_BODY_BYTES = 4 * 1024 * 1024;
    static final int MAX_REDIRECTS = 5;
    /** 名乗る名前（公開データの配布元は、名乗らない自動の取得を断ることがある）。利用者・端末の情報は入れない。 */
    static final String USER_AGENT = "GRAPHY-Next (+https://github.com/tatsunidas/GRAPHY-Next)";
    /** 預かった秘密を覚えておく時間。 */
    static final long GRANT_TTL_MS = 10 * 60 * 1000L;
    /** 終わったジョブ（と残った一時ファイル）を覚えておく時間。過ぎたら一時ファイルごと消す。 */
    static final long FINISHED_TTL_MS = 60 * 60 * 1000L;

    public enum State { QUEUED, DOWNLOADING, DOWNLOADED, IMPORTING, DONE, FAILED, CANCELLED }

    /** 検索・メタデータの応答。 */
    public record Response(int status, String contentType, String body) {
    }

    /** 取得するものの期待値（どれも任意）。合わなければ失敗にして、ファイルを消す。 */
    public record Expect(Long size, String sha256, String md5) {
    }

    /**
     * @param kind         取得したものの種類。"dicom" / "zip" / "other"。取得が済むまで null
     * @param totalBytes   Content-Length。分からなければ −1
     * @param importResult 取り込みの結果（取り込んだ検査の Study UID を含む）。取り込みが済むまで null
     */
    public record Status(String jobId, State state, long receivedBytes, long totalBytes, String filename, String kind,
                         String sha256, String md5, ImportService.ImportResult importResult, String error) {
    }

    private static final class Job {
        final String id;
        final String pluginId;
        volatile State state = State.QUEUED;
        volatile long received;
        volatile long total = -1;
        volatile String filename;
        volatile String kind;
        volatile String sha256;
        volatile String md5;
        volatile Path path;
        volatile ImportService.ImportResult result;
        volatile String error;
        volatile long finishedAt;
        final AtomicBoolean cancelled = new AtomicBoolean();
        final ImportService.Progress progress = new ImportService.Progress();

        Job(String id, String pluginId) {
            this.id = id;
            this.pluginId = pluginId;
        }

        Status toStatus() {
            return new Status(id, state, received, total, filename, kind, sha256, md5, result, error);
        }
    }

    private record Grant(String pluginId, String host, String header, long expiresAt) {
    }

    private static final class CancelledException extends RuntimeException {
    }

    private final ImportService importer;
    private final Path workDir;
    private final HttpClient http;
    private final PluginNetPolicy policy;
    private final LongSupplier usableSpace;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final Map<String, Grant> grants = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "plugin-net");
        t.setDaemon(true);
        return t;
    });

    @Autowired
    public PluginNetService(ImportService importer, StorageLayout layout, PluginProperties props) {
        this(importer, layout.root().resolve(".import"),
                HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER)
                        .connectTimeout(Duration.ofSeconds(15)).build(),
                new PluginNetPolicy(props.isNetTestLoopback()),
                () -> usable(layout.root()));
        if (props.isNetTestLoopback()) {
            log.warn("[plugin-net] 検査用の設定 graphy.plugins.net-test-loopback が有効です（製品では使わない）");
        }
    }

    PluginNetService(ImportService importer, Path workDir, HttpClient http, PluginNetPolicy policy,
                     LongSupplier usableSpace) {
        this.importer = importer;
        this.workDir = workDir;
        this.http = http;
        this.policy = policy;
        this.usableSpace = usableSpace;
    }

    private static long usable(Path root) {
        try {
            return Files.getFileStore(root).getUsableSpace();
        } catch (IOException e) {
            return Long.MAX_VALUE; // 測れないときは止めない（書き込みの失敗はそのまま失敗になる）
        }
    }

    // ------------------------------------------------------------------ 同意（通信先）

    /** 同意の置き場のキー。値は、同意した時点の通信先の一覧（宣言が変わったら取り直す）。 */
    public static final String CONSENT_PREFIX = "plugin.netConsent.";

    /** 同意の値（通信先を並べ替えてつないだもの）。 */
    public static String consentValue(NetworkSpec spec) {
        return spec == null ? "" : String.join(",", spec.hosts().stream().sorted().toList());
    }

    // ------------------------------------------------------------------ 秘密（API キー）

    /**
     * Electron main が預ける秘密から、通信に付ける見出しを作って覚える。返すのは引き換えの札だけ。
     *
     * @throws Refused 宣言に無い秘密・空の値
     */
    public String grant(String pluginId, NetworkSpec spec, String secretName, String value) throws Refused {
        NetworkSpec.Secret s = spec == null ? null : spec.secret(secretName);
        if (s == null) {
            throw new Refused("このプラグインが宣言していない秘密です");
        }
        if (value == null || value.isBlank() || value.length() > 4096 || value.contains("\r") || value.contains("\n")) {
            throw new Refused("秘密の値が正しくありません");
        }
        String header = s.scheme().equals("basic")
                ? "Basic " + Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8))
                : "Bearer " + value;
        purge();
        String id = UUID.randomUUID().toString();
        grants.put(id, new Grant(pluginId, s.host(), header, System.currentTimeMillis() + GRANT_TTL_MS));
        return id;
    }

    private Grant grantFor(String pluginId, String grantId) throws Refused {
        if (grantId == null || grantId.isBlank()) {
            return null;
        }
        Grant g = grants.get(grantId);
        if (g == null || !g.pluginId().equals(pluginId) || g.expiresAt() < System.currentTimeMillis()) {
            throw new Refused("秘密の引き換えが無効です（もう一度やり直してください）");
        }
        return g;
    }

    // ------------------------------------------------------------------ 検索・メタデータ

    public Response request(String pluginId, NetworkSpec spec, String url, String accept, String grantId)
            throws IOException, InterruptedException {
        Grant grant = grantFor(pluginId, grantId);
        HttpResponse<InputStream> res = open(spec, url, accept, grant, Duration.ofSeconds(30));
        try (InputStream in = res.body()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[1 << 14];
            int n;
            while ((n = in.read(buf)) > 0) {
                if (out.size() + n > MAX_BODY_BYTES) {
                    throw new Refused("応答が大きすぎます（上限 " + MAX_BODY_BYTES + " バイト）");
                }
                out.write(buf, 0, n);
            }
            return new Response(res.statusCode(), res.headers().firstValue("Content-Type").orElse(null),
                    out.toString(StandardCharsets.UTF_8));
        }
    }

    /** リダイレクトを辿って、最後の応答（3xx 以外）を返す。本文は呼んだ側が閉じる。 */
    private HttpResponse<InputStream> open(NetworkSpec spec, String url, String accept, Grant grant, Duration timeout)
            throws IOException, InterruptedException {
        if (spec == null) {
            throw new Refused("このプラグインは通信先を宣言していません");
        }
        URI uri = policy.check(url, spec.hosts());
        for (int hop = 0; ; hop++) {
            HttpRequest.Builder b = HttpRequest.newBuilder(uri).timeout(timeout).GET().header("User-Agent", USER_AGENT);
            if (accept != null && accept.matches("[A-Za-z0-9*/+.,;= -]{1,200}")) {
                b.header("Accept", accept);
            }
            // 秘密は、宣言した相手のホストにだけ付ける（リダイレクトで別のホストへ移ったら付けない）
            if (grant != null && grant.host().equals(uri.getHost().toLowerCase(Locale.ROOT))) {
                b.header("Authorization", grant.header());
            }
            HttpResponse<InputStream> res = http.send(b.build(), HttpResponse.BodyHandlers.ofInputStream());
            int code = res.statusCode();
            if (code < 300 || code >= 400 || code == 304) {
                return res;
            }
            res.body().close();
            String loc = res.headers().firstValue("Location").orElse(null);
            if (loc == null) {
                throw new Refused("リダイレクト先がありません（HTTP " + code + "）");
            }
            if (hop >= MAX_REDIRECTS) {
                throw new Refused("リダイレクトが多すぎます");
            }
            uri = policy.check(uri.resolve(loc).toString(), spec.hosts());
        }
    }

    // ------------------------------------------------------------------ 取得

    public Status download(String pluginId, NetworkSpec spec, String url, String grantId, Expect expect)
            throws Refused {
        if (spec == null) {
            throw new Refused("このプラグインは通信先を宣言していません");
        }
        policy.check(url, spec.hosts()); // 受け付ける前に断る（非同期に失敗させない）
        Grant grant = grantFor(pluginId, grantId);
        Expect exp = normalize(expect);
        purge();
        Job job = new Job(UUID.randomUUID().toString(), pluginId);
        jobs.put(job.id, job);
        log.info("[plugin-net] {} job {} queued: {}", pluginId, job.id, redact(url));
        worker.submit(() -> runDownload(job, spec, url, grant, exp));
        return job.toStatus();
    }

    private static Expect normalize(Expect e) throws Refused {
        if (e == null) {
            return new Expect(null, null, null);
        }
        String sha = e.sha256() == null ? null : e.sha256().trim().toLowerCase(Locale.ROOT);
        String md5 = e.md5() == null ? null : e.md5().trim().toLowerCase(Locale.ROOT);
        if (sha != null && !sha.matches("[0-9a-f]{64}") || md5 != null && !md5.matches("[0-9a-f]{32}")
                || e.size() != null && e.size() < 0) {
            throw new Refused("期待値（大きさ・チェックサム）の形が正しくありません");
        }
        return new Expect(e.size(), sha, md5);
    }

    private void runDownload(Job job, NetworkSpec spec, String url, Grant grant, Expect exp) {
        try {
            if (job.cancelled.get()) {
                throw new CancelledException();
            }
            job.state = State.DOWNLOADING;
            fetch(job, spec, url, grant, exp);
            job.state = State.DOWNLOADED;
            log.info("[plugin-net] {} job {} downloaded: {} bytes, kind={}", job.pluginId, job.id, job.received, job.kind);
        } catch (CancelledException e) {
            fail(job, State.CANCELLED, null);
        } catch (Refused e) {
            fail(job, State.FAILED, e.getMessage());
            log.warn("[plugin-net] {} job {} refused: {}", job.pluginId, job.id, e.getMessage());
        } catch (Exception e) {
            fail(job, State.FAILED, e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
            log.warn("[plugin-net] {} job {} failed", job.pluginId, job.id, e);
        }
    }

    private void fetch(Job job, NetworkSpec spec, String url, Grant grant, Expect exp)
            throws IOException, InterruptedException {
        HttpResponse<InputStream> res = open(spec, url, null, grant, Duration.ofSeconds(60));
        if (res.statusCode() != 200) {
            res.body().close();
            throw new Refused("取得できませんでした（HTTP " + res.statusCode() + "）");
        }
        long length = res.headers().firstValueAsLong("Content-Length").orElse(-1);
        if (exp.size() != null && length >= 0 && length != exp.size()) {
            res.body().close();
            throw new Refused("大きさが期待と違います（" + length + " / 期待 " + exp.size() + " バイト）");
        }
        job.total = length >= 0 ? length : (exp.size() != null ? exp.size() : -1);
        long free = usableSpace.getAsLong();
        if (job.total > 0 && job.total > free) {
            res.body().close();
            throw new Refused("保管庫の空き容量が足りません（必要 " + job.total + " バイト・空き " + free + " バイト）");
        }
        job.filename = filename(res.uri());
        Files.createDirectories(workDir);
        Path file = workDir.resolve("plugin-net-" + job.id);
        job.path = file;
        MessageDigest sha = digest("SHA-256");
        MessageDigest md5 = digest("MD5");
        try (InputStream in = res.body(); OutputStream out = Files.newOutputStream(file)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) {
                if (job.cancelled.get()) {
                    throw new CancelledException();
                }
                out.write(buf, 0, n);
                sha.update(buf, 0, n);
                md5.update(buf, 0, n);
                job.received += n;
                if (job.received > free || exp.size() != null && job.received > exp.size()) {
                    throw new Refused(job.received > free
                            ? "保管庫の空き容量が足りません（受信 " + job.received + " バイト・空き " + free + " バイト）"
                            : "大きさが期待を超えました（期待 " + exp.size() + " バイト）");
                }
            }
        }
        if (job.total > 0 && job.received != job.total) {
            throw new Refused("途中で切れました（受信 " + job.received + " / " + job.total + " バイト）");
        }
        job.sha256 = HexFormat.of().formatHex(sha.digest());
        job.md5 = HexFormat.of().formatHex(md5.digest());
        if (exp.sha256() != null && !exp.sha256().equals(job.sha256) || exp.md5() != null && !exp.md5().equals(job.md5)) {
            throw new Refused("チェックサムが期待と違います（配布元のファイルが変わったか、途中で壊れています）");
        }
        job.kind = kindOf(file);
    }

    private static MessageDigest digest(String name) {
        try {
            return MessageDigest.getInstance(name);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String kindOf(Path file) throws IOException {
        byte[] head;
        try (InputStream in = Files.newInputStream(file)) {
            head = in.readNBytes(132);
        }
        if (head.length >= 132 && head[128] == 'D' && head[129] == 'I' && head[130] == 'C' && head[131] == 'M') {
            return "dicom";
        }
        if (head.length >= 4 && head[0] == 'P' && head[1] == 'K' && head[2] == 3 && head[3] == 4) {
            return "zip";
        }
        return "other";
    }

    /** 表示用の名前（URL の末尾）。ディスク上の名前には使わない。 */
    static String filename(URI uri) {
        String p = uri.getPath() == null ? "" : uri.getPath();
        String name = p.substring(p.lastIndexOf('/') + 1).replaceAll("[^A-Za-z0-9._-]", "_");
        if (name.isBlank()) {
            name = "download";
        }
        return name.length() > 120 ? name.substring(name.length() - 120) : name;
    }

    // ------------------------------------------------------------------ 取り込み・後始末

    /** 取得が済んだもの（DICOM・ZIP）を取り込む。結果は {@link #get} の {@code importResult}。 */
    public Status importDownload(String pluginId, String jobId) throws Refused {
        Job job = own(pluginId, jobId);
        if (job == null) {
            return null;
        }
        synchronized (job) {
            if (job.state != State.DOWNLOADED || job.path == null) {
                throw new Refused("取り込めるのは、取得が済んだものだけです");
            }
            if ("other".equals(job.kind)) {
                throw new Refused("DICOM でも ZIP でもないので取り込めません");
            }
            job.state = State.IMPORTING;
        }
        worker.submit(() -> {
            try {
                job.result = importer.importPaths(List.of(job.path.toString()), job.progress);
                cleanup(job);
                job.state = job.cancelled.get() ? State.CANCELLED : State.DONE;
                log.info("[plugin-net] {} job {} imported: {} 件", job.pluginId, job.id, job.result.imported());
            } catch (Exception e) {
                fail(job, State.FAILED, e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
                log.warn("[plugin-net] {} job {} import failed", job.pluginId, job.id, e);
            } finally {
                job.finishedAt = System.currentTimeMillis();
            }
        });
        return job.toStatus();
    }

    public Status get(String pluginId, String jobId) {
        Job job = own(pluginId, jobId);
        return job == null ? null : job.toStatus();
    }

    /** 中止する。済んでいるものは、一時ファイルを消して片付ける。 */
    public Status cancel(String pluginId, String jobId) {
        Job job = own(pluginId, jobId);
        if (job == null) {
            return null;
        }
        job.cancelled.set(true);
        job.progress.cancel();
        if (job.state == State.DOWNLOADED) {
            fail(job, State.CANCELLED, null);
        }
        return job.toStatus();
    }

    /** ほかのプラグインのジョブは見せない。 */
    private Job own(String pluginId, String jobId) {
        Job job = jobId == null ? null : jobs.get(jobId);
        return job != null && job.pluginId.equals(pluginId) ? job : null;
    }

    private void fail(Job job, State state, String error) {
        cleanup(job);
        job.error = error;
        job.state = state;
        job.finishedAt = System.currentTimeMillis();
    }

    private static void cleanup(Job job) {
        Path p = job.path;
        job.path = null;
        if (p != null) {
            try {
                Files.deleteIfExists(p);
            } catch (IOException e) {
                log.warn("[plugin-net] 一時ファイルを消せません: {}", p);
            }
        }
    }

    private void purge() {
        long now = System.currentTimeMillis();
        grants.values().removeIf(g -> g.expiresAt() < now);
        for (Job j : jobs.values()) {
            // 取得したまま取り込まれなかったものも、時間が過ぎたら一時ファイルごと消す（裏に残さない）
            boolean idle = j.state == State.DOWNLOADED && j.finishedAt == 0;
            if (idle) {
                j.finishedAt = now;
            }
            if (j.finishedAt > 0 && now - j.finishedAt > FINISHED_TTL_MS) {
                cleanup(j);
                jobs.remove(j.id);
            }
        }
    }

    /** ログ用。クエリとフラグメントを落とす（秘密が混ざりうる）。 */
    static String redact(String url) {
        try {
            URI u = URI.create(url.trim());
            return u.getScheme() + "://" + u.getHost() + (u.getRawPath() == null ? "" : u.getRawPath())
                    + (u.getRawQuery() != null ? "?…" : "");
        } catch (RuntimeException e) {
            return "(invalid url)";
        }
    }

    @Override
    public String kind() {
        return "pluginNet";
    }

    @Override
    public int activeCount() {
        return (int) jobs.values().stream()
                .filter(j -> j.state == State.QUEUED || j.state == State.DOWNLOADING || j.state == State.IMPORTING)
                .count();
    }

    @Override
    public void cancelAll() {
        jobs.values().forEach(j -> cancel(j.pluginId, j.id));
    }
}
