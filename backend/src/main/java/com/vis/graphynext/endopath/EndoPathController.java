/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 仮想内視鏡の経路の保存 API（シリーズ単位）。
 *
 * <ul>
 *   <li>{@code GET /api/endo-paths?seriesUid=…} … 読み出し（未保存でも 200 で空の器）</li>
 *   <li>{@code PUT /api/endo-paths?seriesUid=…} … 保存（版が違えば 409）</li>
 *   <li>{@code DELETE /api/endo-paths?seriesUid=…} … 削除</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/endo-paths")
public class EndoPathController {

    private final EndoPathService service;

    public EndoPathController(EndoPathService service) {
        this.service = service;
    }

    @GetMapping
    public EndoPathDto get(@RequestParam String seriesUid) {
        return service.get(seriesUid);
    }

    @PutMapping
    public EndoPathDto save(@RequestParam String seriesUid, @RequestBody SaveEndoPathRequest req) {
        return service.save(seriesUid, req);
    }

    @DeleteMapping
    public void delete(@RequestParam String seriesUid) {
        service.delete(seriesUid);
    }
}
