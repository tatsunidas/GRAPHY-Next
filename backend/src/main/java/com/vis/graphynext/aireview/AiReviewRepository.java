/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.springframework.data.repository.Repository;

import java.util.List;

/** 台帳の口。追記と読み出しだけを宣言する（{@code JpaRepository} を継ぐと削除が付いてくる）。 */
public interface AiReviewRepository extends Repository<AiReviewEntry, Long> {

    AiReviewEntry save(AiReviewEntry entry);

    List<AiReviewEntry> findAllByOrderByIdAsc();

    List<AiReviewEntry> findBySeriesInstanceUidOrderByIdAsc(String seriesInstanceUid);

    List<AiReviewEntry> findByFindingIdOrderByIdAsc(Long findingId);

    List<AiReviewEntry> findByFindingIdIsNotNullOrderByIdAsc();
}
