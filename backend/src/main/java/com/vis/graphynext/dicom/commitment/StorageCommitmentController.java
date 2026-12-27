/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.util.List;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** 保管の確認（Storage Commitment）の台帳。画面が「保管の確約あり／失敗あり／未応答」を出すために読む。 */
@RestController
@RequestMapping("/api/dicom/storage-commitments")
public class StorageCommitmentController {

    private final StorageCommitmentService service;

    public StorageCommitmentController(StorageCommitmentService service) {
        this.service = service;
    }

    /** 新しい順に最大 100 件。 */
    @GetMapping
    public List<StorageCommitmentService.View> recent() {
        return service.recent();
    }

    @GetMapping("/{transactionUid}")
    public StorageCommitmentService.View get(@PathVariable String transactionUid) {
        return service.get(transactionUid)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "その保管の確認はありません"));
    }
}
