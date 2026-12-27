/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.tracking;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

/**
 * 追跡 ID（人が付ける病変の名前）に対して採番した追跡 UID（Tracking Unique Identifier）の記録。
 *
 * <p>同じ検査・同じ出所・同じ追跡 ID なら、SR と SEG を何度書き出しても同じ追跡 UID になるようにする。
 * 別の検査をまたいで「同一病変」と結ぶ情報は持たない（それは人の確認が要る）。
 */
@Entity
@Table(name = "tracking_identity",
        uniqueConstraints = @UniqueConstraint(name = "uq_tracking_identity",
                columnNames = {"study_instance_uid", "origin", "tracking_id"}))
public class TrackingIdentity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "study_instance_uid", length = 64, nullable = false)
    private String studyInstanceUid;

    /** 出所。本体は {@code core}、プラグインはそのプラグイン ID。 */
    @Column(name = "origin", length = 200, nullable = false)
    private String origin;

    @Column(name = "tracking_id", length = 200, nullable = false)
    private String trackingId;

    @Column(name = "tracking_uid", length = 64, nullable = false)
    private String trackingUid;

    protected TrackingIdentity() {
        // JPA 用
    }

    public TrackingIdentity(String studyInstanceUid, String origin, String trackingId, String trackingUid) {
        this.studyInstanceUid = studyInstanceUid;
        this.origin = origin;
        this.trackingId = trackingId;
        this.trackingUid = trackingUid;
    }

    public String getTrackingUid() {
        return trackingUid;
    }
}
