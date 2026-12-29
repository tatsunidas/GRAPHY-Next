/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.util.List;

/**
 * <ul>
 *   <li>{@code GET  /api/ai-findings?studyInstanceUid=&seriesInstanceUid=} … 実行と所見、1 件ごとの判断（古い順）</li>
 *   <li>{@code GET  /api/ai-findings/summary} … 実行の記録がある検査ごとの件数</li>
 *   <li>{@code POST /api/ai-findings/sr} … 採用した所見を SR として検査に保存する</li>
 * </ul>
 * 判断の記録は {@code POST /api/ai-reviews}（{@code findingId} を指定する）。
 */
@RestController
@Profile("standalone")
public class AiFindingViewController {

    public record SrRequest(String studyInstanceUid) {
    }

    private final AiFindingViewService views;
    private final AiFindingSrService sr;

    public AiFindingViewController(AiFindingViewService views, AiFindingSrService sr) {
        this.views = views;
        this.sr = sr;
    }

    @GetMapping("/api/ai-findings")
    public List<AiFindingViewService.Run> list(@RequestParam(required = false) String studyInstanceUid,
                                               @RequestParam(required = false) String seriesInstanceUid) {
        return views.list(studyInstanceUid, seriesInstanceUid);
    }

    @GetMapping("/api/ai-findings/summary")
    public List<AiFindingViewService.StudySummary> summary() {
        return views.summaries();
    }

    @PostMapping("/api/ai-findings/sr")
    @ResponseStatus(HttpStatus.CREATED)
    public AiFindingSrService.Result save(@RequestBody SrRequest request) throws IOException {
        return sr.save(request.studyInstanceUid());
    }
}
