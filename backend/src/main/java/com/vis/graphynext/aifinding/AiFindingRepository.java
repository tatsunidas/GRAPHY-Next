/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import org.springframework.data.repository.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

public interface AiFindingRepository extends Repository<AiFinding, Long> {

    AiFinding save(AiFinding finding);

    Optional<AiFinding> findById(Long id);

    List<AiFinding> findByRunIdInOrderByRunIdAscFindingIndexAsc(Collection<Long> runIds);
}
