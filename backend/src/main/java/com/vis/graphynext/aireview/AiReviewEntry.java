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
 * AI の結果に対する判断の記録（1 判断 1 行）。追記だけで、書き換え・削除の手段を持たない
 * （取り消しも {@code REVOKED} の 1 行）。検査を削除しても行は残る。患者の属性は持たない。
 */
@Entity
@Immutable
@Table(name = "ai_review_entry", indexes = @Index(name = "ix_ai_review_series", columnList = "seriesInstanceUid"))
public class AiReviewEntry {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    private Instant recordedAt;
    /** {@link AiReviewDecision} の名前（列の型を値の一覧に縛らないため文字列で持つ）。 */
    @Column(length = 32, nullable = false)
    private String decision;
    @Column(length = 64, nullable = false)
    private String operatorName;
    @Column(length = 128)
    private String operatorAffiliation;
    @Column(length = 64)
    private String operatorRole;
    @Column(length = 32, nullable = false)
    private String identification;
    @Column(length = 64)
    private String studyInstanceUid;
    @Column(length = 64, nullable = false)
    private String seriesInstanceUid;
    /** null はシリーズ全体が 1 件の結果（Parametric Map・派生画像）。 */
    @Column(length = 64)
    private String sopInstanceUid;
    @Column(length = 64)
    private String revisedSeriesInstanceUid;
    @Column(length = 64)
    private String revisedSopInstanceUid;
    @Column(name = "review_comment", length = 2000)
    private String comment;
    /** 修正量（{@link RevisionMetrics} の JSON）。修正して採用で差を出した行だけ。前の版が作った行は null。 */
    @Column(name = "revision_metrics", length = 400_000)
    private String revision;
    /** 所見 1 件への判断のとき、その所見の番号。保存した DICOM への判断は null。 */
    @Column(name = "finding_id")
    private Long findingId;

    protected AiReviewEntry() {
        // JPA 用
    }

    AiReviewEntry(Instant recordedAt, AiReviewDecision decision, String operatorName, String operatorAffiliation,
                  String operatorRole, String identification, String studyInstanceUid, String seriesInstanceUid,
                  String sopInstanceUid, String revisedSeriesInstanceUid, String revisedSopInstanceUid,
                  String comment, String revision, Long findingId) {
        this.recordedAt = recordedAt;
        this.decision = decision.name();
        this.operatorName = operatorName;
        this.operatorAffiliation = operatorAffiliation;
        this.operatorRole = operatorRole;
        this.identification = identification;
        this.studyInstanceUid = studyInstanceUid;
        this.seriesInstanceUid = seriesInstanceUid;
        this.sopInstanceUid = sopInstanceUid;
        this.revisedSeriesInstanceUid = revisedSeriesInstanceUid;
        this.revisedSopInstanceUid = revisedSopInstanceUid;
        this.comment = comment;
        this.revision = revision;
        this.findingId = findingId;
    }

    public Long getId() { return id; }
    public Instant getRecordedAt() { return recordedAt; }
    public String getDecision() { return decision; }
    public String getOperatorName() { return operatorName; }
    public String getOperatorAffiliation() { return operatorAffiliation; }
    public String getOperatorRole() { return operatorRole; }
    public String getIdentification() { return identification; }
    public String getStudyInstanceUid() { return studyInstanceUid; }
    public String getSeriesInstanceUid() { return seriesInstanceUid; }
    public String getSopInstanceUid() { return sopInstanceUid; }
    public String getRevisedSeriesInstanceUid() { return revisedSeriesInstanceUid; }
    public String getRevisedSopInstanceUid() { return revisedSopInstanceUid; }
    public String getComment() { return comment; }
    public Long getFindingId() { return findingId; }
    @JsonRawValue
    public String getRevision() { return revision; }
}
