/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.fasterxml.jackson.annotation.JsonRawValue;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import org.hibernate.annotations.Immutable;

import java.time.Instant;

/**
 * AI の分割で確定したマスクを、SEG に保存するまでに直した量（保存 1 回で 1 行）。人の判断ではないので、
 * 採否の台帳（{@link AiReviewEntry}）とは別の表に持つ。追記だけ。
 */
@Entity
@Immutable
@Table(name = "ai_mask_revision", indexes = @Index(name = "ix_ai_mask_revision_series", columnList = "seriesInstanceUid"))
public class AiMaskRevision {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    private Instant recordedAt;
    @Column(length = 64, nullable = false)
    private String seriesInstanceUid;
    @Column(length = 64)
    private String sopInstanceUid;
    @Column(name = "revision_metrics", length = 400_000, nullable = false)
    private String revision;

    protected AiMaskRevision() {
        // JPA 用
    }

    AiMaskRevision(Instant recordedAt, String seriesInstanceUid, String sopInstanceUid, String revision) {
        this.recordedAt = recordedAt;
        this.seriesInstanceUid = seriesInstanceUid;
        this.sopInstanceUid = sopInstanceUid;
        this.revision = revision;
    }

    public Long getId() { return id; }
    public Instant getRecordedAt() { return recordedAt; }
    public String getSeriesInstanceUid() { return seriesInstanceUid; }
    public String getSopInstanceUid() { return sopInstanceUid; }
    @JsonRawValue
    public String getRevision() { return revision; }
}
