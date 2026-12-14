/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.vis.graphynext.activity.ActiveWork;
import com.vis.graphynext.activity.BusyStudies;
import com.vis.graphynext.dicom.qr.QrStudyRow;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * レシピの実行（検査ごとに 取り寄せ → 枚数で到着確認 → 送信）。同時に 1 件。
 *
 * <p>中止は<b>次の検査の前</b>、送信中は<b>次の 1 枚の前</b>で止まる（C-MOVE 自体は途中で止められない）。
 * 送った分は戻せず、取り寄せた画像は手元の DB に残す。件数はすべて検査単位。
 */
@Service
@Profile("standalone")
public class RecipeRunService implements ActiveWork {

    private static final Logger log = LoggerFactory.getLogger(RecipeRunService.class);
    private static final long FINISHED_TTL_MS = 60 * 60 * 1000L;

    public enum State { QUEUED, RUNNING, DONE, INCOMPLETE, FAILED, CANCELLED }

    /** @param error 固定の符号（query-failed・retrieve-failed・connect-failed・send-failed・destination-missing…）。無ければ null */
    public record Status(String runId, State state, int total, int retrieved, int sent, int failed, String error) {
    }

    private static final class Run {
        final String id = UUID.randomUUID().toString();
        volatile State state = State.QUEUED;
        volatile int total;
        volatile int retrieved;
        volatile int sent;
        volatile int failed;
        volatile String error;
        volatile boolean cancelRequested;
        volatile long finishedAt;

        Status toStatus() {
            return new Status(id, state, total, retrieved, sent, failed, error);
        }
    }

    private final RecipeService recipes;
    private final RecipeIo io;
    private BusyStudies busy = new BusyStudies();
    private final Map<String, Run> runs = new ConcurrentHashMap<>();
    private final AtomicBoolean active = new AtomicBoolean();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "recipe-run");
        t.setDaemon(true);
        return t;
    });

    public RecipeRunService(RecipeService recipes, RecipeIo io) {
        this.recipes = recipes;
        this.io = io;
    }

    @Autowired
    void setBusyStudies(BusyStudies busy) {
        this.busy = busy;
    }

    /**
     * @param studyUids preview が返した検査のうち実行するもの（1〜{@value RecipeService#MAX_STUDIES} 件）
     * @throws RecipeService.RecipeException 400 invalid-request・not-in-preview／404／409 busy・destination-missing・too-many・no-studies／502
     */
    public Status start(String recipeId, List<String> studyUids) throws RecipeService.RecipeException {
        Set<String> wanted = studyUids == null ? Set.of() : new LinkedHashSet<>(studyUids);
        if (wanted.isEmpty() || wanted.size() > RecipeService.MAX_STUDIES
                || wanted.stream().anyMatch(s -> s == null || s.isBlank())) {
            throw new RecipeService.RecipeException(400, "invalid-request");
        }
        if (!active.compareAndSet(false, true)) {
            throw new RecipeService.RecipeException(409, "busy");
        }
        boolean started = false;
        try {
            RecipeService.Resolved res = recipes.resolve(recipeId);
            // 画面の確認のあとに検査が増減していても、確認していないものは実行しない
            List<QrStudyRow> chosen = res.rows().stream().filter(r -> wanted.contains(r.studyInstanceUid())).toList();
            if (chosen.size() != wanted.size()) {
                throw new RecipeService.RecipeException(400, "not-in-preview");
            }
            purgeOld();
            Run run = new Run();
            run.total = chosen.size();
            runs.put(run.id, run);
            BusyStudies.Hold hold = busy.hold(wanted);
            worker.submit(() -> {
                try (hold) {
                    execute(run, res, chosen);
                } finally {
                    active.set(false);
                }
            });
            started = true;
            return run.toStatus();
        } finally {
            if (!started) {
                active.set(false);
            }
        }
    }

    public Status get(String runId) {
        Run r = runs.get(runId);
        return r == null ? null : r.toStatus();
    }

    /** 中止を求める（冪等）。 */
    public Status cancel(String runId) {
        Run r = runs.get(runId);
        if (r == null) {
            return null;
        }
        r.cancelRequested = true;
        return r.toStatus();
    }

    private void execute(Run run, RecipeService.Resolved res, List<QrStudyRow> chosen) {
        String firstError = null;
        boolean connectLost = false;
        try {
            run.state = State.RUNNING;
            for (QrStudyRow row : chosen) {
                if (run.cancelRequested) {
                    break;
                }
                String uid = row.studyInstanceUid();
                try {
                    io.retrieve(res.source(), uid, row.numberOfStudyRelatedInstances());
                } catch (IOException e) {
                    run.failed++;
                    firstError = firstError == null ? "retrieve-failed" : firstError;
                    log.warn("レシピ: 取り寄せに失敗 ({})", e.getMessage());
                    continue;
                }
                run.retrieved++;
                if (run.cancelRequested) {
                    break;
                }
                RecipeIo.SendResult s = io.send(res.dest(), uid, () -> run.cancelRequested);
                if (s.cancelled()) {
                    break;
                }
                if (s.ok()) {
                    run.sent++;
                    continue;
                }
                run.failed++;
                if ("connect-failed".equals(s.error())) {
                    firstError = firstError == null ? "connect-failed" : firstError;
                    connectLost = true;
                    break; // 送り先に届かない。残りも同じなので、続けて待たない
                }
                firstError = firstError == null ? "send-failed" : firstError;
            }
            if (run.cancelRequested) {
                run.state = State.CANCELLED;
            } else if (run.failed == 0 && run.sent == run.total) {
                run.state = State.DONE;
            } else {
                run.error = firstError;
                run.state = run.sent > 0 ? State.INCOMPLETE : State.FAILED;
            }
            if (connectLost) {
                run.error = "connect-failed";
            }
        } catch (RuntimeException e) {
            log.warn("[recipe] run {} failed", run.id, e);
            run.error = "internal";
            run.state = State.FAILED;
        } finally {
            run.finishedAt = System.currentTimeMillis();
        }
    }

    private void purgeOld() {
        long now = System.currentTimeMillis();
        for (Run r : runs.values()) {
            if (r.finishedAt > 0 && now - r.finishedAt > FINISHED_TTL_MS) {
                runs.remove(r.id);
            }
        }
    }

    @Override
    public String kind() {
        return "recipeRun";
    }

    @Override
    public int activeCount() {
        return (int) runs.values().stream().filter(r -> r.state == State.QUEUED || r.state == State.RUNNING).count();
    }

    @Override
    public void cancelAll() {
        runs.keySet().forEach(this::cancel);
    }
}
