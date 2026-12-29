/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface ReportAiDraftRepository extends JpaRepository<ReportAiDraft, Long> {

    List<ReportAiDraft> findByReportIdOrderByIdAsc(String reportId);
}
