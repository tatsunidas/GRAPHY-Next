/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import com.vis.graphynext.dicom.SeriesLayoutBuilder;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;

/**
 * ローカル保管庫（FS）＋索引（H2）への取り込みと検索。
 *
 * <p>設計方針:
 * <ol>
 *   <li>保存と索引を 1 トランザクションに。索引書き込みに失敗したら例外でロールバックし、
 *       置いたファイルも削除して<b>孤児ファイルを残さない</b>（GRAPHY の C-STORE 不整合を回避）。</li>
 *   <li>主キー=SOPInstanceUID により再受信は upsert で<b>冪等</b>。</li>
 *   <li>検索はリポジトリの 1 クエリに委譲。</li>
 *   <li>索引には保管庫ルートからの相対パスを保持（旧来の {@code file:} URI も読める。{@link StorageLayout}）。</li>
 * </ol>
 */
@Service
public class DicomStorageService {

    private static final Logger log = LoggerFactory.getLogger(DicomStorageService.class);

    private final DicomInstanceRepository repo;
    private final StorageLayout layout;
    private final Path storageDir;
    /** Drive バックアップへの合図。無くても動く（テスト・web モード）。 */
    private org.springframework.context.ApplicationEventPublisher events;
    /** 受信日時の時計。テストで差し替える。 */
    private java.time.Clock clock = java.time.Clock.systemUTC();

    public DicomStorageService(DicomInstanceRepository repo, StorageLayout layout) {
        this.repo = repo;
        this.layout = layout;
        this.storageDir = layout.root();
    }

    /** テスト用: 受信日時の時計を差し替える。 */
    public void setClock(java.time.Clock clock) {
        this.clock = clock;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setEvents(org.springframework.context.ApplicationEventPublisher events) {
        this.events = events;
    }

    /**
     * 一時 DICOM Part-10 ファイルを取り込む（メタデータ解析 → 正規パスへ移動 → 索引登録）。
     * 成功時、一時ファイルは正規パスへ移動済み（残らない）。
     */
    @Transactional
    public DicomInstance ingest(Path tempFile) throws IOException {
        return ingest(tempFile, false);
    }

    /**
     * @param generated true なら、GRAPHY が新しく作った DICOM（SR・GSPS・SEG・派生シリーズなど）。
     *                  保存後に {@link com.vis.graphynext.dicom.autosend.GeneratedDicomStored} を発行する
     *                  （自動返送が拾う）。受信・取り込み・同期は false（外から来たものは送り返さない）。
     */
    @Transactional
    public DicomInstance ingest(Path tempFile, boolean generated) throws IOException {
        Attributes fmi;
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(tempFile.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            fmi = in.readFileMetaInformation();
            ds = in.readDatasetUntilPixelData();
        }

        String iuid = value(fmi, Tag.MediaStorageSOPInstanceUID, ds, Tag.SOPInstanceUID);
        String cuid = value(fmi, Tag.MediaStorageSOPClassUID, ds, Tag.SOPClassUID);
        String tsuid = fmi != null ? fmi.getString(Tag.TransferSyntaxUID) : UID.ExplicitVRLittleEndian;
        String patientId = ds.getString(Tag.PatientID, "");
        String studyUid = ds.getString(Tag.StudyInstanceUID);
        String seriesUid = ds.getString(Tag.SeriesInstanceUID);

        if (iuid == null || studyUid == null || seriesUid == null) {
            throw new IOException("必須 UID が欠落しています (sop=" + iuid + ", study=" + studyUid + ", series=" + seriesUid + ")");
        }

        Path dest;
        try {
            dest = layout.instancePath(studyUid, seriesUid, iuid);
        } catch (IllegalArgumentException e) {
            throw new IOException(e.getMessage(), e);
        }
        Files.createDirectories(dest.getParent());
        // 冪等: 同一 SOPInstanceUID の再受信は上書き。ただし上書きの前に元のファイルを退避する——
        // 索引の保存に失敗したとき、新しいファイルを消すだけだと元の正しいファイルまで失う（元の行は残る）。
        Path backup = null;
        if (Files.exists(dest)) {
            backup = dest.resolveSibling("." + iuid + ".bak-" + java.util.UUID.randomUUID().toString().substring(0, 8));
            Files.move(dest, backup);
        }
        try {
            moveIntoPlace(tempFile, dest);
        } catch (IOException e) {
            restore(backup, dest);
            layout.pruneEmptyDirs(dest); // 新しく作った検査・シリーズのフォルダを空のまま残さない
            throw e;
        }

        DicomInstance entity = new DicomInstance(iuid);
        entity.setSopClassUid(cuid);
        entity.setTransferSyntaxUid(tsuid);
        entity.setPatientId(patientId);
        entity.setPatientName(ds.getString(Tag.PatientName));
        entity.setPatientBirthDate(ds.getString(Tag.PatientBirthDate));
        entity.setPatientSex(ds.getString(Tag.PatientSex));
        entity.setStudyInstanceUid(studyUid);
        entity.setStudyDate(ds.getString(Tag.StudyDate));
        entity.setStudyDescription(ds.getString(Tag.StudyDescription));
        entity.setAccessionNumber(ds.getString(Tag.AccessionNumber));
        entity.setStudyTime(ds.getString(Tag.StudyTime, ""));
        entity.setStudyId(ds.getString(Tag.StudyID, ""));
        entity.setReferringPhysicianName(ds.getString(Tag.ReferringPhysicianName, ""));
        entity.setSeriesInstanceUid(seriesUid);
        entity.setModality(ds.getString(Tag.Modality));
        entity.setSeriesNumber(ds.getInt(Tag.SeriesNumber, 0));
        entity.setSeriesDescription(ds.getString(Tag.SeriesDescription));
        entity.setInstanceNumber(ds.getInt(Tag.InstanceNumber, 0));
        entity.setNumberOfFrames(framesOf(ds));
        entity.setSizeBytes(Files.size(dest));
        entity.setReceivedAt(clock.millis());
        entity.setUri(layout.toStored(dest));
        DicomInstance saved;
        try {
            saved = repo.save(entity);
        } catch (RuntimeException ex) {
            // 索引に載らないファイルを残さない。元のファイルがあれば戻す（元の行は保存の失敗で変わっていない）。
            // ※ importFromFile からの呼び出しは同じクラス内なので ingest の @Transactional は効かないが、
            //    DB への書き込みはこの save 1 回だけで、save 自身のトランザクションで完結する。
            try {
                Files.deleteIfExists(dest);
            } catch (IOException ignore) {
                // ベストエフォート
            }
            restore(backup, dest);
            layout.pruneEmptyDirs(dest); // 元のファイルを戻したならフォルダは空でないので何もしない
            log.warn("INDEX failed, deleted new file{}: {}", backup != null ? " and restored the previous one" : "", dest, ex);
            throw ex;
        }
        if (backup != null) {
            Files.deleteIfExists(backup);
        }
        if (events != null) {
            events.publishEvent(new com.vis.graphynext.gdrive.StorageChanged(layout.toStored(dest)));
        }
        if (generated && events != null) {
            events.publishEvent(new com.vis.graphynext.dicom.autosend.GeneratedDicomStored(iuid, studyUid, seriesUid));
        }
        log.debug("indexed sop={} study={} -> {}", iuid, studyUid, dest); // 検証済み: 大量取込で冗長なため DEBUG
        return saved;
    }

    /**
     * 一時ファイルを正規の場所へ移す。移し先のフォルダが消えていたら（並行する取り込みや削除が、空になった
     * フォルダを片付けた直後など）作り直して 1 回だけやり直す。移す元が無いときは失敗のまま。
     */
    static void moveIntoPlace(Path source, Path dest) throws IOException {
        try {
            Files.move(source, dest, StandardCopyOption.REPLACE_EXISTING);
        } catch (java.nio.file.NoSuchFileException e) {
            if (!Files.exists(source)) {
                throw e;
            }
            Files.createDirectories(dest.getParent());
            Files.move(source, dest, StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private static void restore(Path backup, Path dest) {
        if (backup == null) {
            return;
        }
        try {
            Files.move(backup, dest, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            log.error("元のファイルを戻せません（退避先に残っています）: {} -> {}", backup, dest, e);
        }
    }

    /** 取り込み用の一時ファイルを作る（保管庫内 {@code .import}。同一ボリュームなので {@link #ingest} の移動がコピーにならない）。 */
    public Path newImportTempFile() throws IOException {
        Path tmpDir = storageDir.resolve(".import");
        Files.createDirectories(tmpDir);
        return Files.createTempFile(tmpDir, "imp-", ".dcm");
    }

    /** 一時ファイルの置き場（空き容量の確認用）。 */
    public Path importTempDir() {
        return storageDir.resolve(".import");
    }

    /**
     * {@code .import} に残った一時ファイル（異常終了の取りこぼし）のうち、最終更新が {@code olderThan} より前のものを消す。
     * 取り込み中のファイルを消さないよう、新しいものには触れない。消した数を返す。
     */
    public int sweepImportTemp(java.time.Duration olderThan) {
        Path dir = importTempDir();
        if (!Files.isDirectory(dir)) {
            return 0;
        }
        java.time.Instant limit = java.time.Instant.now().minus(olderThan);
        int n = 0;
        try (java.util.stream.Stream<Path> s = Files.list(dir)) {
            for (Path p : (Iterable<Path>) s::iterator) {
                String name = p.getFileName().toString();
                if (!name.startsWith("imp-") || !Files.isRegularFile(p)) {
                    continue;
                }
                try {
                    if (Files.getLastModifiedTime(p).toInstant().isBefore(limit)) {
                        Files.deleteIfExists(p);
                        n++;
                    }
                } catch (IOException e) {
                    log.debug("一時ファイルを消せません: {}", p, e);
                }
            }
        } catch (IOException e) {
            log.warn(".import を走査できません", e);
        }
        return n;
    }

    /**
     * ローカルファイルを取り込む（原本はコピーして保持。ingest は temp を消費するため一時複製を使う）。
     */
    public DicomInstance importFromFile(Path source) throws IOException {
        return importStaged(stageForImport(source));
    }

    /**
     * 取り込みの前半: 原本を一時ファイルへ複製して返す（索引には触れない）。ファイルの読み書きだけなので、
     * 複数のスレッドから同時に呼べる。失敗したら一時ファイルを残さない。
     */
    public Path stageForImport(Path source) throws IOException {
        Path tmpDir = storageDir.resolve(".import");
        Files.createDirectories(tmpDir);
        Path tmp = Files.createTempFile(tmpDir, "imp-", ".dcm");
        try {
            Files.copy(source, tmp, StandardCopyOption.REPLACE_EXISTING);
            return tmp;
        } catch (IOException | RuntimeException e) {
            deleteQuietly(tmp);
            throw e;
        }
    }

    /**
     * 取り込みの後半: {@link #stageForImport} が作った一時ファイルを保管庫へ入れて索引に載せる。
     * 同じ SOP の取り込みが重ならないよう、呼び出し側は 1 度に 1 つずつ呼ぶこと。
     */
    public DicomInstance importStaged(Path tmp) throws IOException {
        try {
            return ingest(tmp); // 成功時 tmp は dest へ移動、失敗時は ingest 内で後始末
        } catch (IOException | RuntimeException e) {
            deleteQuietly(tmp);
            throw e;
        }
    }

    private static void deleteQuietly(Path p) {
        try {
            Files.deleteIfExists(p);
        } catch (IOException ignore) {
            // ベストエフォート
        }
    }

    @Transactional(readOnly = true)
    public List<DicomInstance> findMatches(String patientId, String studyUid, String seriesUid, String sopUid) {
        return repo.findMatches(patientId, studyUid, seriesUid, sopUid);
    }

    /** SOP インスタンスの SOP クラス UID（索引に無ければ null）。 */
    @Transactional(readOnly = true)
    public String sopClassOf(String sopInstanceUid) {
        List<DicomInstance> m = repo.findMatches(null, null, null, sopInstanceUid);
        return m.isEmpty() ? null : m.get(0).getSopClassUid();
    }

    /** スタディ（seriesUid != null ならそのシリーズ）のローカル保存インスタンス数（QR の保存済み判定用）。 */
    @Transactional(readOnly = true)
    public long storedCount(String studyUid, String seriesUid) {
        if (seriesUid != null && !seriesUid.isBlank()) {
            return repo.countByStudyInstanceUidAndSeriesInstanceUid(studyUid, seriesUid);
        }
        return repo.countByStudyInstanceUid(studyUid);
    }

    /** ローカル索引のスタディ一覧（全件）。 */
    @Transactional(readOnly = true)
    public List<com.vis.graphynext.dicom.StudyDto> listStudies() {
        return listStudies(new com.vis.graphynext.dicom.StudySearch(null, null, null, null, null, null));
    }

    /** ローカル索引のスタディ一覧（絞り込み）。 */
    @Transactional(readOnly = true)
    public List<com.vis.graphynext.dicom.StudyDto> listStudies(com.vis.graphynext.dicom.StudySearch search) {
        com.vis.graphynext.dicom.StudySearch s = search.normalized();
        // modality はカンマ区切り→IN リスト。空なら filterModality=false（IN は使わずダミー1件で SQL を成立させる）。
        java.util.List<String> modalities = s.modality() == null ? java.util.List.of()
                : java.util.Arrays.stream(s.modality().split(",")).map(String::trim)
                        .filter(m -> !m.isEmpty()).toList();
        boolean filterModality = !modalities.isEmpty();
        // モダリティ未指定時のダミー値。実モダリティと絶対に一致しない値が要る（IN 句が空だと SQL エラー）。
        // ⚠ 生の NUL 文字をソースに書くと grep/rg がこのファイルをバイナリ扱いして**検索から丸ごと漏れる**
        //   （実際に listSeries が見つからず調査が空振りした）。必ずエスケープで書くこと。
        java.util.List<String> modParam = filterModality ? modalities : java.util.List.of("\0");
        var rows = repo.findStudySummaries(s.patientIdPattern(), s.patientNamePattern(), s.studyDateFrom(), s.studyDateTo(),
                filterModality, modParam, s.accessionNumber(), s.onlyMissingPatientInfo(),
                s.excludeHidden(), s.patientSex(), s.birthFrom(), s.birthTo());
        // ★ 集計の max(modality) は 1 つしか返せないので、表示用の列挙は別引きする
        //   （CT/PT/NM を持つスタディが "PT" だけに見えていた）。IN 句が空だと SQL が壊れるので守る。
        java.util.List<String> uids = rows.stream()
                .map(com.vis.graphynext.dicom.store.DicomInstanceRepository.StudySummary::getStudyInstanceUid)
                .filter(java.util.Objects::nonNull).distinct().toList();
        java.util.Map<String, java.util.List<String>> byStudy = uids.isEmpty() ? java.util.Map.of()
                : repo.findStudyModalities(uids).stream().collect(java.util.stream.Collectors.groupingBy(
                        com.vis.graphynext.dicom.store.DicomInstanceRepository.StudyModality::getStudyUid,
                        java.util.stream.Collectors.mapping(
                                com.vis.graphynext.dicom.store.DicomInstanceRepository.StudyModality::getModality,
                                java.util.stream.Collectors.toList())));
        return rows.stream()
                .map(x -> new com.vis.graphynext.dicom.StudyDto(
                        x.getStudyInstanceUid(), x.getPatientId(), x.getPatientName(),
                        x.getStudyDate(), x.getStudyDescription(), x.getModality(),
                        x.getNumberOfInstances(),
                        byStudy.getOrDefault(x.getStudyInstanceUid(), java.util.List.of())
                                .stream().distinct().sorted().toList(),
                        totalFrames(x.getFramesSum(), x.getFramesKnown(), x.getNumberOfInstances())))
                .toList();
    }

    /**
     * フレーム数の合計。NumberOfFrames が未取得の行が 1 つでもあれば null（不明）。
     * 取得済みの行だけを足すと実際より少ない数が出る。1 や 0 で埋めない。
     */
    static Long totalFrames(Long sum, long known, long instances) {
        return known == instances ? sum : null;
    }

    /** NumberOfFrames（無い・不正は単一フレームとして 1）。 */
    static int framesOf(Attributes ds) {
        return Math.max(1, ds.getInt(Tag.NumberOfFrames, 1));
    }

    /**
     * NumberOfFrames を保存する前に取り込んだ行を、保存済みのファイルのヘッダから埋める。
     * ヘッダを読めない行は null のまま残す（0 や 1 で埋めない）。戻り値は埋めた行数。
     */
    @Transactional
    public int backfillNumberOfFrames() {
        int filled = 0;
        int unreadable = 0;
        for (DicomInstance inst : repo.findByNumberOfFramesIsNull()) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds == null) {
                unreadable++;
                continue;
            }
            inst.setNumberOfFrames(framesOf(ds));
            repo.save(inst);
            filled++;
        }
        if (filled > 0 || unreadable > 0) {
            log.info("NumberOfFrames の埋め直し: 埋めた {} 件・読めず null のまま {} 件", filled, unreadable);
        }
        return filled;
    }

    /**
     * StudyTime・StudyID・ReferringPhysicianName を持たない（まだ読んでいない）既存の行を、保存済みのファイルの
     * ヘッダから埋める。ファイルに値が無ければ空文字を入れる（読んだ印）。ヘッダを読めない行は null のまま残す
     * （空で埋めない）。戻り値は埋めた行数。
     */
    @Transactional
    public int backfillStudyExtras() {
        int filled = 0;
        int unreadable = 0;
        for (DicomInstance inst : repo.findByStudyTimeIsNull()) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds == null) {
                unreadable++;
                continue;
            }
            inst.setStudyTime(ds.getString(Tag.StudyTime, ""));
            inst.setStudyId(ds.getString(Tag.StudyID, ""));
            inst.setReferringPhysicianName(ds.getString(Tag.ReferringPhysicianName, ""));
            repo.save(inst);
            filled++;
        }
        if (filled > 0 || unreadable > 0) {
            log.info("StudyTime などの埋め直し: 埋めた {} 件・読めず null のまま {} 件", filled, unreadable);
        }
        return filled;
    }

    /**
     * 受信日時を持たない既存の行を、ファイルの更新時刻で埋める（起動時に 1 回）。
     *
     * <p>更新時刻は受信のときに書かれ、その後の書き換え（患者編集など）で新しくなるだけなので、実際の受信より
     * 新しく見える＝自動削除が遅れる側（安全側）にずれる。ファイルが無い・更新時刻が読めない行は null のまま残す
     * （日付を作らない。受信日時が不明の検査は自動削除の対象にならない）。ファイルは取り寄せない（Drive が正本の
     * 手元に無いファイルは読まない）。戻り値は埋めた行数。
     */
    @Transactional
    public int backfillReceivedAt() {
        int filled = 0;
        int unknown = 0;
        for (DicomInstance inst : repo.findByReceivedAtIsNull()) {
            Long ms = null;
            try {
                Path p = layout.resolveForWrite(inst);
                if (p != null && Files.exists(p)) {
                    ms = Files.getLastModifiedTime(p).toMillis();
                }
            } catch (IOException | RuntimeException e) {
                ms = null;
            }
            if (ms == null) {
                unknown++;
                continue;
            }
            inst.setReceivedAt(ms);
            repo.save(inst);
            filled++;
        }
        if (filled > 0 || unknown > 0) {
            log.info("受信日時の埋め直し: 埋めた {} 件・不明のまま {} 件", filled, unknown);
        }
        return filled;
    }

    /** スタディ内のシリーズ一覧。 */
    @Transactional(readOnly = true)
    public List<com.vis.graphynext.dicom.SeriesDto> listSeries(String studyUid) {
        return repo.findSeriesSummaries(studyUid).stream()
                .map(s -> new com.vis.graphynext.dicom.SeriesDto(
                        s.getSeriesInstanceUid(), s.getModality(), s.getSeriesNumber(),
                        s.getSeriesDescription(), s.getSopClassUid(), s.getNumberOfInstances(),
                        totalFrames(s.getFramesSum(), s.getFramesKnown(), s.getNumberOfInstances())))
                .sorted(com.vis.graphynext.dicom.SeriesDto.DEFAULT_ORDER)
                .toList();
    }

    /** シリーズ内のインスタンス一覧。 */
    @Transactional(readOnly = true)
    public List<com.vis.graphynext.dicom.InstanceDto> listInstances(String studyUid, String seriesUid) {
        return repo.findBySeries(studyUid, seriesUid).stream()
                .map(i -> new com.vis.graphynext.dicom.InstanceDto(
                        i.getSopInstanceUid(), i.getInstanceNumber(), i.getSopClassUid(),
                        i.getTransferSyntaxUid()))
                .toList();
    }

    /**
     * 指定 study/series/sop に対応する保管パスを返す（ingest と同じ規約
     * {@code <storageDir>/<studyUid>/<seriesUid>/<sopUid>.dcm}）。シリーズ統合/分割の移動先算出に使う。
     */
    public Path instanceStoragePath(String studyUid, String seriesUid, String sopUid) {
        return layout.instancePath(studyUid, seriesUid, sopUid);
    }

    /**
     * 指定スタディ（必要ならシリーズで絞り込み）に属するインスタンスのローカル DICOM ファイルパス一覧を返す。
     * DICOM Send（C-STORE SCU）が送信対象を解決するために使う。索引に無い／実在しないものは除外する。{@code seriesUids} が null/空ならスタディ全体。
     */
    @Transactional(readOnly = true)
    public List<Path> resolveFiles(String studyUid, List<String> seriesUids) {
        List<DicomInstance> insts;
        if (seriesUids == null || seriesUids.isEmpty()) {
            insts = repo.findByStudyInstanceUid(studyUid);
        } else {
            insts = new java.util.ArrayList<>();
            for (String se : seriesUids) {
                insts.addAll(repo.findBySeries(studyUid, se));
            }
        }
        return locate(insts).stream().map(Located::path).toList();
    }

    /** 索引のインスタンスと、その読めるローカルファイル。 */
    public record Located(DicomInstance instance, Path path) {
    }

    /** 索引のインスタンスを、読めるローカルファイルに対応づける（実在しないものは除外）。 */
    public List<Located> locate(List<DicomInstance> insts) {
        layout.prefetch(insts, () -> false); // モード A: 手元に無いものを先にまとめて取り寄せる（失敗は例外）
        List<Located> out = new java.util.ArrayList<>(insts.size());
        for (DicomInstance inst : insts) {
            Path p = layout.resolveForRead(inst);
            if (p != null) {
                out.add(new Located(inst, p));
            }
        }
        return out;
    }

    /**
     * sopUid のローカル DICOM ファイルパスを返す（索引に無い／実在しない場合は null）。
     * 2D ビューア（standalone）が wadouri で読むための Part-10 配信に使う。
     */
    @Transactional(readOnly = true)
    public Path resolveInstanceFile(String sopUid) {
        return repo.findById(sopUid)
                .map(layout::resolveForRead)
                .orElse(null);
    }

    /**
     * シリーズの 5D(ZCT) レイアウトを導出する。各インスタンスのヘッダ（ピクセル無し）を読み、
     * IPP/IOP → Z、Temporal/Trigger → T、Echo/Bvalue/EchoTime → C を {@link SeriesLayoutBuilder} で組む。
     * Fusion 精密アライメント用に IOP・PixelSpacing・ZSpatial（Z インデックス → IPP）も付与する。
     */
    @Transactional(readOnly = true)
    public com.vis.graphynext.dicom.SeriesLayout seriesLayout(String studyUid, String seriesUid) {
        java.util.List<DicomInstance> insts = repo.findBySeries(studyUid, seriesUid);
        // Siemens モザイク（1 インスタンスに全スライスをタイル化）はデモザイクして Z×T に展開する。
        com.vis.graphynext.dicom.SeriesLayout mosaic = mosaicLayoutIfApplicable(insts);
        if (mosaic != null) {
            return mosaic;
        }
        // Parametric Map（Float Pixel Data・幾何は Functional Groups）はフレーム単位に並べる（fw/nifti-import.md §3.1）。
        // 🚨 web の SeriesLayoutAssembler にも同じものを繋いである（片方だけだと実機で 1 枚しか出ない）。
        com.vis.graphynext.dicom.SeriesLayout pmap = parametricMapLayoutIfApplicable(insts);
        if (pmap != null) {
            return pmap;
        }
        // DICOM SEG（マルチフレーム）は per-frame 解析して 各セグメント=C・各スライス=Z に展開する。
        com.vis.graphynext.dicom.SeriesLayout seg = segLayoutIfApplicable(insts);
        if (seg != null) {
            return seg;
        }
        // NM（SPECT）の古典マルチフレーム断層は フレーム=Z に展開する（プラグイン host API の H28）。
        com.vis.graphynext.dicom.SeriesLayout nm = nmLayoutIfApplicable(insts);
        if (nm != null) {
            return nm;
        }
        // XA/XRF の古典マルチフレーム（シネ）は ラン=Z・フレーム=T に展開する（fw/angio-design.md §5.2）。
        com.vis.graphynext.dicom.SeriesLayout xa = xaLayoutIfApplicable(insts);
        if (xa != null) {
            return xa;
        }
        // 血管内画像（IVUS / OCT）は プルバック=Z・フレーム=T に展開する（fw/angio-design.md §12 / A8）。
        com.vis.graphynext.dicom.SeriesLayout ivus = ivusLayoutIfApplicable(insts);
        if (ivus != null) {
            return ivus;
        }
        // US（心エコー等）のマルチフレーム・シネは ショット=Z・フレーム=T に展開する（IVUS の後ろ。web の
        // SeriesLayoutAssembler にも同じものを繋いである）。
        com.vis.graphynext.dicom.SeriesLayout us = usLayoutIfApplicable(insts);
        if (us != null) {
            return us;
        }
        // Enhanced CT/MR/PET のマルチフレームは Z/C/T のボリュームに展開する（web の SeriesLayoutAssembler にも
        // 同じものを繋いである）。全 SOP が 1 フレームなら null で従来経路へ。
        com.vis.graphynext.dicom.SeriesLayout enhanced = enhancedLayoutIfApplicable(insts);
        if (enhanced != null) {
            return enhanced;
        }
        java.util.List<SeriesLayoutBuilder.FrameMeta> frames = new java.util.ArrayList<>();
        // Fusion 空間メタ収集
        double[] seriesIop = null;
        double seriesPxRow = 0, seriesPxCol = 0;
        int seriesWidth = 0, seriesHeight = 0;
        String seriesFor = null;
        // ボリューム構築前のメモリ量予測用（fw/volume-memory-guard.md V2）。
        com.vis.graphynext.dicom.SeriesLayout.PixelFormat seriesPixelFormat = null;
        java.util.Map<String, double[]> sopToIpp = new java.util.HashMap<>();
        // 複数オリエンテーション検出（3-plane localizer 等）。IOP が混在するシリーズは
        // 空間ボリュームではないため zpos（=IPP·各自の法線、軸が異なり無意味）でソートせず、
        // instance 順の純スタックにする（並び替えによる再 init・部分表示を防ぐ）。
        java.util.Set<String> iopKeys = new java.util.LinkedHashSet<>();

        for (DicomInstance inst : insts) {
            int instNo = inst.getInstanceNumber() != null ? inst.getInstanceNumber() : 0;
            Attributes ds = readHeaderQuietly(inst);
            if (ds == null) {
                frames.add(new SeriesLayoutBuilder.FrameMeta(inst.getSopInstanceUid(), instNo, instNo, java.util.Map.of()));
                continue;
            }
            double zpos = zPosition(ds, instNo);
            java.util.Map<String, Double> dims = new java.util.HashMap<>();
            // T(時間): クラシック単一フレームは TemporalPositionIdentifier(0020,0100) を優先し、
            // 無ければ TemporalPositionIndex(0020,9128) をフォールバックで読む（両対応）。
            // ※ Enhanced 多フレーム（1 インスタンスに多数フレーム）は EnhancedMultiframeExpander が先に取る。
            putFirstPresent(dims, "Temporal", ds, Tag.TemporalPositionIdentifier, Tag.TemporalPositionIndex);
            putIfPresent(dims, "Trigger", ds, Tag.TriggerTime);
            // C(チャンネル)=同一位置・同一時相で見ているものが違う: Echo/b値/EchoTime/位相成分。
            putIfPresent(dims, "Echo", ds, Tag.EchoNumbers);
            putIfPresent(dims, "Bvalue", ds, Tag.DiffusionBValue);
            putIfPresent(dims, "EchoTime", ds, Tag.EchoTime);
            putComplexComponent(dims, ds); // ComplexImageComponent(MAGNITUDE/PHASE/REAL/IMAGINARY) → "Complex"
            // T(時間)=繰り返し/経時。AcquisitionNumber は「一定時間の連続データ収集」＝本質的に時間軸。
            putIfPresent(dims, "Acq", ds, Tag.AcquisitionNumber);
            frames.add(new SeriesLayoutBuilder.FrameMeta(inst.getSopInstanceUid(), instNo, zpos, dims));

            // 空間メタ（最初の有効インスタンスから取得）
            double[] ipp = com.vis.graphynext.dicom.FunctionalGroupValues.imagePosition(ds);
            if (ipp != null && ipp.length >= 3) {
                sopToIpp.put(inst.getSopInstanceUid(), ipp);
            }
            double[] iop = com.vis.graphynext.dicom.FunctionalGroupValues.imageOrientation(ds);
            if (iop != null && iop.length >= 6) {
                iopKeys.add(iopKey(iop));
                if (seriesIop == null) seriesIop = iop;
            }
            if (seriesPxRow == 0) {
                double[] ps = com.vis.graphynext.dicom.FunctionalGroupValues.pixelSpacing(ds);
                if (ps != null && ps.length >= 2) { seriesPxRow = ps[0]; seriesPxCol = ps[1]; }
            }
            if (seriesWidth == 0) {
                int w = ds.getInt(Tag.Columns, 0);
                int h = ds.getInt(Tag.Rows, 0);
                if (w > 0 && h > 0) { seriesWidth = w; seriesHeight = h; }
            }
            if (seriesFor == null) {
                String fr = ds.getString(Tag.FrameOfReferenceUID);
                if (fr != null && !fr.isBlank()) seriesFor = fr;
            }
            // 予測式が standalone / web で一致している必要があるため、抽出は web 側と同じ 1 本を使う。
            if (seriesPixelFormat == null) {
                seriesPixelFormat = com.vis.graphynext.dicom.SeriesLayoutAssembler.readPixelFormat(ds);
            }
        }

        // 複数オリエンテーション（localizer/scout 等）: 並び替えず instance 順の純スタックにする。
        boolean mixedOrientation = iopKeys.size() > 1;
        if (mixedOrientation) {
            java.util.List<SeriesLayoutBuilder.FrameMeta> seq = new java.util.ArrayList<>(frames.size());
            for (SeriesLayoutBuilder.FrameMeta f : frames) {
                seq.add(new SeriesLayoutBuilder.FrameMeta(
                        f.sopInstanceUid(), f.instanceNumber(), f.instanceNumber(), java.util.Map.of()));
            }
            frames = seq;
        }

        com.vis.graphynext.dicom.SeriesLayout basic = SeriesLayoutBuilder.build(frames);

        // Z インデックス → IPP マッピング（z 昇順）。混在オリエンテーションでは Z 軸が無意味なため付与しない。
        java.util.List<com.vis.graphynext.dicom.SeriesLayout.ZSpatial> zSpatials = null;
        if (!mixedOrientation && !sopToIpp.isEmpty() && basic.nZ() > 0) {
            java.util.Map<Integer, double[]> zToIpp = new java.util.TreeMap<>();
            for (com.vis.graphynext.dicom.SeriesLayout.Cell cell : basic.cells()) {
                if (!zToIpp.containsKey(cell.z())) {
                    double[] ipp = sopToIpp.get(cell.sopInstanceUid());
                    if (ipp != null) zToIpp.put(cell.z(), ipp);
                }
            }
            if (!zToIpp.isEmpty()) {
                zSpatials = new java.util.ArrayList<>();
                for (java.util.Map.Entry<Integer, double[]> e : zToIpp.entrySet()) {
                    zSpatials.add(new com.vis.graphynext.dicom.SeriesLayout.ZSpatial(e.getKey(), e.getValue()));
                }
            }
        }

        return new com.vis.graphynext.dicom.SeriesLayout(
                basic.nZ(), basic.nC(), basic.nT(),
                basic.cDimension(), basic.tDimension(), basic.cells(),
                seriesIop, seriesPxRow, seriesPxCol, seriesWidth, seriesHeight,
                zSpatials, seriesFor, seriesPixelFormat,
                com.vis.graphynext.dicom.SeriesLayoutAssembler.projectionAxes(
                        insts.stream().map(DicomInstance::getSopClassUid).toList()));
    }

    /**
     * XA/XRF の古典マルチフレーム（シネ）レイアウト。対象が無ければ null（従来経路へ）。
     * ロジックは web モードと共有（{@link com.vis.graphynext.dicom.XaFrameExpander}）。
     */
    /** NM（SPECT）の古典マルチフレーム断層なら フレーム=Z のレイアウトを返す（H28）。 */
    private com.vis.graphynext.dicom.SeriesLayout parametricMapLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        return com.vis.graphynext.dicom.ParametricMapFrameExpander.layout(headers);
    }

    private com.vis.graphynext.dicom.SeriesLayout nmLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout nm = com.vis.graphynext.dicom.NmFrameExpander.layout(headers);
        if (nm != null) {
            log.debug("NM tomo series: slices={} phases={}", nm.nZ(), nm.nT());
        }
        return nm;
    }

    private com.vis.graphynext.dicom.SeriesLayout enhancedLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout enhanced =
                com.vis.graphynext.dicom.EnhancedMultiframeExpander.layout(headers);
        if (enhanced != null) {
            log.debug("Enhanced multiframe series: nZ={} nC={} nT={}", enhanced.nZ(), enhanced.nC(), enhanced.nT());
        }
        return enhanced;
    }

    private com.vis.graphynext.dicom.SeriesLayout usLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout us = com.vis.graphynext.dicom.UsFrameExpander.layout(headers);
        if (us != null) {
            log.debug("US cine series: shots={} frames={}", us.nZ(), us.nT());
        }
        return us;
    }

    private com.vis.graphynext.dicom.SeriesLayout xaLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout xa = com.vis.graphynext.dicom.XaFrameExpander.layout(headers);
        if (xa != null) {
            log.debug("XA cine series: runs={} frames={}", xa.nZ(), xa.nT());
        }
        return xa;
    }

    /**
     * 血管内画像（IVUS / OCT）のレイアウト。対象でなければ null。
     *
     * <p>🚨 <b>展開の振り分けは standalone（このクラス）と web
     * （{@link com.vis.graphynext.dicom.SeriesLayoutAssembler}）の 2 箇所にある。</b>
     * 片方だけに足すと、<b>単体テストは通るのに実機では 1 枚しか出ない</b>。
     * 実際にそれを踏んだ（2026-09-03・A8）。**新しい展開器を足したら必ず両方に繋ぐこと。**
     */
    private com.vis.graphynext.dicom.SeriesLayout ivusLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> headers = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                headers.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout ivus = com.vis.graphynext.dicom.IvusFrameExpander.layout(headers);
        if (ivus != null) {
            log.debug("intravascular pullback series: pullbacks={} frames={}", ivus.nZ(), ivus.nT());
        }
        return ivus;
    }

    /** Siemens 私的タグ NumberOfImagesInMosaic (0019,100a)。 */
    private static final int TAG_NUMBER_OF_IMAGES_IN_MOSAIC = 0x0019100A;

    /** ImageType に "MOSAIC" を含むか（Siemens モザイク判定。Praparat 準拠）。 */
    private static boolean isMosaic(Attributes ds) {
        if (ds == null) {
            return false;
        }
        String[] types = ds.getStrings(Tag.ImageType);
        if (types != null) {
            for (String t : types) {
                if (t != null && t.trim().equalsIgnoreCase("MOSAIC")) {
                    return true;
                }
            }
            return false;
        }
        String it = ds.getString(Tag.ImageType, "");
        return it != null && it.toUpperCase().contains("MOSAIC");
    }

    /**
     * NumberOfImagesInMosaic を堅牢に読む。直接 (0019,100a) を試し、ダメなら group 0019 の
     * 私的クリエータ（SIEMENS …）ブロックを走査して該当要素 (0019,bb0a) を読む。無ければ -1。
     */
    private static int numberOfImagesInMosaic(Attributes ds) {
        int n = ds.getInt(TAG_NUMBER_OF_IMAGES_IN_MOSAIC, -1);
        if (n > 0) {
            return n;
        }
        for (int block = 0x10; block <= 0xff; block++) {
            int creatorTag = (0x0019 << 16) | block; // (0019,00bb) 私的クリエータ
            String creator = ds.getString(creatorTag);
            if (creator != null && creator.toUpperCase().contains("SIEMENS")) {
                int elemTag = (0x0019 << 16) | (block << 8) | 0x0a; // (0019,bb0a)
                int v = ds.getInt(elemTag, -1);
                if (v > 0) {
                    return v;
                }
            }
        }
        return -1;
    }

    /**
     * モザイクシリーズなら、デモザイクした Z(タイル)×T(時相) レイアウトを返す。非モザイクなら null。
     *
     * <p>GRAPHY Praparat 準拠: タイル数 N=NumberOfImagesInMosaic(0019,100a)、grid=ceil(√N)、
     * tileW=Cols/grid・tileH=Rows/grid、per-slice IPP = mosaicIPP + index·spacing·normal
     * （normal=IOP 外積・正規化、spacing=SpacingBetweenSlices→SliceThickness→1.0）。
     * 各モザイクインスタンス=1 時相、N タイル=Z スライス。フレーム配信は
     * {@code /instances/{sop}/frames/{tile}/file} がタイルを切り出して返す。
     */
    private com.vis.graphynext.dicom.SeriesLayout mosaicLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        if (insts.isEmpty()) {
            return null;
        }
        // 先頭の読める1枚でモザイク判定＋幾何を取得。
        Attributes head = null;
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null) {
                head = ds;
                break;
            }
        }
        if (head == null) {
            return null;
        }
        // ImageType に MOSAIC が無ければ非モザイク（NumberOfImagesInMosaic 私的タグの有無に依存しない）。
        // localizer 等が当該私的タグを持つ／creator ブロック走査が誤検出するケースでの誤デモザイクを防ぐ。
        if (!isMosaic(head)) {
            return null;
        }
        int numImages = numberOfImagesInMosaic(head);
        int mosaicCols = head.getInt(Tag.Columns, 0);
        int mosaicRows = head.getInt(Tag.Rows, 0);
        if (numImages <= 0 || mosaicCols <= 0 || mosaicRows <= 0) {
            log.warn("layout: MOSAIC だが NumberOfImagesInMosaic/Rows/Columns が不正 (N={} {}x{})",
                    numImages, mosaicCols, mosaicRows);
            return null;
        }
        int grid = (int) Math.ceil(Math.sqrt(numImages));
        int tileW = mosaicCols / grid;
        int tileH = mosaicRows / grid;
        if (tileW <= 0 || tileH <= 0) {
            return null;
        }

        // 空間メタ（先頭から）。per-tile IPP 算出用に normal/spacing/IPP/IOP。
        double[] iop = head.getDoubles(Tag.ImageOrientationPatient);
        double[] mosaicIpp = head.getDoubles(Tag.ImagePositionPatient);
        double spacing = head.getDouble(Tag.SpacingBetweenSlices,
                head.getDouble(Tag.SliceThickness, 1.0));
        double[] ps = head.getDoubles(Tag.PixelSpacing);
        double pxRow = (ps != null && ps.length >= 2) ? ps[0] : 0;
        double pxCol = (ps != null && ps.length >= 2) ? ps[1] : 0;
        double nx = 0, ny = 0, nz = 1;
        if (iop != null && iop.length == 6) {
            double tnx = iop[1] * iop[5] - iop[2] * iop[4];
            double tny = iop[2] * iop[3] - iop[0] * iop[5];
            double tnz = iop[0] * iop[4] - iop[1] * iop[3];
            double len = Math.sqrt(tnx * tnx + tny * tny + tnz * tnz);
            if (len > 0) {
                nx = tnx / len;
                ny = tny / len;
                nz = tnz / len;
            }
        }

        // 各モザイクインスタンス（=繰り返し=時相）を順序付け（TemporalPositionIdentifier/Index →
        // AcquisitionNumber → InstanceNumber）。各モザイク=1 時相、N タイル=Z スライス。
        record TP(DicomInstance inst, double order) {
        }
        java.util.List<TP> tps = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds == null) {
                continue;
            }
            Double ord = readNumeric(ds, Tag.TemporalPositionIdentifier);
            if (ord == null) ord = readNumeric(ds, Tag.TemporalPositionIndex);
            if (ord == null) ord = readNumeric(ds, Tag.AcquisitionNumber);
            if (ord == null) {
                ord = (double) (inst.getInstanceNumber() != null ? inst.getInstanceNumber() : 0);
            }
            tps.add(new TP(inst, ord));
        }
        tps.sort(java.util.Comparator.comparingDouble(TP::order)
                .thenComparing(t -> t.inst().getInstanceNumber() != null ? t.inst().getInstanceNumber() : 0));

        // Z=タイル（スライス）, T=繰り返し（時相）, C=1。
        int nT = tps.size();
        int nC = 1;
        int nZ = numImages;
        java.util.List<com.vis.graphynext.dicom.SeriesLayout.Cell> cells = new java.util.ArrayList<>();
        for (int t = 0; t < nT; t++) {
            String sop = tps.get(t).inst().getSopInstanceUid();
            for (int k = 0; k < numImages; k++) {
                cells.add(new com.vis.graphynext.dicom.SeriesLayout.Cell(0, k, t, sop, k));
            }
        }

        // zSpatial: タイル k の IPP = mosaicIPP + k·spacing·normal（Praparat 準拠）。
        java.util.List<com.vis.graphynext.dicom.SeriesLayout.ZSpatial> zSpatials = null;
        if (mosaicIpp != null && mosaicIpp.length == 3) {
            zSpatials = new java.util.ArrayList<>();
            for (int k = 0; k < numImages; k++) {
                double[] ippK = {
                        mosaicIpp[0] + nx * spacing * k,
                        mosaicIpp[1] + ny * spacing * k,
                        mosaicIpp[2] + nz * spacing * k,
                };
                zSpatials.add(new com.vis.graphynext.dicom.SeriesLayout.ZSpatial(k, ippK));
            }
        }

        String tDim = nT > 1 ? "Temporal" : null;
        log.debug("MOSAIC series: N(tiles)={} grid={} tile={}x{} -> nZ={} nC={} nT={}",
                numImages, grid, tileW, tileH, nZ, nC, nT);
        return new com.vis.graphynext.dicom.SeriesLayout(
                nZ, nC, nT, null, tDim, cells,
                iop, pxRow, pxCol, tileW, tileH, zSpatials, head.getString(Tag.FrameOfReferenceUID),
                com.vis.graphynext.dicom.SeriesLayoutAssembler.readPixelFormat(head), null);
    }

    /**
     * モザイク 1 タイルを単一フレーム DICOM (Part-10, Explicit VR LE) として生成して返す。
     * frontend は {@code wadouri:.../instances/{sop}/frames/{tile}/file} で通常画像として読む。
     * 非圧縮トランスファシンタックスのみ対応（圧縮はピクセルが encapsulated のため null）。
     * 切り出し: タイル (col=frame%grid, row=frame/grid) の tileW×tileH を行単位コピー。
     * per-tile IPP = mosaicIPP + frame·spacing·normal（Praparat 準拠）。
     */
    @Transactional(readOnly = true)
    public byte[] mosaicTileDicom(String sopUid, int frame) {
        Path path = resolveInstanceFile(sopUid);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.YES);
            in.readFileMetaInformation();
            Attributes ds = in.readDataset(-1, -1);
            String tsuid = in.getTransferSyntax();
            if (tsuid == null || !(tsuid.equals(org.dcm4che3.data.UID.ImplicitVRLittleEndian)
                    || tsuid.equals(org.dcm4che3.data.UID.ExplicitVRLittleEndian)
                    || tsuid.equals(org.dcm4che3.data.UID.ExplicitVRBigEndian))) {
                log.warn("mosaic tile: 圧縮 TS は未対応 {}", tsuid);
                return null;
            }
            int numImages = numberOfImagesInMosaic(ds);
            int cols = ds.getInt(Tag.Columns, 0);
            int rows = ds.getInt(Tag.Rows, 0);
            if (numImages <= 0 || cols <= 0 || rows <= 0) {
                return null;
            }
            int grid = (int) Math.ceil(Math.sqrt(numImages));
            int tileW = cols / grid;
            int tileH = rows / grid;
            if (frame < 0 || frame >= numImages || tileW <= 0 || tileH <= 0) {
                return null;
            }
            int bits = ds.getInt(Tag.BitsAllocated, 16);
            int samples = ds.getInt(Tag.SamplesPerPixel, 1);
            int bps = Math.max(1, bits / 8) * samples; // 1 ピクセルあたりバイト数
            byte[] px = ds.getBytes(Tag.PixelData);
            if (px == null) {
                return null;
            }
            int col = frame % grid;
            int row = frame / grid;
            int srcStride = cols * bps;
            int tileStride = tileW * bps;
            byte[] dst = new byte[tileH * tileStride];
            for (int ty = 0; ty < tileH; ty++) {
                int srcOff = (row * tileH + ty) * srcStride + col * tileW * bps;
                if (srcOff < 0 || srcOff + tileStride > px.length) {
                    break;
                }
                System.arraycopy(px, srcOff, dst, ty * tileStride, tileStride);
            }

            // per-tile IPP（Praparat: mosaicIPP + frame·spacing·normal）。
            double[] iop = ds.getDoubles(Tag.ImageOrientationPatient);
            double[] ipp = ds.getDoubles(Tag.ImagePositionPatient);
            double spacing = ds.getDouble(Tag.SpacingBetweenSlices, ds.getDouble(Tag.SliceThickness, 1.0));
            if (ipp != null && ipp.length == 3 && iop != null && iop.length == 6) {
                double nx = iop[1] * iop[5] - iop[2] * iop[4];
                double ny = iop[2] * iop[3] - iop[0] * iop[5];
                double nz = iop[0] * iop[4] - iop[1] * iop[3];
                double len = Math.sqrt(nx * nx + ny * ny + nz * nz);
                if (len > 0) {
                    nx /= len;
                    ny /= len;
                    nz /= len;
                }
                ds.setDouble(Tag.ImagePositionPatient, org.dcm4che3.data.VR.DS,
                        ipp[0] + nx * spacing * frame,
                        ipp[1] + ny * spacing * frame,
                        ipp[2] + nz * spacing * frame);
            }
            ds.setInt(Tag.Rows, org.dcm4che3.data.VR.US, tileH);
            ds.setInt(Tag.Columns, org.dcm4che3.data.VR.US, tileW);
            ds.setBytes(Tag.PixelData, bits > 8 ? org.dcm4che3.data.VR.OW : org.dcm4che3.data.VR.OB, dst);

            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream(dst.length + 8192);
            Attributes fmi = ds.createFileMetaInformation(org.dcm4che3.data.UID.ExplicitVRLittleEndian);
            try (org.dcm4che3.io.DicomOutputStream dos =
                         new org.dcm4che3.io.DicomOutputStream(bos, org.dcm4che3.data.UID.ExplicitVRLittleEndian)) {
                dos.writeDataset(fmi, ds);
            }
            return bos.toByteArray();
        } catch (Exception e) {
            log.warn("mosaic tile 生成失敗 sop={} frame={}", sopUid, frame, e);
            return null;
        }
    }

    /**
     * シリーズの幾何（先頭インスタンス）を引き継ぎ、画素をシリーズ最小値で埋めた「ブランク（パディング）画像」を
     * 単一フレーム DICOM (Part-10) として生成する。複数スキャン混在で、ある C/T がカバーしない Z 位置の穴を
     * 物理座標に揃えて埋めるために使う（近傍画像での代用を防ぐ）。
     *
     * <p>属性は先頭インスタンスのヘッダを複製して全 Image 関連属性・Study/Series UID を引き継ぎ、
     * SOPInstanceUID は新規採番（一意）。ImagePositionPatient は穴の物理位置 {@code ipp} に差し替える。
     * 最小値: SmallestImagePixelValue → PixelPaddingValue → (WindowCenter-WindowWidth/2 を stored 換算) → 0。
     */
    @Transactional(readOnly = true)
    public byte[] blankDicom(String studyUid, String seriesUid, double[] ipp) {
        Attributes ds = null;
        for (DicomInstance inst : repo.findBySeries(studyUid, seriesUid)) {
            ds = readHeaderQuietly(inst);
            if (ds != null) {
                break;
            }
        }
        if (ds == null) {
            return null;
        }
        try {
            int rows = ds.getInt(Tag.Rows, 0);
            int cols = ds.getInt(Tag.Columns, 0);
            if (rows <= 0 || cols <= 0) {
                return null;
            }
            // SEG は表示時 8bit MONOCHROME2(0/255) に展開されるため、gap ブランクも
            // 同形式（全0=セグメント無し）で返す。1bit ヘッダの継承は不可（packing 不整合）。
            if (com.vis.graphynext.dicom.SegFrameExpander.isSegDataset(ds)) {
                return segBlankDicom(ds, rows, cols, ipp);
            }
            // Parametric Map は float の NaN で埋めた 1 フレーム（16 bit で書くと形式が食い違う）
            if (com.vis.graphynext.dicom.ParametricMapFrameExpander.handles(ds)) {
                return com.vis.graphynext.dicom.ParametricMapFrameExpander.blankFrame(ds, ipp);
            }
            int bits = ds.getInt(Tag.BitsAllocated, 16);
            int samples = ds.getInt(Tag.SamplesPerPixel, 1);

            // シリーズ最小値（stored 値）。ヘッダのみから決定（画素デコードはしない）。
            double slope = readNumeric(ds, Tag.RescaleSlope) != null ? readNumeric(ds, Tag.RescaleSlope) : 1.0;
            double intercept = readNumeric(ds, Tag.RescaleIntercept) != null ? readNumeric(ds, Tag.RescaleIntercept) : 0.0;
            Integer pad = null;
            if (ds.contains(Tag.SmallestImagePixelValue)) {
                pad = ds.getInt(Tag.SmallestImagePixelValue, 0);
            } else if (ds.contains(Tag.PixelPaddingValue)) {
                pad = ds.getInt(Tag.PixelPaddingValue, 0);
            } else if (!com.vis.graphynext.dicom.ModalityLutImage.usesTable(ds)) { // 表の出力の窓は格納値へ戻せない（0 で埋める）
                Double wc = readNumeric(ds, Tag.WindowCenter);
                Double ww = readNumeric(ds, Tag.WindowWidth);
                if (wc != null && ww != null) {
                    double floorOut = wc - ww / 2.0;
                    pad = (int) Math.round((floorOut - intercept) / (slope == 0 ? 1 : slope));
                } else {
                    pad = 0;
                }
            } else {
                pad = 0;
            }

            int nSamples = rows * cols * samples;
            int bytesPerSample = Math.max(1, bits / 8);
            byte[] px = new byte[nSamples * bytesPerSample];
            if (bytesPerSample >= 2) {
                short v = (short) (int) pad; // 16bit（符号は two's complement でそのまま）
                for (int i = 0; i < nSamples; i++) {
                    px[i * 2] = (byte) (v & 0xff);
                    px[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
                }
            } else {
                byte v = (byte) (int) pad;
                java.util.Arrays.fill(px, v);
            }

            // 先頭インスタンスの属性を引き継ぎつつ、ブランク用に差し替える。
            ds.setString(Tag.SOPInstanceUID, org.dcm4che3.data.VR.UI, org.dcm4che3.util.UIDUtils.createUID());
            if (ipp != null && ipp.length == 3) {
                ds.setDouble(Tag.ImagePositionPatient, org.dcm4che3.data.VR.DS, ipp);
            }
            ds.setInt(Tag.InstanceNumber, org.dcm4che3.data.VR.IS, 0);
            // 派生（DERIVED/SECONDARY）であることを示す。
            ds.setString(Tag.ImageType, org.dcm4che3.data.VR.CS, "DERIVED", "SECONDARY", "BLANK");
            ds.remove(Tag.SmallestImagePixelValue);
            ds.remove(Tag.LargestImagePixelValue);
            ds.setBytes(Tag.PixelData, bits > 8 ? org.dcm4che3.data.VR.OW : org.dcm4che3.data.VR.OB, px);

            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream(px.length + 8192);
            Attributes fmi = ds.createFileMetaInformation(org.dcm4che3.data.UID.ExplicitVRLittleEndian);
            try (org.dcm4che3.io.DicomOutputStream dos =
                         new org.dcm4che3.io.DicomOutputStream(bos, org.dcm4che3.data.UID.ExplicitVRLittleEndian)) {
                dos.writeDataset(fmi, ds);
            }
            return bos.toByteArray();
        } catch (Exception e) {
            log.warn("blank 生成失敗 series={}", seriesUid, e);
            return null;
        }
    }

    /**
     * SEG gap 用ブランク。{@link #multiFrameDicom} の BINARY 展開出力と同形式
     * （8bit MONOCHROME2, WC=127/WW=255, 全0）の単一フレーム DICOM を返す。
     */
    private byte[] segBlankDicom(Attributes src, int rows, int cols, double[] ipp) {
        try {
            byte[] outPx = new byte[rows * cols]; // 全0
            double[] iop = com.vis.graphynext.dicom.SegFrameExpander.sharedIop(src);
            double[] psp = com.vis.graphynext.dicom.SegFrameExpander.sharedPixelSpacing(src);
            Attributes out = new Attributes();
            out.setString(Tag.SOPClassUID, org.dcm4che3.data.VR.UI, org.dcm4che3.data.UID.SecondaryCaptureImageStorage);
            out.setString(Tag.SOPInstanceUID, org.dcm4che3.data.VR.UI, org.dcm4che3.util.UIDUtils.createUID());
            out.setString(Tag.StudyInstanceUID, org.dcm4che3.data.VR.UI, src.getString(Tag.StudyInstanceUID));
            out.setString(Tag.SeriesInstanceUID, org.dcm4che3.data.VR.UI, src.getString(Tag.SeriesInstanceUID));
            out.setString(Tag.Modality, org.dcm4che3.data.VR.CS, src.getString(Tag.Modality, "OT"));
            out.setInt(Tag.Rows, org.dcm4che3.data.VR.US, rows);
            out.setInt(Tag.Columns, org.dcm4che3.data.VR.US, cols);
            out.setInt(Tag.SamplesPerPixel, org.dcm4che3.data.VR.US, 1);
            out.setString(Tag.PhotometricInterpretation, org.dcm4che3.data.VR.CS, "MONOCHROME2");
            out.setInt(Tag.BitsAllocated, org.dcm4che3.data.VR.US, 8);
            out.setInt(Tag.BitsStored, org.dcm4che3.data.VR.US, 8);
            out.setInt(Tag.HighBit, org.dcm4che3.data.VR.US, 7);
            out.setInt(Tag.PixelRepresentation, org.dcm4che3.data.VR.US, 0);
            out.setInt(Tag.InstanceNumber, org.dcm4che3.data.VR.IS, 0);
            out.setString(Tag.ImageType, org.dcm4che3.data.VR.CS, "DERIVED", "SECONDARY", "BLANK");
            if (ipp != null && ipp.length == 3) out.setDouble(Tag.ImagePositionPatient, org.dcm4che3.data.VR.DS, ipp);
            if (iop != null && iop.length == 6) out.setDouble(Tag.ImageOrientationPatient, org.dcm4che3.data.VR.DS, iop);
            if (psp != null && psp.length >= 2) out.setDouble(Tag.PixelSpacing, org.dcm4che3.data.VR.DS, psp);
            out.setDouble(Tag.WindowCenter, org.dcm4che3.data.VR.DS, 127.0);
            out.setDouble(Tag.WindowWidth, org.dcm4che3.data.VR.DS, 255.0);
            out.setBytes(Tag.PixelData, org.dcm4che3.data.VR.OB, outPx);

            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream(outPx.length + 4096);
            Attributes fmi = out.createFileMetaInformation(org.dcm4che3.data.UID.ExplicitVRLittleEndian);
            try (org.dcm4che3.io.DicomOutputStream dos =
                         new org.dcm4che3.io.DicomOutputStream(bos, org.dcm4che3.data.UID.ExplicitVRLittleEndian)) {
                dos.writeDataset(fmi, out);
            }
            return bos.toByteArray();
        } catch (Exception e) {
            log.warn("SEG blank 生成失敗", e);
            return null;
        }
    }

    /**
     * フレーム配信のディスパッチ: モザイク→タイル切り出し、その他のマルチフレーム(SEG/Enhanced)→フレーム抽出。
     */
    @Transactional(readOnly = true)
    public byte[] frameDicom(String sopUid, int frame) {
        Path path = resolveInstanceFile(sopUid);
        if (path == null) {
            return null;
        }
        Attributes head;
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            head = in.readDatasetUntilPixelData();
        } catch (IOException e) {
            return null;
        }
        if (head == null) {
            return null;
        }
        // ImageType に MOSAIC があるものだけタイル切り出し。それ以外は SEG/Enhanced のフレーム抽出。
        if (isMosaic(head)) {
            return mosaicTileDicom(sopUid, frame);
        }
        // Parametric Map は Float Pixel Data を float の単一フレームにして返す（fw/nifti-import.md §3.1）。
        if (com.vis.graphynext.dicom.ParametricMapFrameExpander.handles(head)) {
            return parametricMapFrameDicom(sopUid, frame);
        }
        // NM 断層は per-frame の幾何を持たないので、こちらで作って与える（H28）。
        if (com.vis.graphynext.dicom.NmFrameExpander.isNmTomo(head)) {
            return nmFrameDicom(sopUid, frame);
        }
        return multiFrameDicom(sopUid, frame);
    }

    /** Parametric Map の指定フレームを、float の単一フレーム（トップレベルに幾何）で返す。 */
    @Transactional(readOnly = true)
    public byte[] parametricMapFrameDicom(String sopUid, int frame) {
        Path path = resolveInstanceFile(sopUid);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.YES);
            in.readFileMetaInformation();
            Attributes ds = in.readDataset(-1, -1);
            return com.vis.graphynext.dicom.ParametricMapFrameExpander.extractFrame(ds, frame);
        } catch (IOException e) {
            log.warn("Parametric Map frame の抽出に失敗 sop={} frame={}", sopUid, frame, e);
            return null;
        }
    }

    /** NM 断層マルチフレームの指定フレームを、幾何（IPP/IOP/スライス厚）を補って単一フレームで返す。 */
    @Transactional(readOnly = true)
    public byte[] nmFrameDicom(String sopUid, int frame) {
        Path path = resolveInstanceFile(sopUid);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.YES);
            in.readFileMetaInformation();
            Attributes ds = in.readDataset(-1, -1);
            String ts = in.getTransferSyntax();
            if (ts == null || !(ts.equals(org.dcm4che3.data.UID.ImplicitVRLittleEndian)
                    || ts.equals(org.dcm4che3.data.UID.ExplicitVRLittleEndian)
                    || ts.equals(org.dcm4che3.data.UID.ExplicitVRBigEndian))) {
                log.warn("NM multiframe: 圧縮 TS は未対応 {}", ts);
                return null;
            }
            return com.vis.graphynext.dicom.NmFrameExpander.extractFrame(ds, frame);
        } catch (IOException e) {
            log.warn("NM frame の抽出に失敗 sop={} frame={}", sopUid, frame, e);
            return null;
        }
    }

    /**
     * マルチフレーム DICOM（SEG/Enhanced）の指定フレームを単一フレーム画像として返す。
     * SEG BINARY(BitsAllocated=1) は連続 LSB-first ビット列を 8bit マスク(0/255)へ展開、
     * 8/16bit はフレームブロックをそのままコピー。per-frame IPP・共有 IOP/PixelSpacing を付与する。
     * 非圧縮 TS のみ対応。
     */
    @Transactional(readOnly = true)
    public byte[] multiFrameDicom(String sopUid, int frame) {
        Path path = resolveInstanceFile(sopUid);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.YES);
            in.readFileMetaInformation();
            Attributes ds = in.readDataset(-1, -1);
            String ts = in.getTransferSyntax();
            if (ts == null || !(ts.equals(org.dcm4che3.data.UID.ImplicitVRLittleEndian)
                    || ts.equals(org.dcm4che3.data.UID.ExplicitVRLittleEndian)
                    || ts.equals(org.dcm4che3.data.UID.ExplicitVRBigEndian)
                    // SEG はフレーム単位の Deflate も読む（そのフレームだけを伸長する）
                    || com.vis.graphynext.dicom.SegFrameDeflate.is(ts)
                            && com.vis.graphynext.dicom.SegFrameExpander.isSegDataset(ds))) {
                log.warn("multiframe: 圧縮 TS は未対応 {}", ts);
                return null;
            }
            return com.vis.graphynext.dicom.SegFrameExpander.extractFrame(ds, frame);
        } catch (Exception e) {
            log.warn("multiframe 抽出失敗 sop={} frame={}", sopUid, frame, e);
            return null;
        }
    }

    /**
     * DICOM SEG（マルチフレーム）を per-frame 解析し、各セグメント=C・各スライス=Z に展開する。
     * 展開の実ロジックは {@link com.vis.graphynext.dicom.SegFrameExpander#layout} に集約し、web モード
     * （{@code SeriesLayoutAssembler}）と同一の解釈にする。各フレームは
     * {@code /instances/{sop}/frames/{i}/file} が 8bit マスク画像として返す。非 SEG なら null。
     */
    private com.vis.graphynext.dicom.SeriesLayout segLayoutIfApplicable(java.util.List<DicomInstance> insts) {
        java.util.List<Attributes> segHeaders = new java.util.ArrayList<>();
        for (DicomInstance inst : insts) {
            Attributes ds = readHeaderQuietly(inst);
            if (ds != null && com.vis.graphynext.dicom.SegFrameExpander.isSegDataset(ds)) {
                segHeaders.add(ds);
            }
        }
        com.vis.graphynext.dicom.SeriesLayout seg = com.vis.graphynext.dicom.SegFrameExpander.layout(segHeaders);
        if (seg != null) {
            log.debug("SEG series: segments={} -> nZ={} nC={}", seg.nC(), seg.nZ(), seg.nC());
        }
        return seg;
    }

    private Attributes readHeaderQuietly(DicomInstance inst) {
        Path path = layout.resolveForRead(inst);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            return in.readDatasetUntilPixelData();
        } catch (IOException e) {
            log.warn("layout: header 読取失敗 {}", inst.getSopInstanceUid(), e);
            return null;
        }
    }

    /** IPP を IOP 法線へ投影した距離。無ければ SliceLocation、さらに無ければ InstanceNumber。 */
    private static double zPosition(Attributes ds, int instanceNumber) {
        double[] ipp = com.vis.graphynext.dicom.FunctionalGroupValues.imagePosition(ds);
        double[] iop = com.vis.graphynext.dicom.FunctionalGroupValues.imageOrientation(ds);
        if (ipp != null && ipp.length >= 3 && iop != null && iop.length >= 6) {
            double nx = iop[1] * iop[5] - iop[2] * iop[4];
            double ny = iop[2] * iop[3] - iop[0] * iop[5];
            double nz = iop[0] * iop[4] - iop[1] * iop[3];
            return ipp[0] * nx + ipp[1] * ny + ipp[2] * nz;
        }
        double sl = ds.getDouble(Tag.SliceLocation, Double.NaN);
        return Double.isNaN(sl) ? instanceNumber : sl;
    }

    /** IOP（向き）を量子化した識別キー。複数オリエンテーション（localizer 等）検出に使う。 */
    private static String iopKey(double[] iop) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 6; i++) {
            if (i > 0) sb.append(',');
            sb.append(Math.round(iop[i] * 1000.0)); // 0.001 量子化（浮動小数ノイズ吸収）
        }
        return sb.toString();
    }

    private static void putIfPresent(java.util.Map<String, Double> dims, String key, Attributes ds, int tag) {
        Double v = readNumeric(ds, tag);
        if (v != null) {
            dims.put(key, v);
        }
    }

    /**
     * ComplexImageComponent(0008,9208: MAGNITUDE/PHASE/REAL/IMAGINARY) を数値コードにして "Complex" に入れる。
     * 位相画像などを C（チャンネル）次元として扱えるようにする。
     */
    private static void putComplexComponent(java.util.Map<String, Double> dims, Attributes ds) {
        String v = ds.getString(Tag.ComplexImageComponent);
        if (v == null) {
            return;
        }
        switch (v.trim().toUpperCase()) {
            case "MAGNITUDE" -> dims.put("Complex", 0.0);
            case "PHASE" -> dims.put("Complex", 1.0);
            case "REAL" -> dims.put("Complex", 2.0);
            case "IMAGINARY" -> dims.put("Complex", 3.0);
            case "MIXED" -> { /* 混在は単一チャンネル扱い（何も入れない） */ }
            default -> { /* 未知値は無視 */ }
        }
    }

    /** 候補タグを優先順に試し、最初に存在した有効値を key に入れる（両対応の T などで使用）。 */
    private static void putFirstPresent(java.util.Map<String, Double> dims, String key, Attributes ds, int... tags) {
        for (int tag : tags) {
            Double v = readNumeric(ds, tag);
            if (v != null) {
                dims.put(key, v);
                return;
            }
        }
    }

    /**
     * 数値タグを VR 非依存で読む。{@code getString}+パースで統一する（IS/DS/US/UL/FD いずれも
     * 文字列表現が得られるため）。{@code getDouble} は VR=IS を解釈できず NaN を返すうえ
     * dcm4che が "Attempt to access ... IS as double" を都度ログ出力するので使わない。読めなければ null。
     */
    private static Double readNumeric(Attributes ds, int tag) {
        if (!ds.contains(tag)) {
            return null;
        }
        String s = ds.getString(tag);
        if (s == null) {
            return null;
        }
        s = s.trim();
        if (s.isEmpty()) {
            return null;
        }
        try {
            return Double.parseDouble(s);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String value(Attributes fmi, int fmiTag, Attributes ds, int dsTag) {
        if (fmi != null) {
            String v = fmi.getString(fmiTag);
            if (v != null) {
                return v;
            }
        }
        return ds.getString(dsTag);
    }
}
