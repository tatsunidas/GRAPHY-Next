/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.bulk;

import com.vis.graphynext.activity.ActiveWork;
import com.vis.graphynext.dbadmin.DbAdminService;
import com.vis.graphynext.dbadmin.retention.InUseRegistry;
import com.vis.graphynext.dbadmin.retention.ProtectionReason;
import com.vis.graphynext.dbadmin.retention.RetentionProtections;
import com.vis.graphynext.dbadmin.retention.RetentionService;
import com.vis.graphynext.dbadmin.retention.StudyRetentionHoldRepository;
import com.vis.graphynext.dbadmin.retention.StudyStat;
import com.vis.graphynext.dbtransfer.DbTransferService;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.prefetch.StudyFetchLocks;
import com.vis.graphynext.settings.SettingsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.stream.Collectors;

/**
 * 複数の検査の一括操作（削除・移動・コピー）。事前チェックで対象と保護の理由を見せ、その事前チェックを指定して実行する。
 *
 * <ul>
 *   <li>対象は事前チェックの検査に固定する（確認した数より多く処理しない）。</li>
 *   <li>削除と移動は、ロック中・ビューアで開いている・実行中の処理が読んでいる検査を<b>必ず</b>除く。直前にもう一度確かめる。</li>
 *   <li>ほかの記録（ROI・レポートなど）は、利用者が選んだ理由の検査を除く。確認のあとに新しい理由が付いた検査と、
 *       画像が増えた検査も処理しない。</li>
 *   <li>コピーは元が残るので、何も除かない。</li>
 * </ul>
 *
 * <p>同時に走るのは 1 件だけ。
 */
@Service
@Profile("standalone")
public class BulkOperationService implements ActiveWork {

    /** この処理が読んでいる検査（一括の削除・移動と、自動削除から守る）。手で組み立てた場合は自前の入れ物。 */
    private com.vis.graphynext.activity.BusyStudies busy = new com.vis.graphynext.activity.BusyStudies();

    @org.springframework.beans.factory.annotation.Autowired
    void setBusyStudies(com.vis.graphynext.activity.BusyStudies busy) {
        this.busy = busy;
    }

    private static final Logger log = LoggerFactory.getLogger(BulkOperationService.class);
    private static final long FINISHED_TTL_MS = 60 * 60 * 1000L;
    private static final int MAX_PREVIEWS = 16;
    /** 利用者の選択によらず、削除・移動から除く理由。 */
    private static final List<ProtectionReason> FORCED_REASONS =
            List.of(ProtectionReason.LOCK, ProtectionReason.IN_USE, ProtectionReason.BUSY);
    private static final Set<String> FORCED = FORCED_REASONS.stream().map(ProtectionReason::key)
            .collect(Collectors.toUnmodifiableSet());

    public enum Operation { delete, move, copy }

    public enum State { QUEUED, RUNNING, DONE, FAILED, CANCELLED }

    public record Item(String studyUid, String patientId, String patientName, String studyDate, String modality,
                       long instances, long sizeBytes, List<String> reasons) {
    }

    /** {@code deleteFiles} は設定「削除時にディスク上の DICOM ファイルも削除」。 */
    public record Preview(String previewId, Operation operation, List<Item> items, boolean deleteFiles,
                          boolean cacheMode) {
    }

    /** 検査ごとの結果。{@code files} は消せずに残った画像の数（無ければ 0）。 */
    public record Outcome(String studyUid, String reason, int files, String message) {
    }

    /** {@code phase} は {@code deleting}（削除は検査の数、移動の後始末は画像の数）/ {@code copying} / {@code verifying}。 */
    public record Status(String jobId, Operation operation, State state, String phase, long total, long processed,
                         int targetStudies, int doneStudies, List<Outcome> skipped, List<Outcome> failed,
                         List<Outcome> copiedOnly, String error) {
    }

    private static final class Job {
        final String id = UUID.randomUUID().toString();
        final Operation operation;
        volatile State state = State.QUEUED;
        volatile String phase = "";
        volatile long total;
        volatile long processed;
        volatile int targetStudies;
        volatile int doneStudies;
        volatile boolean cancelRequested;
        volatile String error;
        volatile long finishedAt;
        final List<Outcome> skipped = new CopyOnWriteArrayList<>();
        final List<Outcome> failed = new CopyOnWriteArrayList<>();
        final List<Outcome> copiedOnly = new CopyOnWriteArrayList<>();

        Job(Operation operation) {
            this.operation = operation;
        }

        boolean active() {
            return state == State.QUEUED || state == State.RUNNING;
        }

        Status toStatus() {
            // state を先に読む（終わったと読めたなら、結果の一覧は出そろっている）
            State s = state;
            return new Status(id, operation, s, phase, total, processed, targetStudies, doneStudies,
                    List.copyOf(skipped), List.copyOf(failed), List.copyOf(copiedOnly), error);
        }
    }

    private final RetentionService retention;
    private final RetentionProtections protections;
    private final StudyRetentionHoldRepository holds;
    private final InUseRegistry inUse;
    private final DicomInstanceRepository instances;
    private final DbAdminService dbAdmin;
    private final DbTransferService transfer;
    private final SettingsService settings;
    private final StorageLayout layout;

    private final Map<String, Preview> previews = new LinkedHashMap<>();
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "db-bulk");
        t.setDaemon(true);
        return t;
    });

    public BulkOperationService(RetentionService retention, RetentionProtections protections,
                                StudyRetentionHoldRepository holds, InUseRegistry inUse,
                                DicomInstanceRepository instances, DbAdminService dbAdmin,
                                DbTransferService transfer, SettingsService settings, StorageLayout layout) {
        this.retention = retention;
        this.protections = protections;
        this.holds = holds;
        this.inUse = inUse;
        this.instances = instances;
        this.dbAdmin = dbAdmin;
        this.transfer = transfer;
        this.settings = settings;
        this.layout = layout;
    }

    /** 何も変えない。対象の検査と、削除・移動なら保護の理由を返す。 */
    public Preview preflight(Operation operation, List<String> studyUids) {
        if (operation == null) {
            throw new IllegalArgumentException("bad-operation");
        }
        if (studyUids == null || studyUids.isEmpty()) {
            throw new IllegalArgumentException("no-studies");
        }
        Set<String> wanted = new LinkedHashSet<>(studyUids);
        Map<String, StudyStat> stats = statsOf(wanted);
        for (String uid : wanted) {
            if (!stats.containsKey(uid)) {
                throw new IllegalArgumentException("study-not-found: " + uid);
            }
        }
        Map<String, Set<String>> reasons = operation == Operation.copy ? Map.of() : reasonsOf(stats.values());
        List<Item> items = wanted.stream().map(uid -> {
            StudyStat s = stats.get(uid);
            return new Item(uid, s.patientId(), s.patientName(), s.studyDate(), s.modality(), s.instances(),
                    s.sizeBytes(), List.copyOf(reasons.getOrDefault(uid, Set.of())));
        }).toList();
        Preview p = new Preview(UUID.randomUUID().toString(), operation, items,
                !"false".equals(settings.getAll().get("data.deleteFilesOnDisk")), layout.cacheMode());
        synchronized (previews) {
            previews.put(p.previewId(), p);
            while (previews.size() > MAX_PREVIEWS) {
                previews.remove(previews.keySet().iterator().next());
            }
        }
        return p;
    }

    /** 事前チェックの操作の種類（実行の要求の検査に使う）。無ければ null。 */
    public Operation operationOf(String previewId) {
        synchronized (previews) {
            Preview p = previewId == null ? null : previews.get(previewId);
            return p == null ? null : p.operation();
        }
    }

    /**
     * 事前チェックを指定して実行する。事前チェックは 1 回だけ使える。
     *
     * @throws IllegalStateException    別の一括操作が実行中（{@code busy}）
     * @throws IllegalArgumentException 事前チェックが無い（{@code preview-expired}）・移し先が無い
     */
    public synchronized Status start(String previewId, Collection<String> excludeReasons, String targetFolder) {
        if (jobs.values().stream().anyMatch(Job::active)) {
            throw new IllegalStateException("busy");
        }
        Preview p;
        synchronized (previews) {
            p = previewId == null ? null : previews.get(previewId);
            if (p == null) {
                throw new IllegalArgumentException("preview-expired");
            }
            if (p.operation() != Operation.delete && (targetFolder == null || targetFolder.isBlank())) {
                throw new IllegalArgumentException("target-missing");
            }
            previews.remove(previewId);
        }
        purgeOldJobs();
        Job job = new Job(p.operation());
        jobs.put(job.id, job);
        Set<String> excluded = excludeReasons == null ? Set.of() : Set.copyOf(excludeReasons);
        Preview preview = p;
        worker.submit(() -> run(job, preview, excluded, targetFolder));
        return job.toStatus();
    }

    public Status get(String jobId) {
        Job job = jobs.get(jobId);
        return job == null ? null : job.toStatus();
    }

    /** 中止を求める（冪等）。削除は検査の区切りで止まる。移動・コピーは、荷物が確定する前だけ止まる。 */
    public Status cancel(String jobId) {
        Job job = jobs.get(jobId);
        if (job == null) {
            return null;
        }
        job.cancelRequested = true;
        return job.toStatus();
    }

    private void run(Job job, Preview preview, Set<String> excluded, String targetFolder) {
        State end = State.FAILED;
        try {
            job.state = State.RUNNING;
            List<Item> targets = selectTargets(job, preview, excluded);
            job.targetStudies = targets.size();
            end = job.operation == Operation.delete
                    ? runDelete(job, targets)
                    : runTransfer(job, targets, targetFolder);
        } catch (DbTransferService.CancelledException e) {
            end = State.CANCELLED;
        } catch (Exception e) {
            log.warn("[db-bulk] job {} failed", job.id, e);
            job.error = e.getMessage() != null ? e.getMessage() : e.toString();
        } finally {
            job.finishedAt = System.currentTimeMillis();
            job.state = end;
            log.info("[db-bulk] {} {}: targets={} done={} skipped={} failed={} copiedOnly={}", job.operation, end,
                    job.targetStudies, job.doneStudies, job.skipped.size(), job.failed.size(), job.copiedOnly.size());
        }
    }

    /** 事前チェックの検査のうち、今もう一度確かめて処理してよいもの。除いたものは理由を記録する。 */
    private List<Item> selectTargets(Job job, Preview preview, Set<String> excluded) {
        Set<String> wanted = preview.items().stream().map(Item::studyUid)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        Map<String, StudyStat> now = statsOf(wanted);
        boolean copy = preview.operation() == Operation.copy;
        Map<String, Set<String>> reasons = copy ? Map.of() : reasonsOf(now.values());
        List<Item> out = new ArrayList<>();
        for (Item item : preview.items()) {
            String uid = item.studyUid();
            StudyStat s = now.get(uid);
            Set<String> current = reasons.getOrDefault(uid, Set.of());
            String skip = null;
            if (s == null) {
                skip = "gone";
            } else if (!copy && forcedIn(current) != null) {
                skip = forcedIn(current);
            } else if (!copy && current.stream().anyMatch(excluded::contains)) {
                skip = "excluded";
            } else if (!copy && current.stream().anyMatch(r -> !FORCED.contains(r) && !item.reasons().contains(r))) {
                skip = "changed";
            } else if (s.instances() > item.instances()) {
                skip = "grew";
            }
            if (skip == null) {
                out.add(item);
            } else {
                job.skipped.add(new Outcome(uid, skip, 0, null));
            }
        }
        return out;
    }

    /** 必ず除く理由が含まれていれば、その 1 つ（ロック・使用中・処理中の順）。 */
    private static String forcedIn(Set<String> reasons) {
        return FORCED_REASONS.stream().map(ProtectionReason::key).filter(reasons::contains).findFirst().orElse(null);
    }

    /** いま、削除・移動してはいけない理由。よければ null。 */
    private String guardedBy(String studyUid) {
        if (holds.existsById(studyUid)) {
            return ProtectionReason.LOCK.key();
        }
        if (inUse.isInUse(studyUid)) {
            return ProtectionReason.IN_USE.key();
        }
        return busy.isBusy(studyUid) ? ProtectionReason.BUSY.key() : null;
    }

    /** 直前の確かめ。処理してはいけなくなった理由。よければ null。 */
    private String lastCheck(Item item) {
        String guard = guardedBy(item.studyUid());
        if (guard != null) {
            return guard;
        }
        long count = instances.countByStudyInstanceUid(item.studyUid());
        if (count == 0) {
            return "gone";
        }
        return count > item.instances() ? "grew" : null;
    }

    private State runDelete(Job job, List<Item> targets) {
        job.phase = "deleting";
        job.total = targets.size();
        for (int i = 0; i < targets.size(); i++) {
            Item item = targets.get(i);
            if (job.cancelRequested) {
                targets.subList(i, targets.size())
                        .forEach(t -> job.skipped.add(new Outcome(t.studyUid(), "cancelled", 0, null)));
                return State.CANCELLED;
            }
            try {
                // 事前取得が同じ検査を取っている最中に消さない
                StudyFetchLocks.withLock(item.studyUid(), () -> {
                    String skip = lastCheck(item);
                    if (skip != null) {
                        job.skipped.add(new Outcome(item.studyUid(), skip, 0, null));
                        return null;
                    }
                    DbAdminService.RetentionDeleteResult r = dbAdmin.deleteStudyKeepingFailed(item.studyUid());
                    if (r.failed() > 0) {
                        job.failed.add(new Outcome(item.studyUid(), "files-not-deleted", r.failed(), null));
                    } else {
                        job.doneStudies++;
                    }
                    return null;
                });
            } catch (RuntimeException e) {
                log.warn("[db-bulk] 検査を削除できない: {}", item.studyUid(), e);
                job.failed.add(new Outcome(item.studyUid(), "error", 0, String.valueOf(e.getMessage())));
            }
            job.processed = i + 1;
        }
        return State.DONE;
    }

    private State runTransfer(Job job, List<Item> targets, String targetFolder) throws java.io.IOException {
        if (targets.isEmpty()) {
            return State.DONE;
        }
        Map<String, Item> byUid = targets.stream().collect(Collectors.toMap(Item::studyUid, t -> t));
        Set<String> kept = new LinkedHashSet<>();
        Map<String, Integer> remaining = new LinkedHashMap<>();
        DbTransferService.Mode mode = job.operation == Operation.move
                ? DbTransferService.Mode.move : DbTransferService.Mode.copy;
        transfer.transfer(List.copyOf(byUid.keySet()), targetFolder, mode, new DbTransferService.Control() {
            @Override
            public void progress(String phase, long processed, long total) {
                job.phase = phase;
                job.total = total;
                job.processed = processed;
            }

            @Override
            public boolean cancelled() {
                return job.cancelRequested;
            }

            @Override
            public boolean keepSource(String studyUid) {
                // 運んでいる間にロックされた・開かれた・処理が読み始めた検査は、元を消さない。
                // 画像が増えた分は元に残るので、ここでは見ない
                String why = guardedBy(studyUid);
                if (why == null) {
                    return false;
                }
                kept.add(studyUid);
                job.copiedOnly.add(new Outcome(studyUid, why, 0, null));
                return true;
            }

            @Override
            public void remaining(Map<String, Integer> byStudy) {
                remaining.putAll(byStudy);
            }
        });
        remaining.forEach((uid, n) -> job.failed.add(new Outcome(uid, "files-not-deleted", n, null)));
        job.doneStudies = (int) targets.stream().map(Item::studyUid)
                .filter(u -> !kept.contains(u) && !remaining.containsKey(u)).count();
        return State.DONE;
    }

    private Map<String, StudyStat> statsOf(Set<String> uids) {
        return retention.stats().stream().filter(s -> uids.contains(s.studyUid()))
                .collect(Collectors.toMap(StudyStat::studyUid, s -> s, (a, b) -> a));
    }

    private Map<String, Set<String>> reasonsOf(Collection<StudyStat> studies) {
        Map<String, Set<String>> out = new LinkedHashMap<>();
        protections.collect(List.copyOf(studies)).forEach((uid, set) -> out.put(uid,
                set.stream().map(ProtectionReason::key).collect(Collectors.toCollection(LinkedHashSet::new))));
        return out;
    }

    private void purgeOldJobs() {
        long now = System.currentTimeMillis();
        jobs.values().removeIf(j -> j.finishedAt > 0 && now - j.finishedAt > FINISHED_TTL_MS);
    }

    @Override
    public String kind() {
        return "dbBulk";
    }

    @Override
    public int activeCount() {
        return (int) jobs.values().stream().filter(Job::active).count();
    }

    @Override
    public void cancelAll() {
        jobs.values().stream().filter(Job::active).forEach(j -> j.cancelRequested = true);
    }
}
