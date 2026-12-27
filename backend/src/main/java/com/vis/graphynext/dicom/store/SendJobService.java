/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import com.vis.graphynext.activity.ActiveWork;
import com.vis.graphynext.activity.BusyStudies;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * DICOM Send（C-STORE）を、進み具合の見える・止められるジョブとして走らせる（standalone のみ）。
 * 同期の {@code POST /api/dicom/send} は別に残る。
 *
 * <p>中止は<b>次の 1 枚の前</b>で止まる。送信中の 1 枚は最後まで送り、送り終えた分は取り消せない。
 */
@Service
@Profile("standalone")
public class SendJobService implements ActiveWork {

    private static final Logger log = LoggerFactory.getLogger(SendJobService.class);
    private static final long FINISHED_TTL_MS = 60 * 60 * 1000L;
    /** 状態に載せる失敗の文面の上限（相手の返した文面を含むので、多くは持たない）。 */
    static final int MAX_MESSAGES = 20;

    public enum State { QUEUED, RUNNING, DONE, FAILED, CANCELLED }

    /**
     * @param total 送る対象の総数（解決するまで −1）。@param sent 送れた数。@param failed 失敗した数。
     * @param error 失敗の符号（{@code connect-failed}・{@code nothing-sent}・{@code internal}）。無ければ null
     */
    public record Status(String jobId, State state, int total, int sent, int failed, boolean connectFailed,
                         String error, List<String> messages, String commitmentTransactionUid) {
    }

    private static final class Job implements DicomStoreScu.SendListener {
        final String id = UUID.randomUUID().toString();
        volatile State state = State.QUEUED;
        volatile String commitmentTransactionUid;
        volatile int total = -1;
        volatile int sent;
        volatile int failed;
        volatile boolean connectFailed;
        volatile boolean cancelRequested;
        volatile String error;
        volatile List<String> messages = List.of();
        volatile long finishedAt;

        @Override
        public void onTotal(int n) {
            total = n;
        }

        @Override
        public void onProgress(int s, int f) {
            sent = s;
            failed = f;
        }

        @Override
        public void onConnectFailed() {
            connectFailed = true;
        }

        @Override
        public boolean cancelled() {
            return cancelRequested;
        }

        Status toStatus() {
            return new Status(id, state, total, sent, failed, connectFailed, error, messages, commitmentTransactionUid);
        }
    }

    private final DicomSendService send;
    private BusyStudies busy = new BusyStudies();
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "dicom-send");
        t.setDaemon(true);
        return t;
    });

    public SendJobService(DicomSendService send) {
        this.send = send;
    }

    @org.springframework.beans.factory.annotation.Autowired
    void setBusyStudies(BusyStudies busy) {
        this.busy = busy;
    }

    public Status submit(List<DicomSendService.Selection> selections, String host, int port, String calledAet,
                         String callingAet, boolean tls, DicomSendService.Options options) {
        purgeOldJobs();
        Job job = new Job();
        jobs.put(job.id, job);
        List<DicomSendService.Selection> copy = List.copyOf(selections);
        BusyStudies.Hold hold = busy.hold(copy.stream().map(DicomSendService.Selection::studyUid).toList());
        worker.submit(() -> {
            try (hold) {
                run(job, copy, host, port, calledAet, callingAet, tls, options);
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
        job.cancelRequested = true;
        return job.toStatus();
    }

    private void run(Job job, List<DicomSendService.Selection> selections, String host, int port, String calledAet,
                     String callingAet, boolean tls, DicomSendService.Options options) {
        try {
            if (job.cancelRequested) {
                job.state = State.CANCELLED;
                return;
            }
            job.state = State.RUNNING;
            DicomSendService.SendSummary r = send.send(selections, host, port, calledAet, callingAet, tls, options, job);
            job.sent = r.sent();
            job.commitmentTransactionUid = r.commitmentTransactionUid();
            job.failed = r.failed();
            job.total = r.total();
            job.messages = r.messages().size() <= MAX_MESSAGES ? r.messages() : r.messages().subList(0, MAX_MESSAGES);
            if (job.connectFailed) {
                job.error = "connect-failed";
                job.state = State.FAILED;
            } else if (job.cancelRequested && r.sent() + r.failed() < r.total()) {
                job.state = State.CANCELLED;
            } else if (r.sent() == 0) {
                job.error = "nothing-sent";
                job.state = State.FAILED;
            } else {
                job.state = State.DONE;
            }
        } catch (Exception e) {
            log.warn("[send] job {} failed", job.id, e);
            job.error = "internal";
            job.state = State.FAILED;
        } finally {
            job.finishedAt = System.currentTimeMillis();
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
        return "sendRun";
    }

    @Override
    public int activeCount() {
        return (int) jobs.values().stream().filter(j -> j.state == State.QUEUED || j.state == State.RUNNING).count();
    }

    @Override
    public void cancelAll() {
        jobs.keySet().forEach(this::cancel);
    }
}
