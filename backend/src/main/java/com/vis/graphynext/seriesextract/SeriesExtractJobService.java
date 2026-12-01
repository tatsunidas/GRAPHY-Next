/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.seriesextract;

import com.vis.graphynext.activity.ActiveWork;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * シリーズ探索（検証）とフォルダコピーをジョブとして回し、進捗の問い合わせと中止ができるようにする
 * （{@code ExportJobService} と同じ形）。並行して回すのは 1 ジョブだけ。
 */
@Service
public class SeriesExtractJobService implements ActiveWork {

    /** この処理が読んでいる検査（一括の削除・移動と、自動削除から守る）。手で組み立てた場合は自前の入れ物。 */
    private com.vis.graphynext.activity.BusyStudies busy = new com.vis.graphynext.activity.BusyStudies();

    @org.springframework.beans.factory.annotation.Autowired
    void setBusyStudies(com.vis.graphynext.activity.BusyStudies busy) {
        this.busy = busy;
    }

    private static final Logger log = LoggerFactory.getLogger(SeriesExtractJobService.class);

    private static final long FINISHED_TTL_MS = 60 * 60 * 1000L;

    public enum State { QUEUED, RUNNING, DONE, FAILED, CANCELLED }

    public enum Kind { VERIFY, COPY }

    /**
     * @param total  進捗の分母（数え終わるまで −1）。
     * @param verify DONE のとき。VERIFY は一致一覧、COPY は同じ一覧。
     * @param copy   COPY が DONE のとき。
     */
    public record Status(String jobId, Kind kind, State state, long total, long processed,
                         SeriesExtractService.VerifyResult verify, SeriesExtractService.CopyResult copy,
                         String error) {
    }

    private static final class Job implements SeriesExtractService.Progress {
        final String id = UUID.randomUUID().toString();
        final Kind kind;
        volatile State state = State.QUEUED;
        volatile long total = -1;
        volatile long processed;
        volatile boolean cancelRequested;
        volatile SeriesExtractService.VerifyResult verify;
        /** 検証ジョブの条件（データシートの列名と、結果を使うコピーで要る）。 */
        volatile List<SearchCondition> conditions = List.of();
        volatile SeriesExtractService.CopyResult copy;
        volatile String error;
        volatile long finishedAt;

        Job(Kind kind) {
            this.kind = kind;
        }

        @Override
        public void total(int n) {
            this.total = n;
        }

        @Override
        public void advance(int p) {
            this.processed = p;
        }

        @Override
        public boolean cancelled() {
            return cancelRequested;
        }

        Status toStatus() {
            return new Status(id, kind, state, total, processed, verify, copy, error);
        }
    }

    private final SeriesExtractService service;
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "series-extract");
        t.setDaemon(true);
        return t;
    });

    public SeriesExtractJobService(SeriesExtractService service) {
        this.service = service;
    }

    /** 検証ジョブの結果が無い・まだ終わっていない・期限切れのとき。呼び出し側は 410 にして再検証を促す。 */
    public static class StaleJobException extends RuntimeException {
        public StaleJobException() {
            super("検証の結果が見つかりません（期限切れ、または検証が終わっていません）。もう一度検証してください。");
        }
    }

    private Job doneVerify(String verifyJobId) {
        Job j = verifyJobId == null ? null : jobs.get(verifyJobId);
        if (j == null || j.kind != Kind.VERIFY || j.state != State.DONE || j.verify == null) {
            throw new StaleJobException();
        }
        return j;
    }

    /** 検証済みの一覧（再探索せずに使う）。 */
    public SeriesExtractService.VerifyResult verified(String verifyJobId) {
        return doneVerify(verifyJobId).verify;
    }

    /** 検証済みの一覧からデータシート CSV を作る（再探索しない）。 */
    public String datasheet(String verifyJobId) {
        Job j = doneVerify(verifyJobId);
        return SeriesExtractService.datasheetCsv(j.verify.matched(), j.conditions);
    }

    /** 検証ジョブの結果をそのままコピーする（プレビューで見た一覧と同じものが出る）。 */
    public Status submitCopyVerified(String verifyJobId, String destination, boolean sequentialRename) {
        Job src = doneVerify(verifyJobId);
        Job job = new Job(Kind.COPY);
        return enqueue(job, src.verify.matched().stream().map(SeriesExtractService.SeriesMatch::studyUid).toList(),
                () -> job.copy = service.copyMatches(src.verify, src.conditions, destination, sequentialRename, job));
    }

    public Status submitVerify(List<String> studyUids, List<SearchCondition> conditions, List<String> planes) {
        Job job = new Job(Kind.VERIFY);
        job.conditions = conditions == null ? List.of() : List.copyOf(conditions);
        return enqueue(job, studyUids, () -> job.verify = service.verify(studyUids, conditions, planes, job));
    }

    public Status submitCopy(List<String> studyUids, List<SearchCondition> conditions, List<String> planes,
                             String destination, boolean sequentialRename) {
        Job job = new Job(Kind.COPY);
        return enqueue(job, studyUids, () -> {
            SeriesExtractService.CopyResult r = service.copyToFolder(
                    studyUids, conditions, planes, destination, sequentialRename, job);
            job.copy = r;
        });
    }

    private interface Body {
        void run() throws Exception;
    }

    private Status enqueue(Job job, List<String> studyUids, Body body) {
        purgeOldJobs();
        jobs.put(job.id, job);
        com.vis.graphynext.activity.BusyStudies.Hold hold = busy.hold(studyUids);
        worker.submit(() -> {
            try (hold) {
                if (job.cancelRequested) {
                    job.state = State.CANCELLED;
                    return;
                }
                job.state = State.RUNNING;
                body.run();
                job.state = State.DONE;
            } catch (SeriesExtractService.CancelledException e) {
                job.state = State.CANCELLED;
            } catch (Exception e) {
                log.warn("[series-extract] job {} failed", job.id, e);
                job.error = e.getMessage() != null ? e.getMessage() : e.toString();
                job.state = State.FAILED;
            } finally {
                job.finishedAt = System.currentTimeMillis();
            }
        });
        return job.toStatus();
    }

    public Status get(String jobId) {
        Job job = jobs.get(jobId);
        return job == null ? null : job.toStatus();
    }

    /** 中止を求める（冪等）。コピー済みの分は戻さない（取り込みの中止と同じ方針）。 */
    public Status cancel(String jobId) {
        Job job = jobs.get(jobId);
        if (job == null) {
            return null;
        }
        job.cancelRequested = true;
        return job.toStatus();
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
        return "seriesExtract";
    }

    @Override
    public int activeCount() {
        return (int) jobs.values().stream()
                .filter(j -> j.state == State.QUEUED
                        || j.state == State.RUNNING)
                .count();
    }

    @Override
    public void cancelAll() {
        jobs.keySet().forEach(this::cancel);
    }
}
