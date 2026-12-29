/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * <ul>
 *   <li>{@code GET  /api/ai-results?unreviewedOnly=} … AI の結果と現在の判断（患者の属性は返さない）</li>
 *   <li>{@code GET  /api/ai-results/series/{uid}} … そのシリーズが AI の生成した画像か</li>
 *   <li>{@code GET  /api/ai-reviews?seriesInstanceUid=&sopInstanceUid=} … 記録の履歴（古い順）</li>
 *   <li>{@code POST /api/ai-reviews} … 判断を 1 行足す</li>
 * </ul>
 * 更新・削除の口は作らない。
 */
@RestController
public class AiReviewController {

    private final AiResultService results;
    private final AiReviewService reviews;

    public AiReviewController(AiResultService results, AiReviewService reviews) {
        this.results = results;
        this.reviews = reviews;
    }

    @GetMapping("/api/ai-results")
    public AiResultService.Listing results(@RequestParam(defaultValue = "false") boolean unreviewedOnly) {
        return results.list(unreviewedOnly);
    }

    @GetMapping("/api/ai-results/series/{seriesUid}")
    public AiResultService.SeriesOrigin seriesOrigin(@PathVariable String seriesUid) {
        return results.seriesOrigin(seriesUid);
    }

    @GetMapping("/api/ai-reviews")
    public List<AiReviewEntry> history(@RequestParam(required = false) String seriesInstanceUid,
                                       @RequestParam(required = false) String sopInstanceUid) {
        return reviews.history(seriesInstanceUid, sopInstanceUid);
    }

    @PostMapping("/api/ai-reviews")
    @ResponseStatus(HttpStatus.CREATED)
    public AiReviewEntry record(@RequestBody AiReviewService.ReviewRequest request) {
        return reviews.record(request);
    }
}
