/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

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
 * 検出・分類のモデルを 1 回実行した記録。所見が 0 件でも 1 行残す（実行していない検査と区別する）。追記だけ。
 * 患者の属性は持たない。
 */
@Entity
@Immutable
@Table(name = "ai_finding_run", indexes = @Index(name = "ix_ai_finding_run_series", columnList = "seriesInstanceUid"))
public class AiFindingRun {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    private Instant recordedAt;
    @Column(length = 64, nullable = false)
    private String pluginId;
    @Column(length = 64)
    private String pluginVersion;
    @Column(length = 64)
    private String modelId;
    @Column(length = 64, nullable = false)
    private String modelName;
    @Column(length = 64, nullable = false)
    private String modelVersion;
    @Column(length = 64)
    private String weightsSha256;
    @Column(length = 64, nullable = false)
    private String studyInstanceUid;
    @Column(length = 64, nullable = false)
    private String seriesInstanceUid;
    private int findingCount;

    protected AiFindingRun() {
        // JPA 用
    }

    AiFindingRun(Instant recordedAt, String pluginId, String pluginVersion, String modelId, String modelName,
                 String modelVersion, String weightsSha256, String studyInstanceUid, String seriesInstanceUid,
                 int findingCount) {
        this.recordedAt = recordedAt;
        this.pluginId = pluginId;
        this.pluginVersion = pluginVersion;
        this.modelId = modelId;
        this.modelName = modelName;
        this.modelVersion = modelVersion;
        this.weightsSha256 = weightsSha256;
        this.studyInstanceUid = studyInstanceUid;
        this.seriesInstanceUid = seriesInstanceUid;
        this.findingCount = findingCount;
    }

    public Long getId() { return id; }
    public Instant getRecordedAt() { return recordedAt; }
    public String getPluginId() { return pluginId; }
    public String getPluginVersion() { return pluginVersion; }
    public String getModelId() { return modelId; }
    public String getModelName() { return modelName; }
    public String getModelVersion() { return modelVersion; }
    public String getWeightsSha256() { return weightsSha256; }
    public String getStudyInstanceUid() { return studyInstanceUid; }
    public String getSeriesInstanceUid() { return seriesInstanceUid; }
    public int getFindingCount() { return findingCount; }
}
