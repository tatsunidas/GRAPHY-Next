/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

import org.springframework.data.jpa.repository.JpaRepository;

public interface EndoPathRepository extends JpaRepository<EndoPathDocument, String> {
}
