/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import org.springframework.data.repository.Repository;

import java.util.List;

/** 追記と読み出しだけを宣言する（{@code JpaRepository} を継ぐと削除が付いてくる）。 */
public interface AiFindingRunRepository extends Repository<AiFindingRun, Long> {

    AiFindingRun save(AiFindingRun run);

    List<AiFindingRun> findAllByOrderByIdAsc();

    List<AiFindingRun> findBySeriesInstanceUidOrderByIdAsc(String seriesInstanceUid);
}
