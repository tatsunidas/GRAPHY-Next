/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.hidden;

import org.springframework.data.jpa.repository.JpaRepository;

public interface StudyHiddenRepository extends JpaRepository<StudyHidden, String> {
}
