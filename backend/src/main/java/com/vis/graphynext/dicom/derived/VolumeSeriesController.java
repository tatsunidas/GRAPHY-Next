/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;

/** 任意の格子のボリュームを派生シリーズとして保存するエンドポイント。 */
@RestController
public class VolumeSeriesController {

    private final VolumeSeriesService service;

    public VolumeSeriesController(VolumeSeriesService service) {
        this.service = service;
    }

    @PostMapping("/api/series/derived/volume")
    public VolumeSeriesService.Result create(@RequestBody VolumeSeriesRequest req) {
        try {
            return service.create(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "派生シリーズの保存に失敗しました: " + e.getMessage(), e);
        }
    }
}
