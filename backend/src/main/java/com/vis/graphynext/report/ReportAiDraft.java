/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Lob;
import jakarta.persistence.Table;
import org.hibernate.annotations.Immutable;

import java.time.Instant;

/**
 * AI の下書きの記録。追記だけで、レポートを消しても残す。
 * RECEIVED=返った下書き（捨てた場合も残る）、ADOPTED=本文に入れた文、FINALIZED=確定した時の本文。
 */
@Entity
@Immutable
@Table(name = "report_ai_draft", indexes = @Index(name = "ix_report_ai_draft_report", columnList = "reportId"))
public class ReportAiDraft {

    public enum Kind { RECEIVED, ADOPTED, FINALIZED }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    @Column(length = 36, nullable = false)
    private String reportId;
    @Enumerated(EnumType.STRING)
    @Column(length = 16, nullable = false)
    private Kind kind;
    private Instant recordedAt;
    @Column(length = 200)
    private String operator;
    /** ADOPTED が指す RECEIVED の行。 */
    private Long draftId;
    @Column(length = 200)
    private String providerLabel;
    @Column(length = 120)
    private String model;
    @Column(length = 200)
    private String endpointHost;
    private int imageCount;
    /** 種類ごとの中身（JSON）。 */
    @Lob
    private String payload;

    protected ReportAiDraft() {
        // JPA 用
    }

    ReportAiDraft(String reportId, Kind kind, String operator, Long draftId, String providerLabel, String model,
            String endpointHost, int imageCount, String payload) {
        this.reportId = reportId;
        this.kind = kind;
        this.recordedAt = Instant.now();
        this.operator = operator;
        this.draftId = draftId;
        this.providerLabel = providerLabel;
        this.model = model;
        this.endpointHost = endpointHost;
        this.imageCount = imageCount;
        this.payload = payload;
    }

    public Long getId() { return id; }
    public String getReportId() { return reportId; }
    public Kind getKind() { return kind; }
    public Instant getRecordedAt() { return recordedAt; }
    public String getOperator() { return operator; }
    public Long getDraftId() { return draftId; }
    public String getProviderLabel() { return providerLabel; }
    public String getModel() { return model; }
    public String getEndpointHost() { return endpointHost; }
    public int getImageCount() { return imageCount; }
    public String getPayload() { return payload; }
}
