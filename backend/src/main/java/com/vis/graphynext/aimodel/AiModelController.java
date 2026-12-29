/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aimodel;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * <ul>
 *   <li>{@code GET /api/ai-models} … 台帳</li>
 *   <li>{@code GET /api/ai-models/check?pluginId=&modelId=&version=&weightsSha256=} … 使ってよいか</li>
 *   <li>{@code POST /api/ai-models/host-check} … 本体が使うモデルを台帳に載せて、使ってよいかを返す</li>
 *   <li>{@code PUT /api/ai-models/confirmation} … 利用者の確認（更新後の台帳を返す）</li>
 *   <li>{@code PUT /api/ai-models/policy} … 「確認済みだけ使う」の切り替え</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/ai-models")
public class AiModelController {

    private final AiModelService service;

    public AiModelController(AiModelService service) {
        this.service = service;
    }

    @GetMapping
    public AiModelService.Ledger ledger() {
        return service.ledger();
    }

    @GetMapping("/check")
    public AiModelService.Check check(@RequestParam String pluginId, @RequestParam String modelId,
                                      @RequestParam String version,
                                      @RequestParam(required = false) String weightsSha256) {
        return service.check(pluginId, modelId, version, weightsSha256);
    }

    public record HostModel(String providerId, String providerLabel, String model) {
    }

    @PostMapping("/host-check")
    public AiModelService.Declared hostCheck(@RequestBody HostModel m) {
        return service.checkHostModel(m.providerId(), m.providerLabel(), m.model());
    }

    @PutMapping("/confirmation")
    public AiModelService.Ledger confirm(@RequestBody AiModelService.ConfirmRequest request) {
        service.confirm(request);
        return service.ledger();
    }

    @PutMapping("/policy")
    public AiModelService.Ledger policy(@RequestBody Map<String, Boolean> body) {
        Boolean only = body.get("confirmedOnly");
        if (only == null) {
            throw new IllegalArgumentException("confirmedOnly は必須です");
        }
        service.setConfirmedOnly(only);
        return service.ledger();
    }
}
