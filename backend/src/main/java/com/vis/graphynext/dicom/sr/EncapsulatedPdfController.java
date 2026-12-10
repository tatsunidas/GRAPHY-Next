/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;

/** {@code POST /api/documents/pdf} … PDF を Encapsulated PDF として検査に足す。 */
@RestController
@RequestMapping("/api/documents")
public class EncapsulatedPdfController {

    private final EncapsulatedPdfService service;

    public EncapsulatedPdfController(EncapsulatedPdfService service) {
        this.service = service;
    }

    @PostMapping("/pdf")
    public MeasurementReportService.Result create(@RequestBody EncapsulatedPdfRequest req) {
        try {
            return service.create(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "PDF の保存に失敗しました: " + e.getMessage(), e);
        }
    }
}
