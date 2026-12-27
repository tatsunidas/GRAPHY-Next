/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.time.Instant;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Lob;
import jakarta.persistence.Table;

/**
 * 送った画像を相手（PACS・アーカイブ）が保管したかの台帳 1 件（Storage Commitment Push Model の 1 回の要求）。
 * 要求した SOP の一覧と、相手の結果通知（保管できた・できなかった SOP とその理由）を残す。
 */
@Entity
@Table(name = "storage_commitment")
public class StorageCommitment {

    /** REQUESTED = 要求済みで通知待ち。未応答は、通知が来ないまま待つ時間を過ぎたもので、読むときに判定する。 */
    public enum Status { REQUESTED, COMMITTED, PARTIAL_FAILURE, REQUEST_FAILED }

    @Id
    @Column(name = "transaction_uid", length = 64, nullable = false)
    private String transactionUid;

    @Column(name = "host", length = 255, nullable = false)
    private String host;

    @Column(name = "port", nullable = false)
    private int port;

    /** 相手の AE タイトル。結果通知の送り主がこれと一致しなければ受け付けない。 */
    @Column(name = "called_aet", length = 16, nullable = false)
    private String calledAet;

    @Column(name = "calling_aet", length = 16)
    private String callingAet;

    @Column(name = "status", length = 20, nullable = false)
    private String status;

    @Column(name = "requested_at", nullable = false)
    private Instant requestedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @Column(name = "total", nullable = false)
    private int total;

    @Column(name = "failed", nullable = false)
    private int failed;

    /** 要求した SOP（1 行 1 件: 「クラス UID」タブ「インスタンス UID」）。 */
    @Lob
    @Column(name = "sops")
    private String sops;

    /** 失敗した SOP と理由（1 行 1 件: 「インスタンス UID」タブ「理由コード」）。または要求自体の失敗の説明。 */
    @Lob
    @Column(name = "detail")
    private String detail;

    protected StorageCommitment() {
        // JPA 用
    }

    public StorageCommitment(String transactionUid, String host, int port, String calledAet, String callingAet,
                             int total, String sops, Instant requestedAt) {
        this.transactionUid = transactionUid;
        this.host = host;
        this.port = port;
        this.calledAet = calledAet;
        this.callingAet = callingAet;
        this.total = total;
        this.sops = sops;
        this.requestedAt = requestedAt;
        this.status = Status.REQUESTED.name();
    }

    public String getTransactionUid() {
        return transactionUid;
    }

    public String getHost() {
        return host;
    }

    public int getPort() {
        return port;
    }

    public String getCalledAet() {
        return calledAet;
    }

    public String getCallingAet() {
        return callingAet;
    }

    public Status getStatus() {
        return Status.valueOf(status);
    }

    public void setStatus(Status s) {
        this.status = s.name();
    }

    public Instant getRequestedAt() {
        return requestedAt;
    }

    public Instant getCompletedAt() {
        return completedAt;
    }

    public void setCompletedAt(Instant completedAt) {
        this.completedAt = completedAt;
    }

    public int getTotal() {
        return total;
    }

    public int getFailed() {
        return failed;
    }

    public void setFailed(int failed) {
        this.failed = failed;
    }

    public String getSops() {
        return sops;
    }

    public String getDetail() {
        return detail;
    }

    public void setDetail(String detail) {
        this.detail = detail;
    }
}
