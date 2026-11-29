/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.hidden;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

/** 利用者が「非表示」にした検査。検索の一覧から外すだけで、画像・索引・付随データには触れない。 */
@Entity
@Table(name = "study_hidden")
public class StudyHidden {

    @Id
    @Column(length = 255)
    private String studyInstanceUid;

    private Instant hiddenAt;

    protected StudyHidden() {
        // JPA 用
    }

    public StudyHidden(String studyInstanceUid, Instant hiddenAt) {
        this.studyInstanceUid = studyInstanceUid;
        this.hiddenAt = hiddenAt;
    }

    public String getStudyInstanceUid() {
        return studyInstanceUid;
    }

    public Instant getHiddenAt() {
        return hiddenAt;
    }
}
