/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

import com.vis.graphynext.activity.BusyStudies;
import com.vis.graphynext.anonymize.PixelCodec;
import com.vis.graphynext.dicom.DicomController;
import com.vis.graphynext.dicom.DicomLocalAeService;
import com.vis.graphynext.dicom.DicomRemoteAeService;
import com.vis.graphynext.dicom.DicomTlsService;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.DicomStoreScu;
import com.vis.graphynext.settings.SettingsService;
import jakarta.annotation.PreDestroy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.DoubleSupplier;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Profile;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * GRAPHY が作った DICOM（{@link GeneratedDicomStored}）を、設定した送信先 AE へ自動で C-STORE する（standalone のみ。
 * web では作った DICOM は STOW-RS で PACS へ直接書かれるので要らない）。
 *
 * <ul>
 *   <li><b>既定オフ</b>。設定 {@value #AE_KEY} が空のあいだは何も積まない。有効にした後に作ったものだけを送る。
 *   <li>積むのは「作った」ものだけ（受信・取り込み・同期は {@link GeneratedDicomStored} を発行しない）。
 *   <li>接続できない・相手の資源不足は {@code PENDING} のまま倍々の待ち（30 秒〜1 時間・ゆらぎ付き）で再試行し、諦めない。
 *       相手が受け付けなかったもの（警告以外の失敗ステータス・転送構文が通らない）は {@code REJECTED} とし、自動では再試行しない。
 *   <li>送れたら行を消す。保存の成否は自動返送に左右されない（積む失敗はログだけで握り、保存を巻き込まない）。
 * </ul>
 */
@Service
@Profile("standalone")
public class AutoSendService {

    private static final Logger log = LoggerFactory.getLogger(AutoSendService.class);

    /** 送信先 AE タイトル（{@code dicom.remoteAes} の 1 つ）。空＝オフ。 */
    public static final String AE_KEY = "dicom.autoSend.aeTitle";

    static final long CYCLE_MS = 30_000;
    static final long BACKOFF_BASE_MS = 30_000;
    static final long BACKOFF_MAX_MS = 3_600_000;
    /** 5 分たっても送れていない待ちがあれば「滞っている」と知らせる（積んだ直後〜最初の再試行は正常な待ち）。 */
    static final long STALL_MS = 5 * 60_000;
    /** 1 アソシエーションで送る最大件数（数百枚の派生シリーズでも 1 回の接続で長く占有しない）。 */
    static final int BATCH = 200;
    static final String OTHER_DEST_MSG = "送信先が設定と違うため送っていません（設定を戻すか、待ちを消してください）";

    private final AutoSendItemRepository repo;
    private final DicomStorageService storage;
    private final SettingsService settings;
    private final DicomRemoteAeService remoteAes;
    private final DicomLocalAeService localAe;
    private final DicomTlsService tlsService;
    private final BusyStudies busy;
    private final TransactionTemplate newTx;
    private DicomStoreScu scu;
    private LongSupplier clock = System::currentTimeMillis;
    private DoubleSupplier jitter = Math::random;

    private ScheduledExecutorService executor;
    private volatile String lastError;
    private volatile long lastSentAt;

    public AutoSendService(AutoSendItemRepository repo, DicomStorageService storage, SettingsService settings,
                           DicomRemoteAeService remoteAes, DicomLocalAeService localAe, DicomTlsService tlsService,
                           PixelCodec codec, BusyStudies busy, PlatformTransactionManager tm) {
        this.repo = repo;
        this.storage = storage;
        this.settings = settings;
        this.remoteAes = remoteAes;
        this.localAe = localAe;
        this.tlsService = tlsService;
        this.scu = new DicomStoreScu(codec);
        this.busy = busy;
        this.newTx = new TransactionTemplate(tm);
        this.newTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /** テスト用: 偽の SCU・時計・ゆらぎ。 */
    void setForTest(DicomStoreScu scu, LongSupplier clock, DoubleSupplier jitter) {
        this.scu = scu;
        this.clock = clock;
        this.jitter = jitter;
    }

    @EventListener(ApplicationReadyEvent.class)
    public synchronized void start() {
        if (executor != null) {
            return;
        }
        executor = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "auto-send");
            t.setDaemon(true);
            return t;
        });
        executor.scheduleWithFixedDelay(this::cycleSafe, CYCLE_MS, CYCLE_MS, TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    public synchronized void stop() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
    }

    /** 現在の送信先。空＝オフ。 */
    public String currentAe() {
        String v = settings.getAll().get(AE_KEY);
        return v == null ? "" : v.trim();
    }

    // ---- 積む ----

    /** 保存（コミット）の後に積む。失敗しても保存には影響させない。 */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onGenerated(GeneratedDicomStored e) {
        try {
            enqueue(e);
        } catch (RuntimeException ex) {
            log.warn("自動返送の待ちに積めませんでした sop={}: {}", e.sopInstanceUid(), ex.toString());
        }
    }

    void enqueue(GeneratedDicomStored e) {
        String ae = currentAe();
        if (ae.isEmpty()) {
            return;
        }
        long now = clock.getAsLong();
        newTx.executeWithoutResult(s ->
                repo.save(new AutoSendItem(e.sopInstanceUid(), e.studyInstanceUid(), e.seriesInstanceUid(), ae, now)));
        wake();
    }

    private void wake() {
        ScheduledExecutorService ex = executor;
        if (ex != null) {
            ex.schedule(this::cycleSafe, 1, TimeUnit.SECONDS);
        }
    }

    // ---- 送る ----

    private void cycleSafe() {
        try {
            runOnce();
        } catch (Throwable t) { // 例外で周期が止まると二度と動かない
            lastError = t.toString();
            log.warn("自動返送の周期が失敗しました", t);
        }
    }

    /** 1 周期: 期限の来た待ちを、設定の送信先へ送る。 */
    synchronized void runOnce() {
        String ae = currentAe();
        if (ae.isEmpty()) {
            return;
        }
        long now = clock.getAsLong();
        repo.markOtherDestination(ae, OTHER_DEST_MSG);
        List<AutoSendItem> due = repo.findDue(ae, now);
        if (due.isEmpty()) {
            return;
        }
        DicomController.RemoteAeDto dest = remoteAes.list().stream()
                .filter(a -> ae.equals(a.aeTitle() == null ? "" : a.aeTitle().trim()))
                .findFirst().orElse(null);
        if (dest == null) {
            String msg = "送信先 " + ae + " が DICOM 送信の設定の一覧にありません";
            lastError = msg;
            for (AutoSendItem it : due) {
                backoff(it, now, msg);
            }
            return;
        }
        for (int from = 0; from < due.size(); from += BATCH) {
            sendBatch(dest, due.subList(from, Math.min(due.size(), from + BATCH)), now);
        }
    }

    private void sendBatch(DicomController.RemoteAeDto dest, List<AutoSendItem> batch, long now) {
        Map<String, AutoSendItem> bySop = new LinkedHashMap<>();
        List<Path> files = new ArrayList<>();
        Set<String> studies = new HashSet<>();
        for (AutoSendItem it : batch) {
            Path p = storage.resolveInstanceFile(it.getSopInstanceUid());
            if (p == null || !Files.exists(p)) {
                repo.delete(it); // 利用者が消した。送るものが無い
                log.info("自動返送: 送る前に消されたため待ちから外しました sop={}", it.getSopInstanceUid());
                continue;
            }
            bySop.put(it.getSopInstanceUid(), it);
            files.add(p);
            studies.add(it.getStudyInstanceUid());
        }
        if (files.isEmpty()) {
            return;
        }
        DicomStoreScu.BatchResult r;
        try (BusyStudies.Hold hold = busy.hold(studies)) {
            r = scu.storeAll(dest.host(), dest.port(), dest.aeTitle(), localAe.aeTitle(), files,
                    dest.tls() ? tlsService.effective() : null, DicomStoreScu.TsPolicy.STORED,
                    DicomStoreScu.SendListener.NONE, dest.net());
        }
        Set<String> sent = new HashSet<>(r.sentSops());
        Set<String> permanent = new HashSet<>(r.permanentFailedSops());
        String generic = r.messages().isEmpty() ? "送信に失敗しました" : r.messages().get(0);
        int ok = 0;
        for (AutoSendItem it : bySop.values()) {
            String sop = it.getSopInstanceUid();
            if (sent.contains(sop)) {
                repo.delete(it);
                ok++;
            } else if (permanent.contains(sop)) {
                it.setState(AutoSendItem.REJECTED);
                it.setAttempts(it.getAttempts() + 1);
                it.setLastError(messageFor(r.messages(), sop, generic));
                repo.save(it);
                lastError = it.getLastError();
            } else {
                String msg = r.connectFailed() ? generic : messageFor(r.messages(), sop, generic);
                lastError = msg;
                backoff(it, now, msg);
            }
        }
        if (ok > 0) {
            lastSentAt = clock.getAsLong();
            if (ok == bySop.size()) {
                lastError = null; // この周期は全部送れた。前の失敗の文言を新しい待ちに見せない
            }
        }
        log.info("自動返送: {} 件中 {} 送信 / 拒否 {} / 再試行待ち {} -> {}@{}:{}", bySop.size(), ok, permanent.size(),
                bySop.size() - ok - permanent.size(), dest.aeTitle(), dest.host(), dest.port());
    }

    private static String messageFor(List<String> messages, String sop, String fallback) {
        for (String m : messages) {
            if (m.contains(sop)) {
                return m;
            }
        }
        return fallback;
    }

    private void backoff(AutoSendItem it, long now, String msg) {
        int n = it.getAttempts() + 1;
        it.setAttempts(n);
        long wait = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS << Math.min(n - 1, 12));
        it.setNextAttemptAt(now + (long) (wait * (0.8 + 0.4 * jitter.getAsDouble())));
        it.setLastError(msg);
        repo.save(it);
    }

    // ---- 状態・操作 ----

    public record Status(String aeTitle, boolean enabled, long pending, long rejected, boolean stalled,
                         String lastError, long lastSentAt) {
    }

    public Status status() {
        String ae = currentAe();
        Long oldest = repo.oldestPendingCreatedAt();
        boolean stalled = oldest != null && clock.getAsLong() - oldest > STALL_MS;
        return new Status(ae, !ae.isEmpty(), repo.countByState(AutoSendItem.PENDING),
                repo.countByState(AutoSendItem.REJECTED), stalled, lastError, lastSentAt);
    }

    /** ［今すぐ再送］: 設定の送信先の待ちと拒否を、いま送る。 */
    public int retryNow() {
        String ae = currentAe();
        if (ae.isEmpty()) {
            return 0;
        }
        int n = repo.resetForRetry(ae, clock.getAsLong());
        wake();
        return n;
    }

    /** ［待ちを消す］: 誤った送信先を選んだときの逃げ道。送った分は取り消せない。 */
    public long clear() {
        long n = repo.count();
        repo.deleteAllInBatch();
        lastError = null;
        return n;
    }
}
