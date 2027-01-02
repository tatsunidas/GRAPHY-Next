/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.dicom.Mosaic;
import com.vis.graphynext.dicom.ParametricMapFrameExpander;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.dcm4che3.io.DicomOutputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 匿名化（属性＋Pixel 焼き込み）のオーケストレーション。standalone のローカルファイルを読み、
 * 匿名化して ZIP / フォルダへ出力する（web は WADO 取得が必要なため未対応）。
 */
@Service
public class AnonymizeService {

    private static final Logger log = LoggerFactory.getLogger(AnonymizeService.class);

    private final DicomInstanceRepository repo;
    private final AnonymizeMaskStore maskStore;
    private final ObjectProvider<WebDicomDataService> webProvider;
    private final PixelCodec codec;
    private final StorageLayout layout;
    private final DicomAnonymizerEngine engine = new DicomAnonymizerEngine();

    public AnonymizeService(DicomInstanceRepository repo, AnonymizeMaskStore maskStore,
                            ObjectProvider<WebDicomDataService> webProvider, PixelCodec codec,
                            StorageLayout layout) {
        this.repo = repo;
        this.maskStore = maskStore;
        this.webProvider = webProvider;
        this.codec = codec;
        this.layout = layout;
    }

    /**
     * 匿名化の結果。
     *
     * @param notBurnedInstances 焼き込みを要求されたのに<b>1 画素も塗れなかった</b>インスタンス数
     *                           （マスク未登録のシリーズなど）。
     *                           🔴 これらは Clean Pixel Data を申告していないので、
     *                           <b>受け取り側から見ると焼き込み文字が残ったまま</b>。0 でなければ
     *                           利用者に見せる必要がある（{@code burnedInstances} が 0 でも
     *                           従来はそれが異常だと分からなかった）。
     * @param partiallyBurnedInstances multi-frame で<b>一部のフレームだけ</b>塗ったインスタンス数。
     *                           🔴 これも申告しない。63 フレーム中 1 枚だけ塗って「除去済み」と
     *                           宣言していたのが 2026-09-24 に見つかった不具合で、残り 62 枚には
     *                           患者名が残っていた。塗った事実と「きれいになった」は別物。
     * @param skippedDocuments   中に文書（PDF など）を持つため出力しなかったインスタンス数
     *                           （{@link #isExcludedDocument}）。{@code instances} には含まない。
     */
    public record Result(int studies, int series, int instances, int burnedInstances, int notBurnedInstances,
            int partiallyBurnedInstances, long usedSeed, List<String> errors, int skippedDocuments) {
    }

    /**
     * 出力に含めない文書のインスタンスか。文書の中の文字は属性の匿名化では消せず、中身を空にして
     * 出すと題名などに患者名が残ったままになる。利用者が中身のタグを「残す」と指定したときだけ通す。
     */
    static boolean isExcludedDocument(Attributes ds, AnonymizeConfig cfg) {
        return ds.contains(Tag.EncapsulatedDocument)
                && !cfg.getManualRetainTags().contains(Tag.EncapsulatedDocument);
    }

    public boolean isWeb() {
        return webProvider.getIfAvailable() != null;
    }

    /** 匿名化して ZIP ストリームへ出力。 */
    @Transactional(readOnly = true)
    public Result anonymizeToZip(List<String> studyUids, AnonymizeConfig cfg, boolean burnIn, OutputStream out)
            throws IOException {
        try (ZipOutputStream zos = new ZipOutputStream(out)) {
            return run(studyUids, cfg, burnIn, (ds, tsuid) -> {
                String name = ds.getString(Tag.StudyInstanceUID) + "/" + ds.getString(Tag.SeriesInstanceUID)
                        + "/" + ds.getString(Tag.SOPInstanceUID) + ".dcm";
                zos.putNextEntry(new ZipEntry(name));
                writePart10(ds, tsuid, zos);
                zos.closeEntry();
            });
        }
    }

    /** 匿名化してフォルダへ出力（standalone）。 */
    @Transactional(readOnly = true)
    public Result anonymizeToFolder(List<String> studyUids, AnonymizeConfig cfg, boolean burnIn, String destination)
            throws IOException {
        Path dest = Path.of(destination);
        if (!dest.isAbsolute()) {
            throw new IOException("出力先は絶対パスで指定してください: " + destination);
        }
        Files.createDirectories(dest);
        return run(studyUids, cfg, burnIn, (ds, tsuid) -> {
            Path dir = dest.resolve(ds.getString(Tag.StudyInstanceUID)).resolve(ds.getString(Tag.SeriesInstanceUID));
            Files.createDirectories(dir);
            Path f = dir.resolve(ds.getString(Tag.SOPInstanceUID) + ".dcm");
            try (OutputStream fo = Files.newOutputStream(f)) {
                writePart10(ds, tsuid, fo);
            }
        });
    }

    /** 検査単位で匿名化して {@code sink} へ渡す（standalone のジョブ用。出力の置き場はジョブ側が決める）。 */
    @Transactional(readOnly = true)
    public Result anonymizeStudies(List<String> studyUids, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
        return run(studyUids, cfg, burnIn, sink);
    }

    /**
     * 匿名化済みの 1 インスタンスを受け取る先。{@code tsuid} は出力に使う転送構文
     * （焼き込みで伸長したら非圧縮になっている）。
     */
    public interface Sink {
        void accept(Attributes anonymized, String tsuid) throws IOException;
    }

    /**
     * <b>1 シリーズだけ</b>を匿名化して {@code sink} へ渡す（外部の計算機へ送るデータを作るため。
     * fw/remote-compute-design.md §3）。匿名化・焼き込みは {@link #anonymizeToZip} と同じ経路を通る。
     */
    @Transactional(readOnly = true)
    public Result anonymizeSeries(String studyUid, String seriesUid, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
        return runOn(repo.findBySeries(studyUid, seriesUid), cfg, burnIn, sink);
    }

    /** 匿名化済みのインスタンスを Part 10 形式で書く（{@link #anonymizeSeries} の受け取り側が使う）。 */
    public static void writeDicom(Attributes ds, String tsuid, OutputStream out) throws IOException {
        writePart10(ds, tsuid, out);
    }

    /** 事前見積り（ZIP を流し始める前の健全性チェック用）。 */
    public record Preflight(int indexed, int resolvable, List<String> problems) {
    }

    /**
     * 出力対象になるインスタンスが実際に何件あるかを、書き出す前に数える。
     *
     * <p>ZIP はストリーミングで返すため、**1 バイトでも流し始めたらステータスコードを変えられない**。
     * その状態で 0 件になると「HTTP 200 ＋ 中身が空（22 バイト）の正常な ZIP」が返り、UI は
     * 成功メッセージを出してしまう（利用者からは「ZIP が空だった」としか見えない）。
     * そうならないよう、controller はこれを先に呼んで 0 件なら 409 で弾く。
     */
    @Transactional(readOnly = true)
    public Preflight preflight(List<String> studyUids) {
        List<String> problems = new ArrayList<>();
        int indexed = 0;
        int resolvable = 0;
        for (String su : studyUids) {
            if (su == null || su.isBlank()) {
                continue;
            }
            List<DicomInstance> insts = repo.findByStudyInstanceUid(su);
            if (insts.isEmpty()) {
                problems.add("索引にインスタンスがありません: study " + su);
                continue;
            }
            for (DicomInstance inst : insts) {
                indexed++;
                if (fileOf(inst) == null) {
                    if (problems.size() < 20) {
                        problems.add("ファイル無し: " + inst.getSopInstanceUid() + " (" + layout.resolveForWrite(inst) + ")");
                    }
                } else {
                    resolvable++;
                }
            }
        }
        return new Preflight(indexed, resolvable, problems);
    }

    /**
     * 焼き込みの事前検査。
     *
     * @param burnable   マスクがあり、実際に塗れるインスタンス数
     * @param blocked    <b>マスクはあるのに塗れない</b>インスタンス数。🔴 これがあると
     *                   「登録したのに残っている」出力になる。1 件でもあれば中止する
     * @param unmasked   マスクの無いシリーズのインスタンス数。申告しないので DICOM としては
     *                   正直だが、利用者は気づけないので件数を見せる
     * @param problems   {@code blocked} の理由（先頭のいくつか）
     */
    public record BurnPreflight(int burnable, int blocked, int unmasked, List<String> problems) {
    }

    /**
     * 焼き込みが<b>本当に実行できるか</b>を、1 バイトも書き出す前に確かめる。
     *
     * <p>🔴 <b>ここが無かったために、利用者は「マスクを登録したのに効かない」出力を
     * 気づかずに受け取っていた</b>（2026-09-24）。ZIP はストリーミングなので 1 バイト流したら
     * ステータスを変えられず、`copy` の事後警告も ZIP には出せない。**事前に判定するしかない。**
     *
     * <p>判定は実処理と同じ {@link #geometryOf} と {@link PixelCodec#isUncompressed} を通す
     * ——「検査は通ったのに塗れなかった」を作らないため。画素は読まない
     * （{@code IncludeBulkData.NO} ＋ PixelData の手前まで）ので、件数が多くても header 読みだけで済む。
     */
    @Transactional(readOnly = true)
    public BurnPreflight burnPreflight(List<String> studyUids) {
        List<DicomInstance> all = new ArrayList<>();
        for (String su : studyUids) {
            if (su == null || su.isBlank()) {
                continue;
            }
            all.addAll(repo.findByStudyInstanceUid(su));
        }
        return burnPreflightOf(all);
    }

    /**
     * 1 シリーズの焼き込みに関わる事実（外部へ送ってよいかの判定材料。fw/remote-compute-design.md §3.2）。
     *
     * @param preflight          {@link #burnPreflight} と同じ判定（マスクで塗れるか）
     * @param burnedInYes        <b>元ファイル</b>の BurnedInAnnotation が YES のインスタンス数。
     *                           🔴 出力側の値は見ない（匿名化の出力は塗ったときだけ NO を書く）
     * @param modalities         索引のモダリティ
     * @param sopClassUids       索引の SOP クラス
     * @param instances          シリーズのインスタンス数（ファイルの有無によらない）
     */
    public record SeriesBurnFacts(BurnPreflight preflight, int burnedInYes, java.util.Set<String> modalities,
            java.util.Set<String> sopClassUids, int instances) {
    }

    @Transactional(readOnly = true)
    public SeriesBurnFacts seriesBurnFacts(String studyUid, String seriesUid) {
        List<DicomInstance> insts = repo.findBySeries(studyUid, seriesUid);
        int yes = 0;
        java.util.Set<String> mods = new java.util.TreeSet<>();
        java.util.Set<String> sops = new java.util.TreeSet<>();
        for (DicomInstance inst : insts) {
            if (inst.getModality() != null) {
                mods.add(inst.getModality());
            }
            if (inst.getSopClassUid() != null) {
                sops.add(inst.getSopClassUid());
            }
            Path src = fileOf(inst);
            if (src == null) {
                continue;
            }
            try (DicomInputStream in = new DicomInputStream(src.toFile())) {
                in.setIncludeBulkData(IncludeBulkData.NO);
                in.readFileMetaInformation();
                Attributes ds = in.readDataset(-1, Tag.PixelData); // 画素は読まない
                if ("YES".equalsIgnoreCase(ds.getString(Tag.BurnedInAnnotation, "").strip())) {
                    yes++;
                }
            } catch (IOException e) {
                // 読めないファイルは匿名化の段で errors に載る。ここでは数えない
            }
        }
        return new SeriesBurnFacts(burnPreflightOf(insts), yes, mods, sops, insts.size());
    }

    private BurnPreflight burnPreflightOf(List<DicomInstance> instances) {
        List<String> problems = new ArrayList<>();
        int burnable = 0;
        int blocked = 0;
        int unmasked = 0;
        {
            for (DicomInstance inst : instances) {
                Path src = fileOf(inst);
                if (src == null) {
                    continue; // ファイル欠けは preflight() の担当
                }
                AnonymizeMaskStore.SeriesMask mask = maskStore.get(inst.getSeriesInstanceUid());
                if (mask == null) {
                    unmasked++;
                    continue;
                }
                String why = burnBlocker(src, mask, inst.getSopInstanceUid());
                if (why == null) {
                    burnable++;
                } else {
                    blocked++;
                    if (problems.size() < 10) {
                        problems.add(inst.getSopInstanceUid() + ": " + why);
                    }
                }
            }
        }
        return new BurnPreflight(burnable, blocked, unmasked, problems);
    }

    /** 塗れない理由（塗れるなら null）。画素は読まない。 */
    private String burnBlocker(Path src, AnonymizeMaskStore.SeriesMask mask, String sopInstanceUid) {
        Attributes ds;
        String tsuid;
        try (DicomInputStream in = new DicomInputStream(src.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            in.readFileMetaInformation();
            ds = in.readDataset(-1, Tag.PixelData); // 0028 群まで読めれば足りる
            tsuid = in.getTransferSyntax();
        } catch (Exception e) {
            return "読み込めません (" + e.getMessage() + ")";
        }
        return burnBlockerOf(ds, tsuid, mask, sopInstanceUid);
    }

    /** {@link #burnBlocker} の判定本体（ヘッダを読んだ後。web のジョブも同じ判定を通す）。 */
    String burnBlockerOf(Attributes ds, String tsuid, AnonymizeMaskStore.SeriesMask mask,
            String sopInstanceUid) {
        boolean applies = false;
        for (AnonymizeMaskStore.MaskPolygon p : mask.allPolygons()) {
            if (p.appliesTo(sopInstanceUid)) {
                applies = true;
                break;
            }
        }
        if (!applies) {
            return "このインスタンスに適用されるマスクがありません";
        }
        if (ParametricMapFrameExpander.handles(ds)) {
            return "float の画素（Parametric Map）は焼き込みで塗れません";
        }
        if (Mosaic.tiles(ds) == null
                && mask.allPolygons().stream().anyMatch(p -> p.mosaicTile() && p.appliesTo(sopInstanceUid))) {
            return "モザイクの画像ではないため、タイル内の座標のマスクは塗れません";
        }
        if (geometryOf(ds) == null) {
            return "画素の並びが焼き込みに対応していません"
                    + "（BitsAllocated=" + ds.getInt(Tag.BitsAllocated, 0)
                    + " PlanarConfiguration=" + ds.getInt(Tag.PlanarConfiguration, 0) + "）";
        }
        if (!PixelCodec.isUncompressed(tsuid) && !codec.available()) {
            return "圧縮画像（" + tsuid + "）を伸長できません: " + codec.unavailableReason();
        }
        return null;
    }

    private Result run(List<String> studyUids, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
        // 対象インスタンスを収集
        List<DicomInstance> all = new ArrayList<>();
        java.util.Set<String> studySet = new java.util.LinkedHashSet<>();
        for (String su : studyUids) {
            if (su == null || su.isBlank()) {
                continue;
            }
            all.addAll(repo.findByStudyInstanceUid(su));
            studySet.add(su);
        }
        return runOn(new LocalAnonymizeSource(all, this::fileOf), studySet, cfg, burnIn, maskStore::get, false, sink);
    }

    private Result runOn(List<DicomInstance> all, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
        java.util.Set<String> studySet = new java.util.LinkedHashSet<>();
        for (DicomInstance i : all) {
            studySet.add(i.getStudyInstanceUid());
        }
        return runOn(new LocalAnonymizeSource(all, this::fileOf), studySet, cfg, burnIn, maskStore::get, false, sink);
    }

    /**
     * 読み元を指定して匿名化する（web: PACS から取る {@link WebAnonymizeSource}）。
     * 匿名化・焼き込みは standalone と同じ {@link #runOn} を通る。
     */
    public Result anonymize(AnonymizeSource source, AnonymizeConfig cfg, boolean burnIn, Sink sink) {
        return anonymize(source, cfg, burnIn, maskStore::get, false, sink);
    }

    /**
     * 焼き込みマスクを呼び出し側が持つ版（web のジョブ。マスクはサーバー全体の表ではなく要求ごとに持つ）。
     *
     * @param strictBurn true なら、マスクがあるのに塗れない画像をその画像の失敗に数える
     *                   （standalone が書き出す前の事前検査で止めているのと同じ判定。
     *                   塗れていない画像が混ざった出力を渡さないため）
     */
    public Result anonymize(AnonymizeSource source, AnonymizeConfig cfg, boolean burnIn,
            java.util.function.Function<String, AnonymizeMaskStore.SeriesMask> maskOf, boolean strictBurn, Sink sink) {
        java.util.Set<String> studySet = new java.util.LinkedHashSet<>();
        for (AnonymizeSource.Item i : source.list()) {
            studySet.add(i.studyUid());
        }
        return runOn(source, studySet, cfg, burnIn, maskOf, strictBurn, sink);
    }

    /** 渡された読み元の全インスタンスを匿名化する（検査単位・シリーズ単位の共通部分）。 */
    private Result runOn(AnonymizeSource source, java.util.Set<String> studySet, AnonymizeConfig cfg,
            boolean burnIn, java.util.function.Function<String, AnonymizeMaskStore.SeriesMask> maskOf,
            boolean strictBurn, Sink sink) {
        List<AnonymizeSource.Item> all = source.list();
        List<String> errors = new ArrayList<>();
        java.util.Set<String> seriesSet = new java.util.LinkedHashSet<>();
        // 患者マッピングを事前構築
        long dateSeed = resolveDateSeed(cfg);
        Map<String, DicomAnonymizerEngine.PatientMapping> pmap = buildPatientMappings(all, cfg, dateSeed);
        Map<String, String> uidMap = new HashMap<>();
        boolean cleanPixel = cfg.hasOption(AnonymizeConfig.Option.CleanPixelData) && burnIn;

        int instances = 0;
        int burned = 0;
        int notBurned = 0;
        int partiallyBurned = 0;
        int skippedDocuments = 0;
        for (AnonymizeSource.Item inst : all) {
            if (Thread.currentThread().isInterrupted()) {
                throw new java.util.concurrent.CancellationException("匿名化が中止されました");
            }
            // 読み元の後始末（web の一時ファイル）は、出力（sink）まで終えてから行う
            try (AnonymizeSource.Opened opened = source.open(inst)) {
                Attributes ds = opened.dataset();
                String tsuid = opened.transferSyntax();
                if (isExcludedDocument(ds, cfg)) {
                    skippedDocuments++;
                    continue;
                }
                String origPat = inst.patientId() == null ? "" : inst.patientId();
                DicomAnonymizerEngine.PatientMapping pm = pmap.get(origPat);
                if (pm == null) {
                    // 索引に患者 ID が無い等でマッピングを引けない場合。日付シフトは
                    // 同じ導出式で決めるので、この経路でも患者内の一貫性は保たれる。
                    int shift = cfg.hasOption(AnonymizeConfig.Option.RetainLongitudinalTemporalInformationModifiedDates)
                            ? DateShifter.shiftDaysFor(origPat, dateSeed) : 0;
                    pm = new DicomAnonymizerEngine.PatientMapping(
                            cfg.getReplacePatientId(), cfg.getReplacePatientName(), shift);
                }

                // 焼き込み（属性匿名化前に元 seriesUid で判定）。
                // 🔴 塗れたかどうかは **インスタンス単位** で決まる（マスクが無いシリーズもあるし、
                // multi-frame では一部フレームしか指定されていないこともある）。その事実を申告へ渡す。
                boolean pixelCleaned = false;
                String outTs = tsuid;
                if (cleanPixel) {
                    AnonymizeMaskStore.SeriesMask mask = maskOf.apply(inst.seriesUid());
                    if (strictBurn && mask != null) {
                        String why = burnBlockerOf(ds, tsuid, mask, inst.sopUid());
                        if (why != null) {
                            throw new IOException("焼き込めません: " + why);
                        }
                    }
                    BurnOutcome b = mask == null ? BurnOutcome.notAttempted()
                            : burnInto(ds, tsuid, mask, inst.sopUid(), cfg.getBurnDilatePx());
                    if (b.decompressed()) {
                        // 伸長したものは非圧縮として書き出す（再圧縮は lossy 再エンコードの劣化を持ち込む）。
                        outTs = UID.ExplicitVRLittleEndian;
                    }
                    if (b.fullyCleaned()) {
                        pixelCleaned = true;
                        burned++;
                    } else if (b.framesPainted() > 0) {
                        // 🔴 塗ったが全フレームではない。申告はしない（BurnedInAnnotation は原本のまま）。
                        partiallyBurned++;
                    } else {
                        notBurned++;
                    }
                }
                engine.deidentify(ds, cfg, pm, uidMap,
                        new DicomAnonymizerEngine.InstanceDeidFacts(pixelCleaned));
                seriesSet.add(ds.getString(Tag.SeriesInstanceUID));
                sink.accept(ds, outTs);
                instances++;
            } catch (AnonymizeSource.Missing e) {
                errors.add(e.getMessage());
            } catch (Exception e) {
                errors.add(inst.sopUid() + ": " + e.getMessage());
            }
        }
        log.info("Anonymize: studies={} instances={} burned={} partial={} notBurned={} documents={} errors={}",
                studySet.size(), instances, burned, partiallyBurned, notBurned, skippedDocuments, errors.size());
        return new Result(studySet.size(), seriesSet.size(), instances, burned, notBurned, partiallyBurned,
                dateSeed, errors, skippedDocuments);
    }

    /**
     * 日付シフトに使う種を決める。
     *
     * <p>{@code randomSeed} が指定されていればそれを使い、無ければ 1 回だけ生成して
     * {@link Result#usedSeed()} で返す。<b>返さないと「後日その患者だけ追加でエクスポートしたら
     * 日付が別方向にずれた」という事故を防げない</b>——利用者が控えて次回に指定できることが要件。
     *
     * <p>⚠ 患者 ID のシャッフルには使わない。{@code randomSeed} 未指定のときシャッフルしないのは
     * 既存の挙動なので、日付のためにここを変えない。
     */
    private static long resolveDateSeed(AnonymizeConfig cfg) {
        if (cfg.getRandomSeed() != null) {
            return cfg.getRandomSeed();
        }
        // 🔴 2^53 未満に収める。JSON の数値は JS では double なので、Long の全域を返すと
        // 画面に出た時点で下位桁が失われ、**控えた種を次回に指定しても同じ日付にならない**。
        // 種の役割は「利用者が控えて再現できること」なので、再現できない値を返すのは無意味。
        return new java.security.SecureRandom().nextLong() & ((1L << 53) - 1);
    }

    /** 患者ごとの新 ID/Name を決める（単一→置換文字列、複数→連番。randomSeed で順序撹拌）。 */
    private static Map<String, DicomAnonymizerEngine.PatientMapping> buildPatientMappings(
            List<AnonymizeSource.Item> all, AnonymizeConfig cfg, long dateSeed) {
        java.util.LinkedHashSet<String> pids = new java.util.LinkedHashSet<>();
        for (AnonymizeSource.Item i : all) {
            pids.add(i.patientId() == null ? "" : i.patientId());
        }
        List<String> list = new ArrayList<>(pids);
        Collections.sort(list);
        if (cfg.getRandomSeed() != null) {
            Collections.shuffle(list, new Random(cfg.getRandomSeed()));
        }
        String idPrefix = blank(cfg.getReplacePatientId(), "ANON");
        String namePrefix = blank(cfg.getReplacePatientName(), "ANON");
        boolean single = list.size() == 1;
        // 日付シフトは Modified Dates を選んだときだけ効かせる（それ以外は 0＝従来どおり）。
        boolean shiftDates = cfg.hasOption(AnonymizeConfig.Option.RetainLongitudinalTemporalInformationModifiedDates);
        Map<String, DicomAnonymizerEngine.PatientMapping> map = new LinkedHashMap<>();
        int n = 1;
        for (String orig : list) {
            String newId = single ? idPrefix : String.format("%s%03d", idPrefix, n);
            String newName = single ? namePrefix : namePrefix + "^" + n;
            // 🔴 オフセットは「種と元 PatientID」の純関数。ここでの並び（list は上でシャッフル
            // され得る）に依存しないので、対象範囲が変わっても同じ患者には同じ値が出る。
            int shift = shiftDates ? DateShifter.shiftDaysFor(orig, dateSeed) : 0;
            map.put(orig, new DicomAnonymizerEngine.PatientMapping(newId, newName, shift));
            n++;
        }
        return map;
    }

    /**
     * 1 インスタンスの焼き込み結果。
     *
     * <p>🔴 <b>「塗った」と「きれいになった」は別物。</b> multi-frame で 1 枚だけ塗っても
     * そのインスタンスの焼き込み文字は消えていない。113101 / {@code BurnedInAnnotation=NO} を
     * 申告してよいのは {@link #fullyCleaned()} のときだけ（2026-09-24 に見つかった偽申告の再発防止）。
     *
     * @param framesPainted 実際に塗ったフレーム数（タイル内の座標のマスクがあるモザイクは、塗ったタイル数）
     * @param framesTotal   そのインスタンスのフレーム数（同上、タイル数）
     * @param decompressed  圧縮画素を伸長したか（出力を非圧縮 TS にする必要がある）
     */
    record BurnOutcome(int framesPainted, int framesTotal, boolean decompressed) {

        static BurnOutcome notAttempted() {
            return new BurnOutcome(0, 0, false);
        }

        /** そのインスタンスの全フレーム（モザイクは全タイル）を塗れたか。 */
        boolean fullyCleaned() {
            return framesTotal > 0 && framesPainted == framesTotal;
        }
    }

    /**
     * マスク領域を一定値（0）で潰す。
     *
     * <p>矩形・楕円・ポリゴン・クローズドフリーハンドはすべて {@code MaskPolygon} へ潰れており、
     * {@link PolygonRasterizer} が「行ごとの連続区間」を返すので、<b>画素アドレス計算は
     * 矩形時代のまま</b>（区間の決め方だけが変わった）。
     *
     * <p>⚠ 「黒く塗る」ではなく「<b>一定値で潰す</b>」。0 は {@code MONOCHROME1} では白、
     * signed では中間値、{@code PALETTE COLOR} では 0 番の色になる。判読不能化という目的は
     * どれでも満たすので値は 0 のままでよい。
     *
     * <p><b>圧縮 TS は伸長してから塗る</b>（{@link PixelCodec}）。XA は JPEG が標準なので、
     * 伸長しないと焼き込み除去が事実上使えない。伸長するのは<b>実際に塗る対象があるときだけ</b>
     * ——マスクの無いインスタンスまで作り替えるとファイルが 10〜20 倍に膨らむ。
     *
     * <p>🔴 塗れない条件では <b>何もしない</b>。呼び出し元はその事実を
     * {@code InstanceDeidFacts} でエンジンへ渡すので、<b>申告もされない</b>（安全側）。
     */
    private BurnOutcome burnInto(Attributes ds, String tsuid, AnonymizeMaskStore.SeriesMask mask,
            String sopInstanceUid, int dilatePx) throws IOException {
        Geometry g = geometryOf(ds);
        if (g == null) {
            return BurnOutcome.notAttempted();
        }

        // このインスタンスに効く多角形だけに絞る（rects は多角形へ正規化済み）。
        List<AnonymizeMaskStore.MaskPolygon> polys = new ArrayList<>();
        for (AnonymizeMaskStore.MaskPolygon p : mask.allPolygons()) {
            if (p.appliesTo(sopInstanceUid)) {
                polys.add(p);
            }
        }
        if (polys.isEmpty()) {
            return BurnOutcome.notAttempted();
        }

        boolean decompressed = false;
        byte[] px;
        if (PixelCodec.isUncompressed(tsuid)) {
            px = ds.getBytes(Tag.PixelData);
        } else {
            px = codec.decompress(ds, tsuid);
            decompressed = px != null;
        }
        int frameSize = g.rows() * g.cols() * g.bps();
        if (px == null || px.length < frameSize) {
            return BurnOutcome.notAttempted();
        }

        // モザイクのタイル内の座標の多角形は、タイルを仮想のフレームとして塗る。
        boolean tiled = polys.stream().anyMatch(AnonymizeMaskStore.MaskPolygon::mosaicTile);
        Mosaic.Tiles tiles = tiled ? Mosaic.tiles(ds) : null;

        boolean changed = false;
        int painted = 0;
        for (int f = 0; f < g.frames(); f++) {
            int base = f * frameSize;
            boolean paintedThisFrame = false;
            for (AnonymizeMaskStore.MaskPolygon p : polys) {
                if (!p.mosaicTile() && p.appliesToFrame(f, mask.frames())) {
                    paintedThisFrame |= fill(px, base, g, p, 0, 0, g.cols(), g.rows(), dilatePx);
                }
            }
            changed |= paintedThisFrame;
            if (tiles == null) {
                painted += paintedThisFrame ? 1 : 0;
                continue;
            }
            for (int k = 0; k < tiles.count(); k++) {
                boolean paintedThisTile = false;
                for (AnonymizeMaskStore.MaskPolygon p : polys) {
                    if (p.mosaicTile() && p.appliesToFrame(k, mask.frames())) {
                        paintedThisTile |= fill(px, base, g, p, k % tiles.grid() * tiles.width(),
                                k / tiles.grid() * tiles.height(), tiles.width(), tiles.height(), dilatePx);
                    }
                }
                changed |= paintedThisTile;
                painted += paintedThisTile ? 1 : 0;
            }
        }
        if (changed || decompressed) {
            // 伸長した時点で画素の表現が変わっているので、塗れなくても書き戻す必要がある。
            ds.setBytes(Tag.PixelData, g.bits() > 8 ? VR.OW : VR.OB, px);
        }
        // タイル内の座標の多角形を塗れない画像は、その分を残して数える（除去済みと申告しない）。
        int total = tiles != null ? g.frames() * tiles.count() : g.frames() + (tiled ? 1 : 0);
        return new BurnOutcome(painted, total, decompressed);
    }

    /** 1 フレームの中の矩形の範囲（左上が {@code x0,y0}）に多角形を塗る。範囲の外へははみ出さない。 */
    private static boolean fill(byte[] px, int base, Geometry g, AnonymizeMaskStore.MaskPolygon p,
            int x0, int y0, int width, int height, int dilatePx) {
        boolean painted = false;
        for (PolygonRasterizer.Run run : PolygonRasterizer.runsFor(p, width, height, dilatePx)) {
            int off = base + ((y0 + run.y()) * g.cols() + x0 + run.xStart()) * g.bps();
            int len = (run.xEnd() - run.xStart()) * g.bps();
            if (off >= 0 && len > 0 && off + len <= px.length) {
                java.util.Arrays.fill(px, off, off + len, (byte) 0);
                painted = true;
            }
        }
        return painted;
    }

    /**
     * 画素アドレス計算に要る形。<b>塗れない形なら null</b>。
     *
     * <p>事前検査（{@link #burnPreflight}）と実処理で同じ判定を通すために切り出してある
     * ——「検査は通したのに塗れなかった」を作らないため。
     */
    private record Geometry(int rows, int cols, int frames, int bits, int bps) {
    }

    private static Geometry geometryOf(Attributes ds) {
        int rows = ds.getInt(Tag.Rows, 0);
        int cols = ds.getInt(Tag.Columns, 0);
        if (rows <= 0 || cols <= 0) {
            return null;
        }
        // 🔴 float の画素（Parametric Map の Float Pixel Data）は塗る処理が読まない（PixelData だけを塗る）。
        // 事前検査で「塗れる」と答えると「検査は通ったのに塗れなかった」になるので対象外にする。
        // ヘッダだけを読むと Float Pixel Data 自体は除かれているので SOP Class でも見る。
        if (ParametricMapFrameExpander.handles(ds) || ParametricMapFrameExpander.hasFloatPixels(ds)) {
            return null;
        }
        int bits = ds.getInt(Tag.BitsAllocated, 8);
        int spp = ds.getInt(Tag.SamplesPerPixel, 1);
        // 🔴 bps は「1 画素あたりバイト数」。bits が 8 の倍数でないと成立しないので、
        // その場合は塗らない（誤った位置を塗るより何もしないほうが良い）。
        if (bits <= 0 || bits % 8 != 0) {
            return null;
        }
        // 🔴 PlanarConfiguration=1（RRR…GGG…BBB…）は画素インターリーブ前提の
        // (y*cols + x)*bps が成立しない。誤った位置を塗るので対象外にする。
        if (spp > 1 && ds.getInt(Tag.PlanarConfiguration, 0) != 0) {
            return null;
        }
        int nf = ds.getInt(Tag.NumberOfFrames, 1);
        if (nf <= 0) {
            return null;
        }
        return new Geometry(rows, cols, nf, bits, (bits / 8) * spp);
    }

    private static void writePart10(Attributes ds, String tsuid, OutputStream out) throws IOException {
        String ts = (tsuid == null || tsuid.isBlank()) ? UID.ExplicitVRLittleEndian : tsuid;
        Attributes fmi = ds.createFileMetaInformation(ts);
        // ファイルメタ情報は常に Explicit VR LE。ts で開くと Implicit VR のデータが書けない。
        // writeDataset(fmi, ds) がファイルメタ情報の後で、fmi の転送構文にデータセットの符号化を切り替える。
        DicomOutputStream dos = new DicomOutputStream(out, UID.ExplicitVRLittleEndian);
        dos.writeDataset(fmi, ds);
        dos.flush();
    }

    private Path fileOf(DicomInstance inst) {
        return layout.resolveForRead(inst);
    }

    private static String blank(String s, String fb) {
        return (s == null || s.isBlank()) ? fb : s;
    }
}
