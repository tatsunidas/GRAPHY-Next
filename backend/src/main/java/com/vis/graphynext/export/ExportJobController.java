/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** フォルダ出力のエクスポートジョブ API（standalone だけ）。Web 版は従来の {@code POST /api/export/zip}。 */
@RestController
@RequestMapping("/api/export/jobs")
@Profile("standalone")
public class ExportJobController {

    /** @param includePortableViewer 2D Viewer を同梱する（DICOMDIR・README も付く）。@param zip ZIP にまとめる。 */
    public record JobRequest(List<ExportService.Selection> selections, boolean includePortableViewer, boolean zip,
                             String destination, ExportService.Anonymize anonymize) {

        public JobRequest(List<ExportService.Selection> selections, boolean includePortableViewer, boolean zip,
                          String destination) {
            this(selections, includePortableViewer, zip, destination, null);
        }
    }

    private final ExportJobService service;
    private final ExportService export;

    public ExportJobController(ExportJobService service, ExportService export) {
        this.service = service;
        this.export = export;
    }

    @PostMapping
    public ResponseEntity<Object> submit(@RequestBody JobRequest req) {
        if (req == null || req.selections() == null || req.selections().isEmpty()
                || req.selections().stream().allMatch(s -> s == null || s.seriesUids() == null || s.seriesUids().isEmpty())) {
            return ResponseEntity.badRequest().build();
        }
        // 書き出す前に 0 件を弾く（0 件でも「正常な空の出力」ができてしまうのを防ぐ。件数はヘッダでも返す）。
        long total = export.countInstances(req.selections());
        if (total == 0) {
            return ResponseEntity.status(HttpStatus.CONFLICT).header("X-Export-Count", "0").build();
        }
        try {
            return ResponseEntity.ok(service.submit(req.selections(), req.includePortableViewer(), req.zip(), req.destination(),
                    req.anonymize()));
        } catch (com.vis.graphynext.dicom.store.DbFolderGuard.Rejected e) {
            return ResponseEntity.badRequest().body(java.util.Map.of("error", e.getMessage()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().build();
        }
    }

    @GetMapping("/{jobId}")
    public ResponseEntity<ExportJobService.Status> get(@PathVariable String jobId) {
        ExportJobService.Status s = service.get(jobId);
        return s == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(s);
    }

    @PostMapping("/{jobId}/cancel")
    public ResponseEntity<ExportJobService.Status> cancel(@PathVariable String jobId) {
        ExportJobService.Status s = service.cancel(jobId);
        return s == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(s);
    }
}
