/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Lob;
import jakarta.persistence.Table;
import jakarta.persistence.Version;

import java.time.Instant;

/**
 * シリーズ 1 つ分の、仮想内視鏡の経路の一式（名前・色・表示・制御点〔患者座標 LPS mm〕）。
 *
 * <p>経路は「そのシリーズの画像の上で引いた線」なので、シリーズ単位で持つ。中身はフロントの表現を JSON のまま保管し、
 * backend は解釈しない（スキーマの正本はフロントの {@code virtualendo/pathFile.ts}）。
 */
@Entity
@Table(name = "endo_path_document")
public class EndoPathDocument {

    @Id
    @Column(length = 128)
    private String seriesUid;

    @Lob
    @Column(nullable = false)
    private String json;

    /** 経路の本数（JSON を解かずに分かるように）。 */
    @Column(nullable = false)
    private int pathCount;

    @Column(nullable = false)
    private Instant updatedAt;

    /** 楽観ロック。同じシリーズを 2 つの窓で開いたとき、後から来た保存が前の保存を黙って消さないようにする。 */
    @Version
    private Long version;

    protected EndoPathDocument() {
        // JPA 用
    }

    public EndoPathDocument(String seriesUid, String json, int pathCount) {
        this.seriesUid = seriesUid;
        this.json = json;
        this.pathCount = pathCount;
        this.updatedAt = Instant.now();
    }

    public void update(String json, int pathCount) {
        this.json = json;
        this.pathCount = pathCount;
        this.updatedAt = Instant.now();
    }

    public String getSeriesUid() {
        return seriesUid;
    }

    public String getJson() {
        return json;
    }

    public int getPathCount() {
        return pathCount;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public Long getVersion() {
        return version;
    }
}
