/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.bulk;

import com.vis.graphynext.dbtransfer.DbTransferController;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

/**
 * 検査の一括操作（standalone のみ）。移動・コピーは、1 件の転送（{@code /api/db-transfer}）と同じく
 * この PC からの要求だけを受ける。
 */
@RestController
@Profile("standalone")
@RequestMapping("/api/dbadmin/bulk")
public class BulkOperationController {

    private final BulkOperationService service;

    public BulkOperationController(BulkOperationService service) {
        this.service = service;
    }

    public record PreflightRequest(String operation, List<String> studyUids) {
    }

    public record StartRequest(String previewId, List<String> excludeReasons, String targetFolder) {
    }

    @PostMapping("/preflight")
    public BulkOperationService.Preview preflight(@RequestBody PreflightRequest req, HttpServletRequest http) {
        BulkOperationService.Operation op = operation(req.operation());
        requireLocalForTransfer(op, http);
        return service.preflight(op, req.studyUids());
    }

    @PostMapping("/jobs")
    public BulkOperationService.Status start(@RequestBody StartRequest req, HttpServletRequest http) {
        requireLocalForTransfer(service.operationOf(req.previewId()), http);
        try {
            return service.start(req.previewId(), req.excludeReasons(), req.targetFolder());
        } catch (IllegalStateException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, e.getMessage(), e);
        }
    }

    @GetMapping("/jobs/{jobId}")
    public BulkOperationService.Status get(@PathVariable String jobId) {
        return found(service.get(jobId));
    }

    @PostMapping("/jobs/{jobId}/cancel")
    public BulkOperationService.Status cancel(@PathVariable String jobId) {
        return found(service.cancel(jobId));
    }

    private static BulkOperationService.Status found(BulkOperationService.Status s) {
        if (s == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "job-not-found");
        }
        return s;
    }

    private static BulkOperationService.Operation operation(String name) {
        for (BulkOperationService.Operation op : BulkOperationService.Operation.values()) {
            if (op.name().equals(name)) {
                return op;
            }
        }
        throw new IllegalArgumentException("bad-operation");
    }

    private static void requireLocalForTransfer(BulkOperationService.Operation op, HttpServletRequest http) {
        if (op == BulkOperationService.Operation.move || op == BulkOperationService.Operation.copy) {
            DbTransferController.requireLoopback(http);
        }
    }
}
