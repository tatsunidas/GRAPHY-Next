/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbtransfer;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.vis.graphynext.dbtransfer.TransferManifest.FileEntry;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.plugin.PluginRegistry;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * 検査を別の DB フォルダへコピー・移動する（standalone のみ）。
 *
 * <p>移し先の索引（H2）には触れない。{@code <移し先>/inbox/<id>.partial/} に DICOM と目録を書き、
 * 読み直して sha256 を照合してから {@code <id>/} へ名前を変えて確定する。移し先を次に開いたとき
 * {@link InboxIngestService} が取り込む。移動は、確定したあとで移し元から消す（照合に失敗したら消さない）。
 */
@Service
@Profile("standalone")
public class DbTransferService {

    private static final Logger log = LoggerFactory.getLogger(DbTransferService.class);
    static final String MARKER = "graphy-db.json";
    static final String INDEX_FILE = "graphy-index.mv.db";

    public enum Mode { copy, move }

    /** {@code pluginVersions} は荷物に記録を入れたプラグインの、この PC の版。 */
    /** {@code remainingFiles} は、移動で消せずに移し元に残した画像の数（索引にも残る）。 */
    public record TransferResult(String id, String mode, int studies, int files, long bytes, boolean sourceDeleted,
                                 List<TransferManifest.PluginVersion> pluginVersions, int remainingFiles) {
    }

    /** 長い転送を、進み具合を見ながら中止できるようにする口。 */
    public interface Control {
        /** {@code phase} は {@code copying} / {@code verifying} / {@code deleting}。数は画像の数。 */
        default void progress(String phase, long processed, long total) {
        }

        /** 荷物が確定する前だけ効く。確定したあと（移し元の削除中）は止めない。 */
        default boolean cancelled() {
            return false;
        }

        /** 移動で、この検査の移し元を消さずに残すか。荷物が確定したあと、消す直前に聞く。 */
        default boolean keepSource(String studyUid) {
            return false;
        }

        /** 移動で、消せずに移し元に残った画像の数（検査ごと。残りがある検査だけ）。 */
        default void remaining(java.util.Map<String, Integer> byStudy) {
        }
    }

    /** 荷物が確定する前に中止した。何も運んでいない（書きかけは消してある）。 */
    public static final class CancelledException extends RuntimeException {
        CancelledException() {
            super("cancelled");
        }
    }

    private static void checkCancelled(Control control) {
        if (control.cancelled()) {
            throw new CancelledException();
        }
    }

    /** 移し元のファイルの消し方（テストで失敗させるために差し替える）。 */
    interface FileDeleter {
        void delete(Path file) throws IOException;
    }

    FileDeleter fileDeleter = Files::deleteIfExists;
    private com.vis.graphynext.compute.ComputeJobLedger computeLedger;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setComputeLedger(com.vis.graphynext.compute.ComputeJobLedger computeLedger) {
        this.computeLedger = computeLedger;
    }

    private final DicomInstanceRepository repo;
    private final StorageLayout layout;
    private final RelatedData related;
    private final PluginRegistry pluginRegistry;
    private final Path currentFolder;
    private final ObjectMapper mapper = new ObjectMapper().enable(SerializationFeature.INDENT_OUTPUT);
    private com.vis.graphynext.dbadmin.hidden.StudyHiddenService hiddenStudies;

    @org.springframework.beans.factory.annotation.Autowired
    void setHiddenStudies(com.vis.graphynext.dbadmin.hidden.StudyHiddenService hiddenStudies) {
        this.hiddenStudies = hiddenStudies;
    }

    public DbTransferService(DicomInstanceRepository repo, StorageLayout layout, RelatedData related,
                             PluginRegistry pluginRegistry, @Value("${graphy.db.folder:}") String dbFolder) {
        this.repo = repo;
        this.layout = layout;
        this.related = related;
        this.pluginRegistry = pluginRegistry;
        this.currentFolder = dbFolder == null || dbFolder.isBlank()
                ? layout.root().getParent() : Path.of(dbFolder).toAbsolutePath().normalize();
    }

    public Path currentFolder() {
        return currentFolder;
    }

    public TransferResult transfer(List<String> studyUids, String targetFolder, Mode mode) throws IOException {
        return transfer(studyUids, targetFolder, mode, new Control() {
        });
    }

    public synchronized TransferResult transfer(List<String> studyUids, String targetFolder, Mode mode,
                                                Control control) throws IOException {
        if (studyUids == null || studyUids.isEmpty()) {
            throw new IllegalArgumentException("no-studies");
        }
        if (layout.cacheMode()) {
            // 追い出し済みの検査が手元に無いまま「移動」が元を消す事故を防ぐ。先に全件をローカルに保存してもらう
            throw new IllegalArgumentException("cache-mode-unsupported");
        }
        Set<String> studies = new LinkedHashSet<>(studyUids);
        Path target = checkTarget(targetFolder);

        List<DicomInstance> rows = new ArrayList<>();
        for (String s : studies) {
            List<DicomInstance> r = repo.findByStudyInstanceUid(s);
            if (r.isEmpty()) {
                throw new IllegalArgumentException("study-not-found: " + s);
            }
            rows.addAll(r);
        }
        long bytes = 0;
        List<Path> sources = new ArrayList<>();
        for (DicomInstance r : rows) {
            Path src = layout.resolveForRead(r);
            if (src == null) {
                // 1 件でも欠けていたら運ばない（移動で欠けたまま消すと戻せない）
                throw new IOException("DICOM ファイルが見つかりません: " + r.getSopInstanceUid());
            }
            sources.add(src);
            bytes += Files.size(src);
        }
        long free = Files.getFileStore(target).getUsableSpace();
        if (free < bytes + (64L << 20)) {
            throw new IllegalArgumentException("not-enough-space: " + bytes + " / " + free);
        }

        String id = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")) + "-"
                + UUID.randomUUID().toString().substring(0, 8);
        Path inbox = target.resolve("inbox");
        Path partial = inbox.resolve(id + ".partial");
        Path done = inbox.resolve(id);
        StorageLayout pkgLayout = new StorageLayout(partial.resolve("dicom"));
        Files.createDirectories(partial);
        List<TransferManifest.PluginVersion> sourcePlugins;
        try {
            List<FileEntry> files = new ArrayList<>();
            for (int i = 0; i < rows.size(); i++) {
                checkCancelled(control);
                control.progress("copying", i, rows.size());
                DicomInstance r = rows.get(i);
                Path dest = pkgLayout.instancePath(r.getStudyInstanceUid(), r.getSeriesInstanceUid(),
                        r.getSopInstanceUid());
                Files.createDirectories(dest.getParent());
                String sha = copyWithDigest(sources.get(i), dest);
                files.add(new FileEntry("dicom/" + pkgLayout.toStored(dest), r.getStudyInstanceUid(),
                        r.getSeriesInstanceUid(), r.getSopInstanceUid(), Files.size(dest), sha));
            }
            Set<String> series = new LinkedHashSet<>();
            Set<String> patientKeys = new LinkedHashSet<>();
            for (DicomInstance r : rows) {
                series.add(r.getSeriesInstanceUid());
                patientKeys.add(RelatedData.patientKey(r));
            }
            TransferManifest.Related rel = related.collect(studies, series, patientKeys, partial);
            sourcePlugins = PluginVersions.ofSource(rel, PluginVersions.installed(pluginRegistry));
            int version = rel.masks().isEmpty() ? TransferManifest.BASE_FORMAT_VERSION : TransferManifest.FORMAT_VERSION;
            TransferManifest manifest = new TransferManifest(version, id,
                    Instant.now().toString(), mode.name(), currentFolder.toString(), List.copyOf(studies), files, rel,
                    sourcePlugins);
            mapper.writeValue(partial.resolve("manifest.json").toFile(), manifest);

            verify(partial, mapper.readValue(partial.resolve("manifest.json").toFile(), TransferManifest.class),
                    control);
            checkCancelled(control); // ここを過ぎたら荷物が確定する
            Files.move(partial, done, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException | RuntimeException e) {
            deleteTree(partial);
            throw e;
        }
        log.info("[db-transfer] {} {} studies ({} files, {} bytes) -> {}", mode, studies.size(), rows.size(), bytes,
                done);

        int remaining = 0;
        boolean deleted = false;
        if (mode == Mode.move) {
            Set<String> doomed = new LinkedHashSet<>(studies);
            doomed.removeIf(control::keepSource);
            List<DicomInstance> doomedRows = rows.stream()
                    .filter(r -> doomed.contains(r.getStudyInstanceUid())).toList();
            java.util.Map<String, Integer> left = deleteSource(doomed, doomedRows, control);
            control.remaining(left);
            remaining = left.values().stream().mapToInt(Integer::intValue).sum();
            deleted = remaining == 0 && doomed.size() == studies.size();
        }
        return new TransferResult(id, mode.name(), studies.size(), rows.size(), bytes, deleted, sourcePlugins,
                remaining);
    }

    /**
     * 移し先の検査。今の DB でないこと、DB フォルダ（目印か索引がある）か空のフォルダであること。
     * 空なら目印を書いて DB フォルダにする。
     */
    Path checkTarget(String targetFolder) throws IOException {
        if (targetFolder == null || targetFolder.isBlank()) {
            throw new IllegalArgumentException("target-missing");
        }
        Path t = Path.of(targetFolder);
        if (!t.isAbsolute()) {
            throw new IllegalArgumentException("target-not-absolute");
        }
        if (targetFolder.contains(";")) {
            throw new IllegalArgumentException("target-has-semicolon");
        }
        t = t.toAbsolutePath().normalize();
        if (!Files.isDirectory(t)) {
            throw new IllegalArgumentException("target-not-found");
        }
        if (!Files.isWritable(t)) {
            throw new IllegalArgumentException("target-not-writable");
        }
        if (Files.isSameFile(t, currentFolder) || t.startsWith(currentFolder) || currentFolder.startsWith(t)) {
            throw new IllegalArgumentException("target-is-current");
        }
        boolean isDb = Files.exists(t.resolve(MARKER)) || Files.exists(t.resolve(INDEX_FILE));
        if (!isDb) {
            try (Stream<Path> s = Files.list(t)) {
                if (s.anyMatch(p -> !List.of(".DS_Store", "Thumbs.db", "desktop.ini")
                        .contains(p.getFileName().toString()))) {
                    throw new IllegalArgumentException("target-not-db-folder");
                }
            }
            Files.writeString(t.resolve(MARKER), "{\n  \"formatVersion\" : 1,\n  \"dbId\" : \""
                    + UUID.randomUUID() + "\",\n  \"createdAt\" : \"" + Instant.now() + "\"\n}\n");
        }
        return t;
    }

    /** 書いたものを読み直して、件数・サイズ・sha256 を目録と照合する。 */
    static void verify(Path pkg, TransferManifest m) throws IOException {
        verify(pkg, m, new Control() {
        });
    }

    private static void verify(Path pkg, TransferManifest m, Control control) throws IOException {
        int n = 0;
        for (FileEntry f : m.files()) {
            checkCancelled(control);
            control.progress("verifying", n++, m.files().size());
            Path p = pkg.resolve(f.path());
            if (!p.normalize().startsWith(pkg) || !Files.isRegularFile(p) || Files.size(p) != f.size()
                    || !sha256(p).equals(f.sha256())) {
                throw new IOException("照合に失敗しました: " + f.path());
            }
        }
        if (m.related() != null && m.related().masks() != null) {
            for (TransferManifest.MaskItem k : m.related().masks()) {
                Path p = pkg.resolve(k.path());
                if (!p.normalize().startsWith(pkg) || !Files.isRegularFile(p) || Files.size(p) != k.size()
                        || !sha256(p).equals(k.sha256())) {
                    throw new IOException("照合に失敗しました: " + k.path());
                }
            }
        }
    }

    /**
     * 移動: 確定後に移し元のファイル・索引・付随データを消す（設定の「ファイルも削除」によらず消す）。
     * ファイルを消せなかった画像は索引に残し、付随データは<b>画像が 1 つも残らなくなった</b>検査・シリーズ・患者の分だけ
     * 片付ける。
     *
     * @return 消せずに残した画像の数（検査ごと。残りがある検査だけ）
     */
    private java.util.Map<String, Integer> deleteSource(Set<String> studies, List<DicomInstance> rows,
                                                        Control control) {
        List<DicomInstance> removed = new ArrayList<>();
        java.util.Map<String, Integer> left = new java.util.LinkedHashMap<>();
        int n = 0;
        for (DicomInstance r : rows) {
            control.progress("deleting", n++, rows.size());
            Path f = layout.resolveForWrite(r);
            if (f != null) {
                try {
                    fileDeleter.delete(f);
                    layout.pruneEmptyDirs(f);
                    layout.notifyChanged(f);
                } catch (IOException | RuntimeException e) {
                    log.warn("[db-transfer] 移し元のファイルを消せないので索引に残す: {} ({})", f, e.toString());
                    left.merge(r.getStudyInstanceUid(), 1, Integer::sum);
                    continue;
                }
            }
            removed.add(r);
        }
        repo.deleteAll(removed);
        if (hiddenStudies != null) { // 手で組み立てた場合（テスト）には無い
            hiddenStudies.forgetDeleted(removed);
        }
        List<String> goneStudies = studies.stream().filter(s -> repo.countByStudyInstanceUid(s) == 0).toList();
        Set<String> goneSeries = new LinkedHashSet<>();
        /** 患者キー → PatientID から作ったか（それなら ID で引ける。名前・UID 由来は全件から探す）。 */
        java.util.Map<String, Boolean> patientKeys = new java.util.LinkedHashMap<>();
        for (DicomInstance r : removed) {
            if (repo.findBySeries(r.getStudyInstanceUid(), r.getSeriesInstanceUid()).isEmpty()) {
                goneSeries.add(r.getSeriesInstanceUid());
            }
            patientKeys.put(RelatedData.patientKey(r), r.getPatientId() != null && !r.getPatientId().isEmpty());
        }
        if (computeLedger != null) {
            try {
                computeLedger.clearSeries(goneSeries);
            } catch (RuntimeException e) {
                log.warn("[db-transfer] 計算ジョブの台帳から移したシリーズの UID を外せない: {}", e.toString());
            }
        }
        List<String> gonePatients = new ArrayList<>();
        for (var e : patientKeys.entrySet()) {
            String pk = e.getKey();
            boolean remains = e.getValue()
                    ? !repo.findByPatientId(pk).isEmpty()
                    : repo.findAll().stream().anyMatch(i -> pk.equals(RelatedData.patientKey(i)));
            if (!remains) {
                gonePatients.add(pk);
            }
        }
        related.deleteAfterMove(goneStudies, goneSeries, gonePatients);
        return left;
    }

    static String copyWithDigest(Path src, Path dest) throws IOException {
        MessageDigest md = sha();
        try (InputStream in = new DigestInputStream(Files.newInputStream(src), md);
             OutputStream out = Files.newOutputStream(dest)) {
            in.transferTo(out);
        }
        return HexFormat.of().formatHex(md.digest());
    }

    /** ファイルの中身の SOP Instance UID（画素は読まない）。 */
    static String sopInstanceUid(Path p) throws IOException {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            return in.readDatasetUntilPixelData().getString(Tag.SOPInstanceUID);
        }
    }

    static String sha256(Path p) throws IOException {
        MessageDigest md = sha();
        try (InputStream in = new DigestInputStream(Files.newInputStream(p), md)) {
            in.transferTo(OutputStream.nullOutputStream());
        }
        return HexFormat.of().formatHex(md.digest());
    }

    private static MessageDigest sha() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static void deleteTree(Path dir) {
        if (!Files.exists(dir)) {
            return;
        }
        try (Stream<Path> s = Files.walk(dir)) {
            s.sorted((a, b) -> b.getNameCount() - a.getNameCount()).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException e) {
                    log.warn("[db-transfer] 後片付けに失敗: {} ({})", p, e.toString());
                }
            });
        } catch (IOException e) {
            log.warn("[db-transfer] 後片付けに失敗: {} ({})", dir, e.toString());
        }
    }
}
