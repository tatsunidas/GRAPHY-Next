/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.importer;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * standalone のローカルインポート。指定パス（ファイル/フォルダ）を再帰走査し、
 * DICOM ファイルを索引へ取り込む。原本は保持（{@link DicomStorageService#importFromFile} がコピー）。
 *
 * <p>ZIP は {@link ZipDicomImporter} が 1 エントリずつ展開して取り込む（全展開しない）。
 *
 * <p>DICOMDIR は索引対象外（実体は同フォルダ内にあり走査で拾う）。非 DICOM はスキップ。
 *
 * <p>🔴 走査は {@link Files#walkFileTree} で行う。{@code Files.walk()} は途中で読めない
 * ディレクトリに当たると {@code UncheckedIOException} をストリーム操作から投げ、
 * {@code catch (IOException)} では捕まらない。実測（2026-08-25）では読めないサブフォルダが
 * 1 つ混ざるだけで <b>走査全体が 500 になり、それまでに取り込んだ件数も返らなかった</b>。
 * いまは読めない要素を「その 1 件の失敗」として数え、残りの走査を続ける。
 */
@Service
public class ImportService {

    private static final Logger log = LoggerFactory.getLogger(ImportService.class);

    /** errors に積む上限（読めないツリーを丸ごと渡されたときに応答が肥大するのを防ぐ）。 */
    private static final int MAX_ERRORS = 100;

    /**
     * UI へ返す取り込み結果。
     *
     * @param studiesWithoutDate 取り込んだうち <b>StudyDate が空のスタディ数</b>。
     *     検索の既定条件は「今日」で、SQL の NULL 比較の性質上、日付範囲を指定すると
     *     検査日の無いスタディは必ず除外される（＝取り込めているのに一覧に出ない）。
     *     利用者が「取り込みに失敗した」と誤読するため、件数を返して UI で注意を出す。
     * @param studyInstanceUids 取り込んだ画像のスタディ（重複なし・出会った順）。UI が一覧を
     *     「いま取り込んだ検査」に絞って出すのに使う（既定の検索条件「今日」では、過去の検査は出ない）。
     * @param seriesInstanceUids 取り込んだ画像のシリーズ（重複なし・出会った順）。同じスタディに後からシリーズが
     *     足されることがあるので、「何を取り込んだか」はスタディではなくシリーズで覚える。
     */
    public record ImportResult(int imported, int skipped, int failed, int studiesWithoutDate, List<String> errors,
            List<String> studyInstanceUids, List<String> seriesInstanceUids) {
        public ImportResult(int imported, int skipped, int failed, int studiesWithoutDate, List<String> errors,
                List<String> studyInstanceUids) {
            this(imported, skipped, failed, studiesWithoutDate, errors, studyInstanceUids, List.of());
        }
    }

    /**
     * 取り込みジョブの進捗と中止の窓口。取り込みを回すスレッドが書き、状態を返すスレッドが読む。
     * 件数は「1 件の処理が終わるたび」に更新される（ファイル 1 つ、または ZIP のエントリ 1 つが 1 件）。
     */
    public static class Progress {
        static final Progress NONE = new Progress();

        private final java.util.concurrent.atomic.AtomicBoolean cancelled = new java.util.concurrent.atomic.AtomicBoolean();
        private volatile long total = -1;
        private volatile int imported;
        private volatile int skipped;
        private volatile int failed;

        public void cancel() {
            cancelled.set(true);
        }

        public boolean isCancelled() {
            return cancelled.get();
        }

        /** 処理対象の総数。数えていない・数えられなかったときは −1。 */
        public long total() {
            return total;
        }

        public void setTotal(long total) {
            this.total = total;
        }

        public int imported() {
            return imported;
        }

        public int skipped() {
            return skipped;
        }

        public int failed() {
            return failed;
        }

        public long processed() {
            return (long) imported + skipped + failed;
        }
    }

    private final DicomStorageService storage;
    private final ZipDicomImporter zip;
    /**
     * 走査で中に入らないフォルダ（保管庫の作業用と、DB フォルダの受け取り箱）。保管庫や DB フォルダごと
     * 取り込んだとき、受信途中・一時ファイル・キャッシュ・他 DB からの荷物を拾わないため。
     * 保管庫の本体（{@code <study>/<series>/*.dcm}）は取り込める（索引を作り直す用途）。
     */
    private final Set<Path> skipDirs;

    public ImportService(DicomStorageService storage, StorageLayout layout) {
        this.storage = storage;
        this.zip = new ZipDicomImporter(storage);
        Path root = layout.root();
        Set<Path> skip = new java.util.HashSet<>();
        for (String n : List.of("incoming", ".import", ".cache")) {
            skip.add(root.resolve(n).normalize());
        }
        if (root.getParent() != null) {
            skip.add(root.getParent().resolve("inbox").normalize());
        }
        this.skipDirs = Set.copyOf(skip);
    }

    /** 異常終了で {@code .import} に残った一時ファイルを起動時に掃除する（新しいものは取り込み中かもしれないので残す）。 */
    @jakarta.annotation.PostConstruct
    void sweepStaleTemp() {
        int n = storage.sweepImportTemp(java.time.Duration.ofHours(24));
        if (n > 0) {
            log.info("取り込みの一時ファイルを {} 件掃除しました", n);
        }
    }

    /** 取り込みの走査が中に入らないフォルダか（監視の走査も同じ規則で避ける）。 */
    boolean isSkippedDir(Path dir) {
        return skipDirs.contains(dir.toAbsolutePath().normalize());
    }

    public ImportResult importPaths(List<String> paths) {
        return importPaths(paths, Progress.NONE);
    }

    /**
     * 取り込む。{@code progress} が中止されたら、次の 1 件の前で止まる（処理中の 1 件は最後までやる）。
     * 中止までに取り込んだ分はそのまま残り、結果にも数えられる。
     */
    public ImportResult importPaths(List<String> paths, Progress progress) {
        return importPlan(scan(paths, progress), progress);
    }

    /** {@link #scan} の結果。取り込む通常ファイルの一覧と、走査で分かった失敗・スキップ。 */
    public static final class Plan {
        final List<Path> files = new ArrayList<>();
        /** 通常ファイルでも ZIP でもないもの（リンク・存在しない起点）の数。取り込みでスキップとして数える。 */
        int skipped;
        final List<Object[]> failures = new ArrayList<>(); // {Path, Exception}
        long total;

        /** 進捗バーの分母。フォルダは通常ファイルの数、ZIP はディレクトリを除いたエントリ数。 */
        public long total() {
            return total;
        }
    }

    /**
     * 取り込み対象を 1 度だけ歩いて一覧にする（総数を数える走査と、取り込みの走査を別々にしない）。
     * ファイルの中身は読まない。数えている途中で中止されたら、そこまでの分を返す。
     */
    public Plan scan(List<String> paths, Progress progress) {
        Plan plan = new Plan();
        if (paths == null) {
            return plan;
        }
        for (String p : paths) {
            if (progress.isCancelled()) {
                break;
            }
            if (p == null || p.isBlank()) {
                continue;
            }
            Path path = Path.of(p);
            if (Files.isDirectory(path)) {
                scanDir(path, plan, progress);
            } else if (Files.isRegularFile(path)) {
                plan.files.add(path);
                plan.total += zipOrOne(path);
            } else {
                plan.skipped++;
                plan.total++;
            }
        }
        return plan;
    }

    /** {@link #scan} の総数だけが要るとき。 */
    public long countFiles(List<String> paths, Progress progress) {
        return scan(paths, progress).total();
    }

    private void scanDir(Path root, Plan plan, Progress progress) {
        try {
            Files.walkFileTree(root, new SimpleFileVisitor<>() {
                @Override
                public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) {
                    return skipDirs.contains(dir.toAbsolutePath().normalize())
                            ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
                    if (attrs.isRegularFile()) {
                        plan.files.add(file);
                        plan.total += zipOrOne(file);
                    } else {
                        // シンボリックリンク等（walkFileTree は既定でリンクを辿らない）。
                        // 無言の「取込 0 / スキップ 0 / 失敗 0」を避けるため、スキップとして数える。
                        plan.skipped++;
                        plan.total++;
                    }
                    return progress.isCancelled() ? FileVisitResult.TERMINATE : FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult visitFileFailed(Path file, IOException e) {
                    plan.failures.add(new Object[] { file, e });
                    log.warn("走査できませんでした（続行）: {}", file, e);
                    return FileVisitResult.CONTINUE;
                }

                @Override
                public FileVisitResult postVisitDirectory(Path dir, IOException e) {
                    if (e != null) {
                        plan.failures.add(new Object[] { dir, e });
                        log.warn("走査を完了できませんでした（続行）: {}", dir, e);
                    }
                    return FileVisitResult.CONTINUE;
                }
            });
        } catch (IOException e) {
            plan.failures.add(new Object[] { root, e }); // 起点そのものが読めない場合のみ
        }
    }

    /** 取り込みの並列数を決める設定。未設定・不正・{@code auto} は論理コア数（上限 {@link #AUTO_MAX_PARALLELISM}）。 */
    static final String KEY_PARALLELISM = "import.parallelism";
    static final int AUTO_MAX_PARALLELISM = 8;
    static final int MAX_PARALLELISM = 16;

    private com.vis.graphynext.settings.SettingsService settings;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setSettings(com.vis.graphynext.settings.SettingsService settings) {
        this.settings = settings;
    }

    /** 次の取り込みで使う並列数。取り込みの開始ごとに読むので、設定の変更は再起動なしで次の取り込みから効く。 */
    int resolveParallelism() {
        String v = null;
        if (settings != null) {
            try {
                v = settings.getAll().get(KEY_PARALLELISM);
            } catch (RuntimeException e) {
                log.debug("並列数の設定を読めませんでした（自動にします）", e);
            }
        }
        return parseParallelism(v, Runtime.getRuntime().availableProcessors());
    }

    static int parseParallelism(String value, int cores) {
        int auto = Math.max(1, Math.min(cores, AUTO_MAX_PARALLELISM));
        if (value == null || value.isBlank() || value.trim().equalsIgnoreCase("auto")) {
            return auto;
        }
        try {
            int n = Integer.parseInt(value.trim());
            return n < 1 ? auto : Math.min(n, MAX_PARALLELISM);
        } catch (NumberFormatException e) {
            return auto;
        }
    }

    /**
     * {@link #scan} した一覧を取り込む。ファイルの複製（読み書きだけの前半）は並列数ぶんのスレッドで同時に行い、
     * 索引への登録（後半）は 1 度に 1 件ずつ行う（同じ SOP の取り込みを重ねない・索引の書き込みを競合させない）。
     * 何を取り込み何を飛ばすかは直列のときと同じ。
     */
    public ImportResult importPlan(Plan plan, Progress progress) {
        Counter c = new Counter(progress);
        for (Object[] f : plan.failures) {
            c.fail((Path) f[0], (Exception) f[1]);
        }
        for (int i = 0; i < plan.skipped; i++) {
            c.skip();
        }
        int n = resolveParallelism();
        java.util.concurrent.ExecutorService pool = n > 1 ? java.util.concurrent.Executors.newFixedThreadPool(n, r -> {
            Thread th = new Thread(r, "path-import-worker");
            th.setDaemon(true);
            return th;
        }) : null;
        java.util.concurrent.Semaphore inFlight = new java.util.concurrent.Semaphore(n * 2);
        Object ingestLock = new Object();
        try {
            for (Path file : plan.files) {
                if (c.cancelled()) {
                    break;
                }
                if (pool == null || ZipDicomImporter.looksZip(file)) {
                    handle(file, c, ingestLock);
                    continue;
                }
                inFlight.acquireUninterruptibly();
                pool.execute(() -> {
                    try {
                        handle(file, c, ingestLock);
                    } catch (RuntimeException e) {
                        c.fail(file, e);
                    } finally {
                        inFlight.release();
                    }
                });
            }
        } finally {
            if (pool != null) {
                pool.shutdown();
                try {
                    pool.awaitTermination(Long.MAX_VALUE, java.util.concurrent.TimeUnit.NANOSECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        }
        log.info("インポート完了: 取込={} スキップ={} 失敗={} 検査日なしスタディ={}（並列数 {}）",
                c.imported, c.skipped, c.failed, c.studiesWithoutDate.size(), n);
        return new ImportResult(c.imported, c.skipped, c.failed, c.studiesWithoutDate.size(), c.errors,
                List.copyOf(c.studies), List.copyOf(c.series));
    }

    private void handle(Path file, Counter c, Object ingestLock) {
        if (c.cancelled()) {
            return;
        }
        if (ZipDicomImporter.looksZip(file)) {
            synchronized (ingestLock) {
                zip.importZip(file, new Sink(c));
            }
            return;
        }
        if (isDicomDir(file) || !looksDicom(file)) {
            c.skip();
            return;
        }
        Path staged = null;
        try {
            staged = storage.stageForImport(file); // ファイルの複製。並列で動く
            DicomInstance saved;
            synchronized (ingestLock) {
                Path tmp = staged;
                staged = null; // 以降の後始末は importStaged が行う
                saved = storage.importStaged(tmp);
            }
            c.imp();
            if (saved != null && saved.getStudyInstanceUid() != null) {
                c.addStudy(saved.getStudyInstanceUid(), isBlank(saved.getStudyDate()));
                c.addSeries(saved.getSeriesInstanceUid());
            }
        } catch (Exception e) {
            if (staged != null) {
                try {
                    Files.deleteIfExists(staged);
                } catch (IOException ignore) {
                    // ベストエフォート
                }
            }
            c.fail(file, e);
            log.debug("取り込み失敗: {}", file, e);
        }
    }

    /** ZIP なら中のファイル数、そうでなければ 1。読めない ZIP は 1（取り込みで失敗 1 件になる）。 */
    private static long zipOrOne(Path file) {
        return ZipDicomImporter.looksZip(file) ? Math.max(1, ZipDicomImporter.countEntries(file)) : 1;
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    /** DICOM Part-10 のマジック（先頭 128B のあと "DICM"）を確認。 */
    private static boolean looksDicom(Path file) {
        try (InputStream in = Files.newInputStream(file)) {
            byte[] head = in.readNBytes(132);
            if (head.length < 132) {
                return false;
            }
            return head[128] == 'D' && head[129] == 'I' && head[130] == 'C' && head[131] == 'M';
        } catch (IOException e) {
            return false;
        }
    }

    private static boolean isDicomDir(Path file) {
        return file.getFileName().toString().equalsIgnoreCase("DICOMDIR");
    }

    private final class Sink implements ZipDicomImporter.Sink {
        private final Counter c;

        Sink(Counter c) {
            this.c = c;
        }

        @Override
        public boolean cancelled() {
            return c.cancelled();
        }

        @Override
        public void imported(DicomInstance saved) {
            c.imp();
            if (saved != null && saved.getStudyInstanceUid() != null) {
                c.addStudy(saved.getStudyInstanceUid(), isBlank(saved.getStudyDate()));
                c.addSeries(saved.getSeriesInstanceUid());
            }
        }

        @Override
        public void skipped() {
            c.skip();
        }

        @Override
        public void failed(String what, Exception e) {
            c.failed(what, e);
        }
    }

    private static final class Counter {
        final Progress p;
        int imported;
        int skipped;
        int failed;
        /** StudyDate が空だったスタディの UID（件数を UI に返すため）。 */
        final Set<String> studiesWithoutDate = new LinkedHashSet<>();
        final Set<String> studies = new LinkedHashSet<>();
        final Set<String> series = new LinkedHashSet<>();
        final List<String> errors = new ArrayList<>();

        Counter(Progress p) {
            this.p = p;
        }

        boolean cancelled() {
            return p.isCancelled();
        }

        synchronized void imp() {
            p.imported = ++imported;
        }

        synchronized void skip() {
            p.skipped = ++skipped;
        }

        synchronized void addSeries(String uid) {
            if (uid != null) {
                series.add(uid);
            }
        }

        synchronized void addStudy(String uid, boolean noDate) {
            studies.add(uid);
            if (noDate) {
                studiesWithoutDate.add(uid);
            }
        }

        synchronized void failed(String what, Exception e) {
            p.failed = ++failed;
            if (errors.size() < MAX_ERRORS) {
                errors.add(what + ": " + e.getMessage());
            } else if (errors.size() == MAX_ERRORS) {
                errors.add("… 以降の失敗は省略 / further errors omitted");
            }
        }

        void fail(Path path, Exception e) {
            failed(path.toString(), e);
        }
    }
}
