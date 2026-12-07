/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;

/**
 * 自動返送の送信待ち 1 件＝GRAPHY が作った DICOM の 1 インスタンス。送れたら行を消す（記録はログ）。
 * 索引（H2）の中に持つので、索引ごと別の場所へ移せば待ちも付いていく。
 */
@Entity
@Table(name = "auto_send_item", indexes = @Index(name = "ix_auto_send_state_next", columnList = "state,nextAttemptAt"))
public class AutoSendItem {

    /** 送る前、または一時的な失敗（接続できない・相手の資源不足）で再試行を待っている。 */
    public static final String PENDING = "PENDING";
    /** 相手が受け付けなかった。何度送っても同じなので自動では再試行しない（［今すぐ再送］で再び試せる）。 */
    public static final String REJECTED = "REJECTED";

    @Id
    @Column(length = 128)
    private String sopInstanceUid;
    @Column(length = 128, nullable = false)
    private String studyInstanceUid;
    @Column(length = 128)
    private String seriesInstanceUid;
    /** 積んだときの送信先。設定がこれと違う間は送らない（送信先を替えたとき、古い待ちが新しい相手へ流れないように）。 */
    @Column(length = 64, nullable = false)
    private String aeTitle;
    @Column(length = 16, nullable = false)
    private String state;
    private int attempts;
    private long nextAttemptAt;
    private long createdAt;
    @Column(length = 300)
    private String lastError;

    protected AutoSendItem() {
    }

    public AutoSendItem(String sopInstanceUid, String studyInstanceUid, String seriesInstanceUid,
                        String aeTitle, long now) {
        this.sopInstanceUid = sopInstanceUid;
        this.studyInstanceUid = studyInstanceUid;
        this.seriesInstanceUid = seriesInstanceUid;
        this.aeTitle = aeTitle;
        this.state = PENDING;
        this.nextAttemptAt = now;
        this.createdAt = now;
    }

    public String getSopInstanceUid() { return sopInstanceUid; }
    public String getStudyInstanceUid() { return studyInstanceUid; }
    public String getSeriesInstanceUid() { return seriesInstanceUid; }
    public String getAeTitle() { return aeTitle; }
    public String getState() { return state; }
    public void setState(String state) { this.state = state; }
    public int getAttempts() { return attempts; }
    public void setAttempts(int attempts) { this.attempts = attempts; }
    public long getNextAttemptAt() { return nextAttemptAt; }
    public void setNextAttemptAt(long nextAttemptAt) { this.nextAttemptAt = nextAttemptAt; }
    public long getCreatedAt() { return createdAt; }
    public String getLastError() { return lastError; }
    public void setLastError(String lastError) {
        this.lastError = lastError == null ? null : (lastError.length() > 300 ? lastError.substring(0, 300) : lastError);
    }
}
