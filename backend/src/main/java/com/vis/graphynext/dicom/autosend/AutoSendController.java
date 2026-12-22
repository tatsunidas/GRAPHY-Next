/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.autosend;

import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 自動返送の状態と操作（standalone のみ）。送信先の選択は設定 {@code dicom.autoSend.aeTitle}（汎用の設定 API）で行う。 */
@RestController
@Profile("standalone")
@RequestMapping("/api/dicom/auto-send")
public class AutoSendController {

    private final AutoSendService service;

    public AutoSendController(AutoSendService service) {
        this.service = service;
    }

    @GetMapping("/status")
    public AutoSendService.Status status() {
        return service.status();
    }

    @PostMapping("/retry")
    public Map<String, Object> retry() {
        return Map.of("requeued", service.retryNow());
    }

    @PostMapping("/clear")
    public Map<String, Object> clear() {
        return Map.of("removed", service.clear());
    }
}
