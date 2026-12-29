/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.springframework.data.repository.Repository;

import java.util.List;

/** 追記と読み出しだけ。 */
public interface AiMaskRevisionRepository extends Repository<AiMaskRevision, Long> {

    AiMaskRevision save(AiMaskRevision row);

    List<AiMaskRevision> findAllByOrderByIdAsc();
}
