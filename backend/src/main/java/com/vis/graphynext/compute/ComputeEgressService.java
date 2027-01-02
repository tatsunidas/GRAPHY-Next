/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.vis.graphynext.aimodel.AiModelService;

import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 外へ送る要求と、その承認の札。設計: fw/remote-compute-design.md §4.2。
 *
 * <ol>
 *   <li>{@link #create}: 送る内容（宛先・データセット・コード）を<b>ここで確定</b>し、内容のハッシュを付ける</li>
 *   <li>main が {@link #detail} で内容を<b>自分で取り直して</b>自分のウィンドウに出す（レンダラは内容を渡せない）</li>
 *   <li>main が {@link #decide} で承認／拒否を返す。承認は<b>見せた内容のハッシュ</b>と一致したときだけ通る</li>
 *   <li>送る直前に {@link #consume}。承認済み・5 分以内・内容が変わっていない・<b>1 回きり</b>のときだけ返す</li>
 * </ol>
 * どの出来事も {@link ComputeAuditLog} に残す。
 */
@Service
public class ComputeEgressService {

    static final Duration TTL = Duration.ofMinutes(5);

    public enum Status { PENDING, APPROVED, DENIED, CONSUMED, EXPIRED }

    /** 同意画面と監査に出すデータセットの要約（ファイルの場所は出さない）。 */
    public record DatasetSummary(String handle, String format, long bytes, String sha256, int instances,
                                 int burnedInstances, String modality, boolean localOnly) {
        public DatasetSummary(String handle, String format, long bytes, String sha256, int instances,
                              int burnedInstances, String modality) {
            this(handle, format, bytes, sha256, instances, burnedInstances, modality, false);
        }

        static DatasetSummary of(ComputeDatasetService.Dataset d) {
            return new DatasetSummary(d.handle(), d.format().code(), d.bytes(), d.sha256(), d.instances(),
                    d.burnedInstances(), d.modality(), d.localOnly());
        }
    }

    /** 一括の 1 組（同じコードを走らせる入力の組）。{@code key} はプラグインが付けた名前（患者名を入れない）。 */
    public record Item(String key, List<DatasetSummary> datasets) {
    }

    /**
     * 送る要求。{@code contentHash} は宛先・プラグイン・データセットのハッシュ・コードから作る。
     *
     * @param datasets      <b>全組</b>のデータセットを平らに並べたもの（同意画面はこれを全部出す）
     * @param anonymization 匿名化の方法（同意画面に出す）
     * @param items         一括の組。{@code null} は対話の 1 回（runJob＝組名なしの 1 組。{@link #itemsOrSingle}）
     * @param refused       一括で<b>送らなかった組</b>（組名と理由）。同意画面に出すだけで、内容のハッシュには含めない
     * @param rerun         再実行のとき、同意画面に出す注記（{@code batchId}・{@code attempt}・{@code recordedVersion}・
     *                      {@code currentVersion}・{@code changed}）。表示だけで、内容のハッシュには含めない
     */
    public record EgressRequest(String id, String pluginId, String pluginName, String endpointId,
                                String endpointLabel, String endpointUrl, boolean plaintext,
                                String endpointKind, List<DatasetSummary> datasets, String code, String codeSha256,
                                String anonymization, String contentHash, Instant createdAt, Status status,
                                List<Item> items, List<Map<String, String>> refused, Map<String, String> rerun,
                                AiModelService.Declared model) {
        /** 一括（送らなかった組・再実行の表示なし）。 */
        public EgressRequest(String id, String pluginId, String pluginName, String endpointId,
                             String endpointLabel, String endpointUrl, boolean plaintext, String endpointKind,
                             List<DatasetSummary> datasets, String code, String codeSha256, String anonymization,
                             String contentHash, Instant createdAt, Status status, List<Item> items) {
            this(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext, endpointKind, datasets,
                    code, codeSha256, anonymization, contentHash, createdAt, status, items, null, null, null);
        }

        /** 一括（送らなかった組の表示あり）。 */
        public EgressRequest(String id, String pluginId, String pluginName, String endpointId,
                             String endpointLabel, String endpointUrl, boolean plaintext, String endpointKind,
                             List<DatasetSummary> datasets, String code, String codeSha256, String anonymization,
                             String contentHash, Instant createdAt, Status status, List<Item> items,
                             List<Map<String, String>> refused) {
            this(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext, endpointKind, datasets,
                    code, codeSha256, anonymization, contentHash, createdAt, status, items, refused, null, null);
        }

        /** 対話の 1 回（組なし）。 */
        public EgressRequest(String id, String pluginId, String pluginName, String endpointId,
                             String endpointLabel, String endpointUrl, boolean plaintext, String endpointKind,
                             List<DatasetSummary> datasets, String code, String codeSha256, String anonymization,
                             String contentHash, Instant createdAt, Status status) {
            this(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext, endpointKind, datasets,
                    code, codeSha256, anonymization, contentHash, createdAt, status, null, null, null, null);
        }

        /** モデルの申告なし。 */
        public EgressRequest(String id, String pluginId, String pluginName, String endpointId,
                             String endpointLabel, String endpointUrl, boolean plaintext, String endpointKind,
                             List<DatasetSummary> datasets, String code, String codeSha256, String anonymization,
                             String contentHash, Instant createdAt, Status status, List<Item> items,
                             List<Map<String, String>> refused, Map<String, String> rerun) {
            this(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext, endpointKind, datasets,
                    code, codeSha256, anonymization, contentHash, createdAt, status, items, refused, rerun, null);
        }

        EgressRequest with(Status s) {
            return new EgressRequest(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext,
                    endpointKind, datasets, code, codeSha256, anonymization, contentHash, createdAt, s, items, refused, rerun, model);
        }

        /** 組の一覧。対話の 1 回は「組名なしの 1 組」。 */
        public List<Item> itemsOrSingle() {
            return items != null ? items : List.of(new Item(null, datasets));
        }

        /** 1 組だけの見た目（同じ札の id・内容のハッシュ・宛先のまま、データセットだけをその組のものにする）。 */
        EgressRequest forItem(Item it) {
            return new EgressRequest(id, pluginId, pluginName, endpointId, endpointLabel, endpointUrl, plaintext,
                    endpointKind, it.datasets(), code, codeSha256, anonymization, contentHash, createdAt, status, null, null, rerun, model);
        }
    }

    /** 作らなかった。{@link #reason()} は画面で訳すコード。 */
    public static final class EgressRefused extends RuntimeException {
        private final String reason;

        public EgressRefused(String reason) {
            super(reason);
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }
    }

    static final String ANONYMIZATION = "DICOM PS3.15 Basic Profile + Clean Pixel Data; patient = "
            + ComputeDatasetService.PSEUDONYM;

    private final ComputeEndpointRegistry endpoints;
    private final ComputeDatasetService datasets;
    private final ComputeAuditLog audit;
    private final Map<String, EgressRequest> requests = new ConcurrentHashMap<>();

    public ComputeEgressService(ComputeEndpointRegistry endpoints, ComputeDatasetService datasets,
                                ComputeAuditLog audit) {
        this.endpoints = endpoints;
        this.datasets = datasets;
        this.audit = audit;
    }

    /**
     * 要求を作る。<b>まだ何も送らない。</b>
     *
     * @param handles 本体が作ったデータセット（{@link ComputeDatasetService#create}）。中身はプラグインに渡っていない
     */
    public EgressRequest create(String pluginId, String pluginName, String endpointId, List<String> handles,
                                String code, int maxCodeChars) {
        return create(pluginId, pluginName, endpointId, handles, code, maxCodeChars, null);
    }

    /** @param rerun 再実行のとき同意画面に出す注記（表示だけ・ハッシュに含めない）。通常は null */
    public EgressRequest create(String pluginId, String pluginName, String endpointId, List<String> handles,
                                String code, int maxCodeChars, Map<String, String> rerun) {
        return create(pluginId, pluginName, endpointId, handles, code, maxCodeChars, rerun, null);
    }

    /** @param model プラグインが申告したモデル（同意画面に出すだけ）。申告が無ければ null */
    public EgressRequest create(String pluginId, String pluginName, String endpointId, List<String> handles,
                                String code, int maxCodeChars, Map<String, String> rerun,
                                AiModelService.Declared model) {
        sweep();
        ComputeEndpointRegistry.Entry ep = endpoints.get(endpointId)
                .orElseThrow(() -> new EgressRefused("unknown-endpoint"));
        String codeProblem = CodeInspector.inspect(code, maxCodeChars);
        if (codeProblem != null) {
            auditRefused(pluginId, endpointId, codeProblem, code);
            throw new EgressRefused(codeProblem);
        }
        List<DatasetSummary> ds = new ArrayList<>();
        for (String h : handles == null ? List.<String>of() : handles) {
            DatasetSummary s = DatasetSummary.of(datasets.get(h).orElseThrow(() -> new EgressRefused("unknown-dataset")));
            if (s.localOnly() && !"local".equals(ep.kind())) {
                throw new EgressRefused("dataset-local-only"); // local 限定で通したデータは外の計算機へ送らない
            }
            ds.add(s);
        }
        String codeSha = sha256(code);
        String url = ep.endpoint().base().toString();
        boolean plaintext = "http".equals(ep.endpoint().base().getScheme());
        String id = "egr_" + UUID.randomUUID();
        String hash = contentHash(pluginId, endpointId, url, ds, codeSha);
        EgressRequest r = new EgressRequest(id, pluginId, pluginName == null ? pluginId : pluginName, endpointId,
                ep.label(), url, plaintext, ep.kind(), List.copyOf(ds), code, codeSha, ANONYMIZATION, hash, Instant.now(),
                Status.PENDING, null, null, rerun, model);
        requests.put(id, r);
        ObjectNode line = base("egress-requested", r);
        line.put("codeHead", ComputeAuditLog.codeHead(code)).put("codeChars", code.length());
        audit.append(line);
        auditRerun(r);
        return r;
    }

    /** 一括の組名: 英数字・{@code . _ -} の 64 字まで。<b>患者名を入れないこと</b>（台帳・監査に残る）。 */
    static final java.util.regex.Pattern ITEM_KEY = java.util.regex.Pattern.compile("[A-Za-z0-9._-]{1,64}");

    /**
     * 一括の要求を作る（同じコードを、組ごとの入力で走らせる）。<b>まだ何も送らない</b>。同意は全組で 1 回。
     *
     * @param itemHandles 組名 → その組のデータセットのハンドル（順序を保つ）
     */
    public EgressRequest createBatch(String pluginId, String pluginName, String endpointId,
                                     java.util.LinkedHashMap<String, List<String>> itemHandles, String code,
                                     int maxCodeChars) {
        return createBatch(pluginId, pluginName, endpointId, itemHandles, code, maxCodeChars, List.of());
    }

    /** @param refused 送れずに外した組（組名と理由）。同意画面に出す（黙って減らさない） */
    public EgressRequest createBatch(String pluginId, String pluginName, String endpointId,
                                     java.util.LinkedHashMap<String, List<String>> itemHandles, String code,
                                     int maxCodeChars, List<Map<String, String>> refused) {
        return createBatch(pluginId, pluginName, endpointId, itemHandles, code, maxCodeChars, refused, null);
    }

    /** @param rerun 再実行のとき同意画面に出す注記（表示だけ・ハッシュに含めない）。通常は null */
    public EgressRequest createBatch(String pluginId, String pluginName, String endpointId,
                                     java.util.LinkedHashMap<String, List<String>> itemHandles, String code,
                                     int maxCodeChars, List<Map<String, String>> refused, Map<String, String> rerun) {
        sweep();
        if (itemHandles == null || itemHandles.isEmpty()) {
            throw new EgressRefused("no-items");
        }
        for (String k : itemHandles.keySet()) {
            if (k == null || !ITEM_KEY.matcher(k).matches()) {
                throw new EgressRefused("bad-item-key");
            }
        }
        ComputeEndpointRegistry.Entry ep = endpoints.get(endpointId)
                .orElseThrow(() -> new EgressRefused("unknown-endpoint"));
        String codeProblem = CodeInspector.inspect(code, maxCodeChars);
        if (codeProblem != null) {
            auditRefused(pluginId, endpointId, codeProblem, code);
            throw new EgressRefused(codeProblem);
        }
        List<Item> items = new ArrayList<>();
        List<DatasetSummary> flat = new ArrayList<>();
        for (var e : itemHandles.entrySet()) {
            List<DatasetSummary> ds = new ArrayList<>();
            for (String h : e.getValue() == null ? List.<String>of() : e.getValue()) {
                DatasetSummary s = DatasetSummary.of(datasets.get(h).orElseThrow(() -> new EgressRefused("unknown-dataset")));
                if (s.localOnly() && !"local".equals(ep.kind())) {
                    throw new EgressRefused("dataset-local-only"); // local 限定で通したデータは外の計算機へ送らない
                }
                ds.add(s);
            }
            items.add(new Item(e.getKey(), List.copyOf(ds)));
            flat.addAll(ds);
        }
        String codeSha = sha256(code);
        String url = ep.endpoint().base().toString();
        boolean plaintext = "http".equals(ep.endpoint().base().getScheme());
        String id = "egr_" + UUID.randomUUID();
        String hash = contentHashBatch(pluginId, endpointId, url, items, codeSha);
        EgressRequest r = new EgressRequest(id, pluginId, pluginName == null ? pluginId : pluginName, endpointId,
                ep.label(), url, plaintext, ep.kind(), List.copyOf(flat), code, codeSha, ANONYMIZATION, hash,
                Instant.now(), Status.PENDING, List.copyOf(items), List.copyOf(refused), rerun);
        requests.put(id, r);
        ObjectNode line = base("egress-requested", r);
        line.put("codeHead", ComputeAuditLog.codeHead(code)).put("codeChars", code.length());
        audit.append(line);
        audit.append(audit.event("compute-batch-requested").put("requestId", id).put("pluginId", pluginId)
                .put("endpointId", endpointId).put("items", items.size()).put("datasets", flat.size())
                .put("totalBytes", flat.stream().mapToLong(DatasetSummary::bytes).sum()));
        auditRerun(r);
        return r;
    }

    /**
     * データセットを作る前の検査（宛先・コード）。弾いたら<b>監査ログに残して</b>理由を返す。
     * 匿名化は重いので、送れないと分かっている要求に対しては走らせない。
     *
     * @return 拒否の理由。問題なければ null
     */
    /** 宛先が kind=local（この PC の外へデータを出さない計算機）か。未登録なら false。 */
    public boolean isLocalEndpoint(String endpointId) {
        return endpointId != null && endpoints.get(endpointId).map(e -> "local".equals(e.kind())).orElse(false);
    }

    public String precheck(String pluginId, String endpointId, String code, int maxCodeChars) {
        String reason = endpointId == null || endpoints.get(endpointId).isEmpty() ? "unknown-endpoint"
                : CodeInspector.inspect(code, maxCodeChars);
        if (reason != null) {
            auditRefused(pluginId, endpointId, reason, code);
        }
        return reason;
    }

    /** 送る前に弾いたこと（権限が無い等）を監査ログに残す。 */
    public void refused(String pluginId, String endpointId, String reason) {
        auditRefused(pluginId, endpointId, reason, null);
    }

    /** 再実行の要求を作ったことを残す（元の台帳の組・試行・版の違いの有無だけ。UID・患者情報は入れない）。 */
    private void auditRerun(EgressRequest r) {
        if (r.rerun() == null) {
            return;
        }
        audit.append(audit.event("compute-rerun-requested").put("requestId", r.id()).put("pluginId", r.pluginId())
                .put("batchId", r.rerun().get("batchId")).put("attempt", r.rerun().get("attempt"))
                .put("versionChanged", "true".equals(r.rerun().get("changed"))));
    }

    /**
     * 承認済みの<b>再実行</b>の要求（まだ使っていないもの）。再実行の口が「これは再実行の札か」を確かめるのに使う
     * （プラグインの通常の札を、窓の口から使わせない）。承認前・使用済み・期限切れ・再実行でないものは空。
     */
    public Optional<EgressRequest> approvedRerun(String id) {
        EgressRequest r = current(id);
        return r != null && r.status() == Status.APPROVED && r.rerun() != null ? Optional.of(r) : Optional.empty();
    }

    /** main が同意画面に出すための全文。期限切れ・決定済みなら空。 */
    public Optional<EgressRequest> detail(String id) {
        EgressRequest r = current(id);
        return r != null && r.status() == Status.PENDING ? Optional.of(r) : Optional.empty();
    }

    /**
     * main からの承認／拒否。承認は<b>見せた内容のハッシュ</b>が今の内容と一致するときだけ通る。
     *
     * @return 決定後の状態。対象が無い・期限切れ・決定済み・ハッシュ違いなら空
     */
    public Optional<Status> decide(String id, boolean approve, String contentHash) {
        return decide(id, approve, contentHash, ConsentRoute.UNKNOWN);
    }

    public Optional<Status> decide(String id, boolean approve, String contentHash, ConsentRoute route) {
        EgressRequest r = current(id);
        if (r == null || r.status() != Status.PENDING) {
            return Optional.empty();
        }
        if (approve && !r.contentHash().equals(contentHash)) {
            audit.append(base("egress-hash-mismatch", r));
            return Optional.empty();
        }
        Status s = approve ? Status.APPROVED : Status.DENIED;
        if (!requests.replace(id, r, r.with(s))) {
            return Optional.empty(); // 同時に決定された
        }
        audit.append(route.addTo(base(approve ? "egress-approved" : "egress-denied", r)));
        if (!approve) {
            r.datasets().forEach(d -> datasets.discard(d.handle()));
        }
        return Optional.of(s);
    }

    /**
     * 送る直前に呼ぶ。承認済み・期限内・データセットが残っている・<b>1 回目</b>のときだけ返す。
     * 返したら札は使用済みになる。
     */
    public Optional<EgressRequest> consume(String id) {
        EgressRequest r = current(id);
        if (r == null || r.status() != Status.APPROVED) {
            return Optional.empty();
        }
        for (DatasetSummary d : r.datasets()) {
            if (datasets.get(d.handle()).isEmpty()) {
                return Optional.empty();
            }
        }
        if (!requests.replace(id, r, r.with(Status.CONSUMED))) {
            return Optional.empty(); // 同時に使われた
        }
        audit.append(base("egress-consumed", r));
        return Optional.of(r);
    }

    /**
     * {@link #consume} に「そのプラグインの要求であること」を足したもの。別のプラグインの承認を横取りさせない。
     * 違うプラグインのものなら札は使わない（持ち主はまだ使える）。
     */
    public Optional<EgressRequest> consumeFor(String pluginId, String id) {
        EgressRequest r = current(id);
        // 再実行の札は窓の口（consumeRerun）だけが使う。プラグインの口から使わせない
        if (r == null || !r.pluginId().equals(pluginId) || r.rerun() != null) {
            return Optional.empty();
        }
        return consume(id);
    }

    /** 再実行の札を使う（窓の口）。再実行でない札・未承認・使用済みは空。 */
    public Optional<EgressRequest> consumeRerun(String id) {
        return approvedRerun(id).flatMap(r -> consume(id));
    }

    public Optional<Status> status(String id) {
        EgressRequest r = current(id);
        return Optional.ofNullable(r == null ? null : r.status());
    }

    /** 期限切れなら EXPIRED にして返す。 */
    private EgressRequest current(String id) {
        EgressRequest r = id == null ? null : requests.get(id);
        if (r == null) {
            return null;
        }
        if ((r.status() == Status.PENDING || r.status() == Status.APPROVED)
                && r.createdAt().plus(TTL).isBefore(Instant.now())) {
            EgressRequest expired = r.with(Status.EXPIRED);
            if (requests.replace(id, r, expired)) {
                audit.append(base("egress-expired", r));
                r.datasets().forEach(d -> datasets.discard(d.handle()));
            }
            return requests.get(id);
        }
        return r;
    }

    private void sweep() {
        Instant old = Instant.now().minus(TTL.multipliedBy(12));
        requests.values().removeIf(r -> r.createdAt().isBefore(old));
        for (String id : List.copyOf(requests.keySet())) {
            current(id);
        }
    }

    private ObjectNode base(String event, EgressRequest r) {
        ObjectNode line = audit.event(event)
                .put("requestId", r.id())
                .put("pluginId", r.pluginId())
                .put("endpointId", r.endpointId())
                .put("host", hostOf(r.endpointUrl()))
                .put("plaintext", r.plaintext())
                .put("endpointKind", r.endpointKind())
                .put("codeSha256", r.codeSha256())
                .put("contentHash", r.contentHash());
        ArrayNode arr = line.putArray("datasets");
        for (DatasetSummary d : r.datasets()) {
            arr.addObject().put("format", d.format()).put("bytes", d.bytes()).put("sha256", d.sha256())
                    .put("instances", d.instances()).put("burnedInstances", d.burnedInstances())
                    .put("modality", d.modality());
        }
        return line;
    }

    private void auditRefused(String pluginId, String endpointId, String reason, String code) {
        ObjectNode line = audit.event("egress-refused").put("pluginId", pluginId).put("endpointId", endpointId)
                .put("reason", reason);
        if (code != null) {
            line.put("codeSha256", sha256(code)).put("codeChars", code.length());
        }
        audit.append(line);
    }

    private static String hostOf(String url) {
        try {
            return java.net.URI.create(url).getHost();
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    static String contentHash(String pluginId, String endpointId, String url, List<DatasetSummary> ds,
                              String codeSha) {
        StringBuilder sb = new StringBuilder("v1\n").append(pluginId).append('\n').append(endpointId).append('\n')
                .append(url).append('\n').append(codeSha).append('\n');
        for (DatasetSummary d : ds) {
            sb.append(d.handle()).append(' ').append(d.format()).append(' ').append(d.sha256()).append(' ')
                    .append(d.bytes()).append('\n');
        }
        return sha256(sb.toString());
    }

    /** 一括の内容のハッシュ（v2）。<b>組の名前と境目</b>を含める——組の分け方を変えるとハッシュが変わる。 */
    static String contentHashBatch(String pluginId, String endpointId, String url, List<Item> items,
                                   String codeSha) {
        StringBuilder sb = new StringBuilder("v2\n").append(pluginId).append('\n').append(endpointId).append('\n')
                .append(url).append('\n').append(codeSha).append('\n');
        for (Item it : items) {
            sb.append("item ").append(it.key()).append(' ').append(it.datasets().size()).append('\n');
            for (DatasetSummary d : it.datasets()) {
                sb.append(d.handle()).append(' ').append(d.format()).append(' ').append(d.sha256()).append(' ')
                        .append(d.bytes()).append('\n');
            }
        }
        return sha256(sb.toString());
    }

    static String sha256Hex(byte[] b) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    static String sha256(String s) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
