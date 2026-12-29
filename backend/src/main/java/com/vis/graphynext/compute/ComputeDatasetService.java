/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.anonymize.AnonymizeConfig;
import com.vis.graphynext.anonymize.AnonymizeService;
import com.vis.graphynext.anonymize.AnonymizeSource;
import com.vis.graphynext.anonymize.PixelCodec;
import org.dcm4che3.data.Tag;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 外部の計算機へ送るデータセットを作る。設計: fw/remote-compute-design.md §3。
 *
 * <p>🔑 <b>匿名化は既存の {@link AnonymizeService} がする</b>（{@link AnonymizeService#anonymizeSeries}）。
 * ここが足すのは「外へ出してよいか」の判定（{@link RemoteBurnPolicy}）と、出力の形（dicom-zip / npz）だけ。
 *
 * <p>返すのは<b>ハンドル</b>（{@code dsh_<uuid>}）だけで、プラグインに中身は渡さない。
 * 計算機へのアップロードは本体がハンドルから行う（段 5）。プラグインに生のバイト列を外へ送る口を持たせないため。
 */
@Service
public class ComputeDatasetService {

    private static final Logger log = LoggerFactory.getLogger(ComputeDatasetService.class);
    /** 作ったデータセットを残す時間。送り終わるか、これを過ぎたら消す。 */
    static final Duration TTL = Duration.ofHours(2);
    /** 置き換える患者 ID / 氏名。 */
    static final String PSEUDONYM = "GRAPHY-ANON";

    public enum Format {
        DICOM_ZIP("dicom-zip", ".zip"), NPZ("npz", ".npz"),
        /** NIfTI-1（.nii.gz・float32）。書き出し専用（計算機への送信には使えない）。 */
        NIFTI("nifti", ".nii.gz");

        final String code;
        final String extension;

        Format(String code, String extension) {
            this.code = code;
            this.extension = extension;
        }

        public String code() {
            return code;
        }

        /** 計算機への送信（egress）で使える形式。{@link #NIFTI} は書き出し専用なので含めない（送信側の同意画面・規則の範囲外）。 */
        public static Optional<Format> forEgress(String code) {
            return of(code).filter(f -> f != NIFTI);
        }

        public static Optional<Format> of(String code) {
            for (Format f : values()) {
                if (f.code.equals(code)) {
                    return Optional.of(f);
                }
            }
            return Optional.empty();
        }
    }

    /**
     * 作ったデータセット。{@code file} は本体の中でだけ使う（外へは出さない）。
     *
     * @param sha256          ファイルの SHA-256（同意画面と監査ログに出す。段 4）
     * @param burnedInstances マスクで焼き込みを塗ったインスタンス数
     */
    public record Dataset(String handle, Format format, Path file, long bytes, String sha256, int instances,
                          int burnedInstances, String sourceStudyUid, String sourceSeriesUid, String modality,
                          Instant createdAt, boolean localOnly, NiftiInfo niftiInfo) {
        public Dataset(String handle, Format format, Path file, long bytes, String sha256, int instances,
                       int burnedInstances, String sourceStudyUid, String sourceSeriesUid, String modality,
                       Instant createdAt, boolean localOnly) {
            this(handle, format, file, bytes, sha256, instances, burnedInstances, sourceStudyUid, sourceSeriesUid,
                    modality, createdAt, localOnly, null);
        }

        public Dataset(String handle, Format format, Path file, long bytes, String sha256, int instances,
                       int burnedInstances, String sourceStudyUid, String sourceSeriesUid, String modality,
                       Instant createdAt) {
            this(handle, format, file, bytes, sha256, instances, burnedInstances, sourceStudyUid, sourceSeriesUid,
                    modality, createdAt, false, null);
        }
    }

    /**
     * NIfTI の書き出しの補足（呼び出し側が利用者・プラグインに伝える）。
     *
     * @param phases    時相の数（3D は 1）
     * @param dtSeconds 時相の間隔（秒）。均等と確かめられなかった・時刻が無いときは 0（推測で埋めない）
     */
    public record NiftiInfo(int phases, double dtSeconds) {
    }

    /** 作らなかった（送ってはいけない・形が合わない）。{@link #reason()} は画面で訳すコード。 */
    public static final class DatasetRefused extends RuntimeException {
        private final String reason;

        public DatasetRefused(String reason, String detail) {
            super(reason + (detail == null ? "" : ": " + detail));
            this.reason = reason;
        }

        public String reason() {
            return reason;
        }
    }

    private final AnonymizeService anonymizer;
    private final PixelCodec codec;
    private final ObjectMapper mapper;
    private final Map<String, Dataset> datasets = new ConcurrentHashMap<>();
    /** 承認済みの一括に属するデータ。待ちの組のデータを期限（{@link #TTL}）で消さないために、その組が終わるまで保持する。 */
    private final java.util.Set<String> held = ConcurrentHashMap.newKeySet();
    /** 匿名化済みデータの一時フォルダの置き場（OS の一時フォルダ。テストだけが差し替える）。 */
    private volatile Path tmpRoot = Path.of(System.getProperty("java.io.tmpdir"));
    private volatile java.util.function.LongSupplier spaceProbe;

    void useTempRoot(Path root) {
        this.tmpRoot = root;
    }

    public ComputeDatasetService(AnonymizeService anonymizer, PixelCodec codec, ObjectMapper mapper) {
        this.anonymizer = anonymizer;
        this.codec = codec;
        this.mapper = mapper;
    }

    /**
     * 1 シリーズを匿名化してデータセットにする。
     *
     * @throws DatasetRefused 焼き込みの規則で送れない／匿名化に失敗したインスタンスがある／npz にできない形
     */
    public Dataset create(String studyUid, String seriesUid, Format format) {
        return create(studyUid, seriesUid, format, false);
    }

    /**
     * @param localDestination 送り先が kind=local の計算機か。true のときだけ、単純X線（CR/DX/MG/PX/IO）をマスク無しで通す。
     *                         通したデータセットは {@code localOnly} になり、local 以外の宛先には送れない
     */
    public Dataset create(String studyUid, String seriesUid, Format format, boolean localDestination) {
        sweep();
        if (anonymizer.isWeb()) {
            throw new DatasetRefused("web-mode", null);
        }
        AnonymizeService.SeriesBurnFacts facts = anonymizer.seriesBurnFacts(studyUid, seriesUid);
        RemoteBurnPolicy.Decision decision = RemoteBurnPolicy.decide(facts, localDestination);
        if (!decision.allowed()) {
            log.info("[compute] dataset refused: series={} reason={} modalities={}", seriesUid, decision.reason(),
                    facts.modalities());
            throw new DatasetRefused(decision.reason(), null);
        }
        AnonymizeConfig cfg = format == Format.NIFTI ? niftiConfig() : remoteConfig();
        String handle = "dsh_" + UUID.randomUUID();
        Path dir = null;
        try {
            dir = Files.createTempDirectory(tmpRoot, "graphy-compute-");
            Path file = dir.resolve("dataset" + format.extension);
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            AnonymizeService.Result r;
            NiftiInfo niftiInfo = null;
            String modality = facts.modalities().size() == 1 ? facts.modalities().iterator().next() : null;
            try (OutputStream out = new DigestOutputStream(Files.newOutputStream(file), sha)) {
                if (format == Format.NPZ || format == Format.NIFTI) {
                    VolumeAssembler va = new VolumeAssembler(codec);
                    r = anonymizer.anonymizeSeries(studyUid, seriesUid, cfg, decision.burnIn(), va);
                    if (va.failure() != null) {
                        throw new DatasetRefused(va.failure(), null);
                    }
                    check(r, decision);
                    try {
                        if (format == Format.NIFTI) {
                            NiftiWriter.Info info = NiftiWriter.write(out, va, va.assemble4d());
                            niftiInfo = new NiftiInfo(info.phases(), info.dtSeconds());
                            if (info.stepSource() != null) {
                                log.info("[compute] nifti single slice: slice step from {}", info.stepSource());
                            }
                            if (info.phases() > 1) {
                                log.info("[compute] nifti 4D: phases={} ordered by {} dt={}s", info.phases(), info.timeKey(),
                                        info.dtSeconds() > 0 ? String.valueOf(info.dtSeconds()) : "unknown(0)");
                            }
                        } else {
                            va.writeNpz(out, mapper);
                        }
                    } catch (VolumeAssembler.UnsupportedLayout e) {
                        throw new DatasetRefused(e.getMessage(), null); // 並べてみて分かる形（重なり・欠け）
                    }
                } else {
                    try (ZipOutputStream zip = new ZipOutputStream(out)) {
                        int[] n = {0};
                        r = anonymizer.anonymizeSeries(studyUid, seriesUid, cfg, decision.burnIn(), (ds, ts) -> {
                            // 匿名化後の UID で名前を付ける（元の UID をファイル名に残さない）
                            zip.putNextEntry(new ZipEntry(String.format("%05d_%s.dcm", ++n[0],
                                    ds.getString(Tag.SOPInstanceUID))));
                            AnonymizeService.writeDicom(ds, ts, zip);
                            zip.closeEntry();
                        });
                        check(r, decision);
                    }
                }
            }
            Dataset d = new Dataset(handle, format, file, Files.size(file), HexFormat.of().formatHex(sha.digest()),
                    r.instances(), r.burnedInstances(), studyUid, seriesUid, modality, Instant.now(), decision.localOnly(), niftiInfo);
            datasets.put(handle, d);
            log.info("[compute] dataset {} {} instances={} burned={} bytes={}", handle, format.code, d.instances(),
                    d.burnedInstances(), d.bytes());
            return d;
        } catch (DatasetRefused e) {
            deleteDir(dir);
            throw e;
        } catch (IOException e) {
            deleteDir(dir);
            throw new UncheckedIOException(e);
        } catch (NoSuchAlgorithmException e) {
            deleteDir(dir);
            throw new IllegalStateException(e);
        }
    }

    /** 推論サーバーへ送るボリューム（匿名化済み）。{@link #assembleForInference} */
    record InferenceVolume(VolumeAssembler assembler, VolumeAssembler.Assembled assembled, int instances,
                           int burnedInstances, String modality) {
    }

    /**
     * 推論サーバー用に、1 シリーズを匿名化してメモリのボリュームにする。焼き込みの規則・匿名化の設定は
     * 外部の計算機（{@link #create}）と同じ（「この PC」の緩和は使わない）。
     */
    InferenceVolume assembleForInference(String studyUid, String seriesUid) {
        if (anonymizer.isWeb()) {
            throw new DatasetRefused("web-mode", null);
        }
        AnonymizeService.SeriesBurnFacts facts = anonymizer.seriesBurnFacts(studyUid, seriesUid);
        RemoteBurnPolicy.Decision decision = RemoteBurnPolicy.decide(facts, false);
        if (!decision.allowed()) {
            log.info("[compute] inference volume refused: series={} reason={}", seriesUid, decision.reason());
            throw new DatasetRefused(decision.reason(), null);
        }
        VolumeAssembler va = new VolumeAssembler(codec);
        try {
            AnonymizeService.Result r = anonymizer.anonymizeSeries(studyUid, seriesUid, remoteConfig(),
                    decision.burnIn(), va);
            if (va.failure() != null) {
                throw new DatasetRefused(va.failure(), null);
            }
            check(r, decision);
            String modality = facts.modalities().size() == 1 ? facts.modalities().iterator().next() : null;
            return new InferenceVolume(va, va.assemble(), r.instances(), r.burnedInstances(), modality);
        } catch (VolumeAssembler.UnsupportedLayout e) {
            throw new DatasetRefused(e.getMessage(), null);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** web の NIfTI 書き出しの結果。 */
    public record WebNifti(int instances, NiftiInfo info, String modality) {
    }

    /**
     * web: PACS から読んだ 1 シリーズを NIfTI にして {@code out} へ書く。standalone の {@link #create} と同じ
     * {@link VolumeAssembler}・{@link NiftiWriter} を通すので、幾何と値は同じ（段 2b）。
     *
     * <p>web の出力はサーバー機の外（利用者のブラウザ）へ出るので、焼き込みは「外へ出る」規則
     * （{@code localDestination=false}）で判定する。web にはローカルの索引もマスクも無いので、判定の材料は
     * <b>取得した元の画像</b>（Modality・SOPClassUID・BurnedInAnnotation）から集める。マスクは受け付けない
     * （焼き込みが普通にある種類は、既存の理由コードで断る）。断るときは {@code out} に何も書かない。
     *
     * @param progress 1 枚匿名化するごとに呼ぶ（進行の表示用。null 可）
     * @throws DatasetRefused 断った（理由コードは standalone と同じ。{@code burnin-declared} など）
     */
    public WebNifti writeNiftiFromSource(AnonymizeSource source, OutputStream out, Runnable progress) {
        FactsSource facts = new FactsSource(source);
        VolumeAssembler va = new VolumeAssembler(codec);
        AnonymizeService.Result r = anonymizer.anonymize(facts, niftiConfig(), false, id -> null, true, (ds, ts) -> {
            va.accept(ds, ts);
            if (progress != null) {
                progress.run();
            }
        });
        if (va.failure() != null) {
            throw new DatasetRefused(va.failure(), null);
        }
        RemoteBurnPolicy.Decision none = new RemoteBurnPolicy.Decision(true, null, false);
        check(r, none);
        RemoteBurnPolicy.Decision decision = RemoteBurnPolicy.decide(facts.toFacts(r.instances()), false);
        if (!decision.allowed()) {
            log.info("[compute] web nifti refused: reason={} modalities={}", decision.reason(), facts.modalities);
            throw new DatasetRefused(decision.reason(), null);
        }
        try {
            NiftiWriter.Info info = NiftiWriter.write(out, va, va.assemble4d());
            String modality = facts.modalities.size() == 1 ? facts.modalities.iterator().next() : null;
            return new WebNifti(r.instances(), new NiftiInfo(info.phases(), info.dtSeconds()), modality);
        } catch (VolumeAssembler.UnsupportedLayout e) {
            throw new DatasetRefused(e.getMessage(), null);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** 読み元を包み、開いた元の画像から焼き込みの判定材料（Modality・SOP クラス・BurnedInAnnotation）を集める。 */
    private static final class FactsSource implements AnonymizeSource {
        private final AnonymizeSource delegate;
        final java.util.Set<String> modalities = new java.util.TreeSet<>();
        final java.util.Set<String> sopClasses = new java.util.TreeSet<>();
        int burnedYes;

        FactsSource(AnonymizeSource delegate) {
            this.delegate = delegate;
        }

        @Override
        public java.util.List<Item> list() {
            return delegate.list();
        }

        @Override
        public Opened open(Item item) throws IOException {
            Opened o = delegate.open(item);
            org.dcm4che3.data.Attributes ds = o.dataset();
            String mod = ds.getString(Tag.Modality);
            if (mod != null && !mod.isBlank()) {
                modalities.add(mod.strip());
            }
            String sop = ds.getString(Tag.SOPClassUID);
            if (sop != null && !sop.isBlank()) {
                sopClasses.add(sop.strip());
            }
            if ("YES".equalsIgnoreCase(ds.getString(Tag.BurnedInAnnotation, "").strip())) {
                burnedYes++;
            }
            return o;
        }

        AnonymizeService.SeriesBurnFacts toFacts(int instances) {
            // web にはマスクが無い: 全インスタンスが「マスク無し」
            return new AnonymizeService.SeriesBurnFacts(
                    new AnonymizeService.BurnPreflight(0, 0, instances, java.util.List.of()),
                    burnedYes, modalities, sopClasses, instances);
        }
    }

    public Optional<Dataset> get(String handle) {
        Dataset d = handle == null ? null : datasets.get(handle);
        if (d != null && expired(d)) {
            discard(handle);
            return Optional.empty();
        }
        return Optional.ofNullable(d);
    }

    /** 一括の組のデータを、{@link #discard} されるまで期限で消さない。 */
    public void hold(String handle) {
        if (handle != null && datasets.containsKey(handle)) {
            held.add(handle);
        }
    }

    /** 一時フォルダの空き（バイト）。一括の途中で「残りの組が入るか」を見るのに使う。 */
    public long usableSpace() {
        return spaceProbe != null ? spaceProbe.getAsLong() : tmpRoot.toFile().getUsableSpace();
    }

    /** テストだけが差し替える（空きが足りない状況を作る）。 */
    void useSpaceProbe(java.util.function.LongSupplier probe) {
        this.spaceProbe = probe;
    }

    /** 送り終えた・要らなくなったデータセットを消す。 */
    public void discard(String handle) {
        held.remove(handle);
        Dataset d = datasets.remove(handle);
        if (d != null) {
            deleteDir(d.file().getParent());
        }
    }

    /**
     * 外へ出す匿名化の設定。<b>PS3.15 の Basic プロファイル</b>（保持オプション無し＝いちばん厳しい）に、
     * 焼き込みを塗る {@code CleanPixelData} だけを足す。UID は置き換わり、日付・記述は消える。
     * 画像の幾何（位置・向き・画素間隔）は匿名化の対象外なので残る（npz の幾何に要る）。
     */
    public static AnonymizeConfig remoteConfig() {
        AnonymizeConfig cfg = new AnonymizeConfig();
        cfg.addOption(AnonymizeConfig.Option.CleanPixelData);
        cfg.setReplacePatientId(PSEUDONYM);
        cfg.setReplacePatientName(PSEUDONYM);
        return cfg;
    }

    /**
     * NIfTI の書き出し用。{@link #remoteConfig()} に、時刻を残す Retain Longitudinal Temporal Information（日付はずらす）を足す。
     * 時相の並べ替えと時相間隔（AcquisitionTime）に要るため。時刻はメモリの中で時相の間隔を求めるのに使うだけで、NIfTI には書かない
     * （患者の識別・日付は今までどおり置き換わる・消える）。
     */
    static AnonymizeConfig niftiConfig() {
        AnonymizeConfig cfg = remoteConfig();
        cfg.addOption(AnonymizeConfig.Option.RetainLongitudinalTemporalInformationModifiedDates);
        return cfg;
    }

    /** 匿名化の結果を確かめる。1 件でも失敗・塗り残しがあれば送らない（半端なものを外に出さない）。 */
    private static void check(AnonymizeService.Result r, RemoteBurnPolicy.Decision decision) {
        if (!r.errors().isEmpty()) {
            throw new DatasetRefused("anonymize-failed", r.errors().get(0));
        }
        if (r.instances() == 0) {
            throw new DatasetRefused("series-not-found", null);
        }
        if (decision.burnIn() && (r.burnedInstances() != r.instances())) {
            // 事前検査では塗れるはずだった。塗れなかったものがあれば外に出さない
            throw new DatasetRefused("burnin-incomplete",
                    r.burnedInstances() + "/" + r.instances());
        }
    }

    /**
     * 異常終了で残った一時フォルダ・ファイル（{@code graphy-compute-*}）を消す。起動時に呼ぶ。
     * メモリの表にあるものと、{@link #TTL} より新しいものは消さない——同じ PC で別のアプリ（開発版とインストール版など）が
     * 同時に動いていても、そちらのデータを消さないため。取り残しのうち新しいものは、次の掃除で消える。
     *
     * @return 消した件数
     */
    public int sweepOrphans() {
        return sweepOrphans(TTL);
    }

    int sweepOrphans(Duration minAge) {
        java.util.Set<Path> live = new java.util.HashSet<>();
        for (Dataset d : datasets.values()) {
            if (d.file() != null && d.file().getParent() != null) {
                live.add(d.file().getParent().toAbsolutePath().normalize());
            }
        }
        int n = 0;
        try (var s = Files.newDirectoryStream(tmpRoot, "graphy-compute-*")) {
            for (Path p : s) {
                try {
                    if (live.contains(p.toAbsolutePath().normalize())
                            || Instant.now().minus(minAge).isBefore(Files.getLastModifiedTime(p).toInstant())) {
                        continue;
                    }
                    if (Files.isDirectory(p)) {
                        deleteDir(p);
                    } else {
                        Files.deleteIfExists(p);
                    }
                    n++;
                } catch (IOException e) {
                    log.debug("[compute] cannot remove leftover {}: {}", p, e.toString());
                }
            }
        } catch (IOException e) {
            log.debug("[compute] cannot scan {}: {}", tmpRoot, e.toString());
        }
        return n;
    }

    private void sweep() {
        for (Dataset d : datasets.values()) {
            if (expired(d)) {
                discard(d.handle());
            }
        }
    }

    private boolean expired(Dataset d) {
        return !held.contains(d.handle()) && d.createdAt().plus(TTL).isBefore(Instant.now());
    }

    private static void deleteDir(Path dir) {
        if (dir == null) {
            return;
        }
        try (var s = Files.walk(dir)) {
            s.sorted(java.util.Comparator.reverseOrder()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {
                    // 一時フォルダ。消せなければ OS に任せる
                }
            });
        } catch (IOException ignored) {
            // 同上
        }
    }
}
