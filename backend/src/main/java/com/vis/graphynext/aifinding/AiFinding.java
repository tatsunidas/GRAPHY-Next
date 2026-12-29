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

/** 所見 1 件。追記だけ（採否は別の記録にする）。 */
@Entity
@Immutable
@Table(name = "ai_finding", indexes = @Index(name = "ix_ai_finding_run", columnList = "runId"))
public class AiFinding {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    @Column(nullable = false)
    private Long runId;
    private int findingIndex;
    @Column(length = 128, nullable = false)
    private String className;
    private Double probability;
    /** point・box・region。null は位置の無い所見。 */
    @Column(length = 16)
    private String shape;
    /** 患者座標（LPS・mm）。"x,y,z;x,y,z"。 */
    @Column(length = 40000)
    private String points;
    @Column(length = 64)
    private String sopInstanceUid;
    /** 多フレームの画像のフレーム番号（1 始まり）。 */
    private Integer frameNumber;
    /** モデルが付けた「要確認」の印。null は印を返さないモデル。 */
    private Boolean needsReview;
    /** 自由記述。患者情報を含み得る。 */
    @Column(name = "finding_note", length = 2000)
    private String note;

    protected AiFinding() {
        // JPA 用
    }

    AiFinding(Long runId, int findingIndex, String className, Double probability, String shape, String points,
              String sopInstanceUid, Integer frameNumber, Boolean needsReview, String note) {
        this.runId = runId;
        this.findingIndex = findingIndex;
        this.className = className;
        this.probability = probability;
        this.shape = shape;
        this.points = points;
        this.sopInstanceUid = sopInstanceUid;
        this.frameNumber = frameNumber;
        this.needsReview = needsReview;
        this.note = note;
    }

    public Long getId() { return id; }
    public Long getRunId() { return runId; }
    public int getFindingIndex() { return findingIndex; }
    public String getClassName() { return className; }
    public Double getProbability() { return probability; }
    public String getShape() { return shape; }
    public String getPoints() { return points; }
    public String getSopInstanceUid() { return sopInstanceUid; }
    public Integer getFrameNumber() { return frameNumber; }
    public Boolean getNeedsReview() { return needsReview; }
    public String getNote() { return note; }
}
