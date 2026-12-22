/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;

/**
 * 派生（セカンダリ）シリーズ生成エンドポイント。Slicer のリスライス結果を DICOM シリーズとして保存する。
 * standalone のローカル保管庫に取り込む（設計 {@code fw/slicer-design.md} §7）。
 */
@RestController
@RequestMapping("/api/series")
public class DerivedSeriesController {

    private final DerivedSeriesService service;

    private final ScreenCaptureService screenCapture;
    private final ObjectMapper json;

    public DerivedSeriesController(DerivedSeriesService service, ScreenCaptureService screenCapture,
                                   ObjectMapper json) {
        this.service = service;
        this.screenCapture = screenCapture;
        this.json = json;
    }

    /**
     * 画面に表示している画像（PNG）を Secondary Capture として保存する。
     * {@code meta} は {@link ScreenCaptureRequest} の JSON（UTF-8）。
     */
    @PostMapping(value = "/secondary-capture", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ScreenCaptureService.Result createSecondaryCapture(
            @RequestPart("meta") MultipartFile meta, @RequestPart("image") MultipartFile image) {
        try {
            ScreenCaptureRequest req;
            try {
                req = json.readValue(meta.getBytes(), ScreenCaptureRequest.class);
            } catch (com.fasterxml.jackson.core.JacksonException e) {
                throw new IllegalArgumentException("meta が読めません: " + e.getOriginalMessage(), e);
            }
            return screenCapture.create(req, image.getBytes());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "画像の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 派生シリーズを生成・保存し、新 SeriesInstanceUID と SOPInstanceUID 一覧を返す。 */
    @PostMapping("/derived")
    public DerivedSeriesService.Result createDerived(@RequestBody DerivedSeriesRequest req) {
        try {
            return service.create(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "派生シリーズの保存に失敗しました: " + e.getMessage(), e);
        }
    }
}
