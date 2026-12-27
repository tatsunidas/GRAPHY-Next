/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;

public interface StorageCommitmentRepository extends JpaRepository<StorageCommitment, String> {

    /** 新しい順。 */
    List<StorageCommitment> findTop100ByOrderByRequestedAtDesc();
}
