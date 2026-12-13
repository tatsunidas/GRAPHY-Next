/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.activity.ActiveWork;
import com.vis.graphynext.activity.BusyStudies;
import com.vis.graphynext.dicom.store.DbFolderGuard;

import org.dcm4che3.data.Tag;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * 匿名化した検査をフォルダ（または ZIP）へ書き出すジョブ（standalone だけ。進捗の問い合わせと中止ができる）。
 * 出力は {@code <出力先>/anonymized_<日時>/}（ZIP なら {@code .zip}）で、中身は同期の {@code /copy} と同じ配置。
 *
 * <p>🔴 匿名化できなかった画像が 1 枚でもあれば、出力は全部消して FAILED にする（欠けた出力を渡さない）。
 * 中止・失敗では書きかけを消す。並行して回すのは 1 ジョブだけ。
 */
@Service
@Profile("standalone")
public class AnonymizeFolderJobService implements ActiveWork {

    private static final Logger log = LoggerFactory.getLogger(AnonymizeFolderJobService.class);
    private static final long FINISHED_TTL_MS = 60 * 60 * 1000L;
    private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss");

    public enum State { QUEUED, RUNNING, DONE, FAILED, CANCELLED }

    /** {@link com.vis.graphynext.export.ExportJobService.Status} と同じ項目。total・processed は画像枚数、skipped は文書として除いた件数。 */
    public record Status(String jobId, State state, long total, long processed, long skipped, String outputPath,
                         String error) {
    }

    private static final class Job {
        final String id = UUID.randomUUID().toString();
        final AtomicBoolean cancelled = new AtomicBoolean();
        final AtomicLong processed = new AtomicLong();
        volatile long total = -1;
        volatile long skipped;
        volatile State state = State.QUEUED;
        volatile String outputPath;
        volatile String error;
        volatile long finishedAt;
        volatile Future<?> future;

        Status toStatus() {
            return new Status(id, state, total, processed.get(), skipped, outputPath, error);
        }
    }

    private final AnonymizeService service;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "anonymize-folder");
        t.setDaemon(true);
        return t;
    });
    private BusyStudies busy = new BusyStudies();
    private DbFolderGuard guard;

    public AnonymizeFolderJobService(AnonymizeService service) {
        this.service = service;
    }

    @Autowired
    void setBusyStudies(BusyStudies busy) {
        this.busy = busy;
    }

    @Autowired
    void setDbFolderGuard(DbFolderGuard guard) {
        this.guard = guard;
    }

    /**
     * @param total 画像として数えた件数の見込み
     * @throws IllegalArgumentException 出力先が既存のフォルダでない・DB フォルダの中のとき（呼び出し側は 400 にする）
     */
    public Status submit(List<String> studyUids, AnonymizeConfig cfg, boolean zip, String destination, long total) {
        Path dest;
        try {
            dest = destination == null || destination.isBlank() ? null : Paths.get(destination).toAbsolutePath().normalize();
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("出力先が不正です");
        }
        if (dest == null || !Files.isDirectory(dest)) {
            throw new IllegalArgumentException("出力先のフォルダが見つかりません");
        }
        if (guard != null) {
            guard.requireOutside(dest);
        }
        purgeOldJobs();
        Job job = new Job();
        job.total = total;
        jobs.put(job.id, job);
        List<String> uids = List.copyOf(studyUids);
        BusyStudies.Hold hold = busy.hold(uids);
        job.future = worker.submit(() -> {
            try (hold) {
                run(job, uids, cfg, zip, dest);
            }
        });
        return job.toStatus();
    }

    public Status get(String jobId) {
        Job job = jobs.get(jobId);
        return job == null ? null : job.toStatus();
    }

    /** 中止を求める（冪等）。 */
    public Status cancel(String jobId) {
        Job job = jobs.get(jobId);
        if (job == null) {
            return null;
        }
        job.cancelled.set(true);
        Future<?> f = job.future;
        if (f != null && job.state == State.RUNNING) {
            f.cancel(true);
        }
        return job.toStatus();
    }

    private void run(Job job, List<String> uids, AnonymizeConfig cfg, boolean zip, Path dest) {
        Path out = null;
        try {
            if (job.cancelled.get()) {
                job.state = State.CANCELLED;
                return;
            }
            job.state = State.RUNNING;
            out = uniqueIn(dest, "anonymized_" + LocalDateTime.now().format(STAMP), zip ? ".zip" : "");
            AnonymizeService.Result r;
            if (zip) {
                try (OutputStream fo = Files.newOutputStream(out); ZipOutputStream zos = new ZipOutputStream(fo)) {
                    r = service.anonymizeStudies(uids, cfg, false, (ds, tsuid) -> {
                        zos.putNextEntry(new ZipEntry(entryName(ds)));
                        AnonymizeService.writeDicom(ds, tsuid, zos);
                        zos.closeEntry();
                        job.processed.incrementAndGet();
                    });
                }
            } else {
                Path root = Files.createDirectories(out);
                r = service.anonymizeStudies(uids, cfg, false, (ds, tsuid) -> {
                    Path f = root.resolve(entryName(ds));
                    Files.createDirectories(f.getParent());
                    try (OutputStream fo = Files.newOutputStream(f)) {
                        AnonymizeService.writeDicom(ds, tsuid, fo);
                    }
                    job.processed.incrementAndGet();
                });
            }
            if (job.cancelled.get()) {
                removeQuietly(out);
                job.state = State.CANCELLED;
                return;
            }
            job.skipped = r.skippedDocuments();
            if (!r.errors().isEmpty()) {
                removeQuietly(out);
                job.error = "匿名化できなかった画像が " + r.errors().size() + " 枚あるため、出力は作りませんでした";
                job.state = State.FAILED;
                return;
            }
            if (r.instances() == 0 && r.skippedDocuments() > 0) {
                removeQuietly(out);
                job.error = AnonymizeController.ONLY_DOCUMENTS;
                job.state = State.FAILED;
                return;
            }
            job.total = r.instances();
            job.outputPath = out.toString();
            job.state = State.DONE;
        } catch (CancellationException e) {
            removeQuietly(out);
            job.state = State.CANCELLED;
        } catch (Exception e) {
            log.warn("[anonymize-folder] job {} failed", job.id, e);
            removeQuietly(out);
            if (job.cancelled.get()) {
                job.state = State.CANCELLED;
            } else {
                job.error = e.getMessage() != null ? e.getMessage() : e.toString();
                job.state = State.FAILED;
            }
        } finally {
            Thread.interrupted(); // 中止で付いた割り込みを、次のジョブへ持ち越さない
            job.finishedAt = System.currentTimeMillis();
        }
    }

    private static String entryName(org.dcm4che3.data.Attributes ds) {
        return ds.getString(Tag.StudyInstanceUID) + "/" + ds.getString(Tag.SeriesInstanceUID) + "/"
                + ds.getString(Tag.SOPInstanceUID) + ".dcm";
    }

    /** 上書きしない名前（既にあれば {@code 名前 (2)}）。 */
    static Path uniqueIn(Path dir, String name, String ext) {
        Path p = dir.resolve(name + ext);
        for (int i = 2; Files.exists(p) && i < 10000; i++) {
            p = dir.resolve(name + " (" + i + ")" + ext);
        }
        return p;
    }

    private static void removeQuietly(Path p) {
        if (p == null || !Files.exists(p)) {
            return;
        }
        try (Stream<Path> s = Files.walk(p)) {
            s.sorted(Comparator.reverseOrder()).forEach(x -> {
                try {
                    Files.deleteIfExists(x);
                } catch (IOException ignore) {
                    // ベストエフォート
                }
            });
        } catch (IOException ignore) {
            // ベストエフォート
        }
    }

    private void purgeOldJobs() {
        long now = System.currentTimeMillis();
        for (Job j : jobs.values()) {
            if (j.finishedAt > 0 && now - j.finishedAt > FINISHED_TTL_MS) {
                jobs.remove(j.id);
            }
        }
    }

    @Override
    public String kind() {
        return "anonymizeFolderRun";
    }

    @Override
    public int activeCount() {
        return (int) jobs.values().stream()
                .filter(j -> j.state == State.QUEUED || j.state == State.RUNNING)
                .count();
    }

    @Override
    public void cancelAll() {
        jobs.keySet().forEach(this::cancel);
    }
}
