/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.vis.graphynext.dicom.DicomProperties;

/**
 * Storage Commitment Push Model（送った画像を相手が保管したかの確認）の台帳と、要求・結果通知の突き合わせ。
 *
 * <p>要求（N-ACTION）は {@link StorageCommitmentScu}、結果通知（N-EVENT-REPORT）は {@link StorageCommitmentScp}
 * または要求した関連の上で受ける。どちらも {@link #onEventReport} に来る。通知は Transaction UID が台帳の要求と
 * 一致し、送り主の AE が要求した相手と一致するときだけ受け付ける（別の送信の成否で判断しないため）。
 */
@Service
public class StorageCommitmentService {

    private static final Logger log = LoggerFactory.getLogger(StorageCommitmentService.class);

    /** 通知が来ないまま、この時間を過ぎた要求は「未応答」と表示する（通知が後から来れば更新される）。 */
    private final Duration waitBeforeNoResponse;
    /** 要求した関連の上で通知を待つ時間。 */
    private final Duration sameAssociationWait;
    private final StorageCommitmentRepository repo;
    private final Clock clock;
    private final StorageCommitmentScu scu;
    private final ConcurrentHashMap<String, CountDownLatch> waiting = new ConcurrentHashMap<>();

    @org.springframework.beans.factory.annotation.Autowired
    public StorageCommitmentService(StorageCommitmentRepository repo,
            @Value("${graphy.dicom.storage-commitment.no-response-seconds:300}") long noResponseSeconds,
            @Value("${graphy.dicom.storage-commitment.same-association-wait-seconds:10}") long sameAssocSeconds) {
        this(repo, Clock.systemUTC(), Duration.ofSeconds(noResponseSeconds), Duration.ofSeconds(sameAssocSeconds));
    }

    StorageCommitmentService(StorageCommitmentRepository repo, Clock clock, Duration noResponse, Duration sameAssoc) {
        this.repo = repo;
        this.clock = clock;
        this.waitBeforeNoResponse = noResponse;
        this.sameAssociationWait = sameAssoc;
        this.scu = new StorageCommitmentScu(this);
    }

    /** 1 つの SOP（クラスとインスタンスの UID の組）。 */
    public record SopRef(String classUid, String instanceUid) {
    }

    /** 台帳の表示用。{@code status} は COMMITTED・PARTIAL_FAILURE・REQUEST_FAILED・REQUESTED・NO_RESPONSE のどれか。 */
    public record View(String transactionUid, String host, int port, String calledAet, String status,
                       Instant requestedAt, Instant completedAt, int total, int failed, List<String> failedSops,
                       String detail) {
    }

    /**
     * 送り終えた SOP について、保管の確認を要求する。台帳に記録し、N-ACTION を送る。
     * 相手が要求を拒否した・接続できなかったときは REQUEST_FAILED（送信そのものの成否は変えない）。
     *
     * @return 台帳に記録した Transaction UID
     */
    public String request(String host, int port, String calledAet, String callingAet, DicomProperties.Tls tls,
                          List<SopRef> sops) {
        String tx = org.dcm4che3.util.UIDUtils.createUID();
        StringBuilder sb = new StringBuilder();
        for (SopRef s : sops) {
            sb.append(s.classUid()).append('\t').append(s.instanceUid()).append('\n');
        }
        StorageCommitment row = new StorageCommitment(tx, host, port, calledAet, callingAet, sops.size(), sb.toString(),
                clock.instant());
        repo.save(row);
        CountDownLatch latch = new CountDownLatch(1);
        waiting.put(tx, latch);
        try {
            StorageCommitmentScu.Outcome o = scu.request(host, port, calledAet, callingAet, tls, tx, sops, latch,
                    sameAssociationWait);
            if (!o.accepted()) {
                finish(tx, StorageCommitment.Status.REQUEST_FAILED, 0, o.message());
            }
        } finally {
            waiting.remove(tx);
        }
        return tx;
    }

    /**
     * 結果通知（N-EVENT-REPORT）を台帳へ反映する。
     *
     * @param eventTypeId 1 = すべて保管した、2 = 完了したが失敗がある
     * @param peerAet     通知を送ってきた AE（要求した相手と一致しなければ受け付けない）
     * @return 受け付けたら true。台帳に無い Transaction UID・送り主違い・形が不正なときは false（台帳は変えない）
     */
    public boolean onEventReport(String peerAet, int eventTypeId, Attributes data) {
        String tx = data == null ? null : data.getString(Tag.TransactionUID);
        if (tx == null) {
            return false;
        }
        Optional<StorageCommitment> found = repo.findById(tx);
        if (found.isEmpty()) {
            log.warn("Storage Commitment: 未知の Transaction UID の通知を受け付けませんでした tx={} from={}", tx, peerAet);
            return false;
        }
        StorageCommitment row = found.get();
        if (peerAet == null || !peerAet.trim().equals(row.getCalledAet().trim())) {
            log.warn("Storage Commitment: 要求した相手と違う AE からの通知を受け付けませんでした tx={} 要求先={} 送り主={}",
                    tx, row.getCalledAet(), peerAet);
            return false;
        }
        if (eventTypeId != 1 && eventTypeId != 2) {
            return false;
        }
        List<String> failed = new ArrayList<>();
        Sequence fs = data.getSequence(Tag.FailedSOPSequence);
        if (fs != null) {
            for (Attributes f : fs) {
                failed.add(f.getString(Tag.ReferencedSOPInstanceUID) + "\t" + f.getInt(Tag.FailureReason, 0));
            }
        }
        if (eventTypeId == 2 && failed.isEmpty()) {
            return false; // 失敗ありと言いながら、どれが失敗かが無い通知は信用しない
        }
        if (eventTypeId == 1 && !failed.isEmpty()) {
            return false; // すべて保管したと言いながら失敗の一覧がある矛盾した通知
        }
        finish(tx, failed.isEmpty() ? StorageCommitment.Status.COMMITTED : StorageCommitment.Status.PARTIAL_FAILURE,
                failed.size(), failed.isEmpty() ? null : String.join("\n", failed));
        CountDownLatch l = waiting.get(tx);
        if (l != null) {
            l.countDown();
        }
        return true;
    }

    private void finish(String tx, StorageCommitment.Status st, int failed, String detail) {
        repo.findById(tx).ifPresent(r -> {
            r.setStatus(st);
            r.setFailed(failed);
            r.setDetail(detail);
            r.setCompletedAt(clock.instant());
            repo.save(r);
        });
    }

    public Optional<View> get(String transactionUid) {
        return repo.findById(transactionUid).map(this::view);
    }

    public List<View> recent() {
        return repo.findTop100ByOrderByRequestedAtDesc().stream().map(this::view).toList();
    }

    View view(StorageCommitment r) {
        String status = r.getStatus().name();
        if (r.getStatus() == StorageCommitment.Status.REQUESTED
                && Duration.between(r.getRequestedAt(), clock.instant()).compareTo(waitBeforeNoResponse) > 0) {
            status = "NO_RESPONSE";
        }
        List<String> failedSops = new ArrayList<>();
        if (r.getStatus() == StorageCommitment.Status.PARTIAL_FAILURE && r.getDetail() != null) {
            for (String line : r.getDetail().split("\n")) {
                if (!line.isBlank()) {
                    failedSops.add(line);
                }
            }
        }
        return new View(r.getTransactionUid(), r.getHost(), r.getPort(), r.getCalledAet(), status, r.getRequestedAt(),
                r.getCompletedAt(), r.getTotal(), r.getFailed(), failedSops,
                r.getStatus() == StorageCommitment.Status.REQUEST_FAILED ? r.getDetail() : null);
    }

}
