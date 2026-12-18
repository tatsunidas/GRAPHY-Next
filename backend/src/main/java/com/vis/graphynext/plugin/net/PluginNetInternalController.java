/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import com.vis.graphynext.plugin.PluginManifest;
import com.vis.graphynext.plugin.PluginRegistry;
import com.vis.graphynext.plugin.net.PluginNetPolicy.Refused;
import com.vis.graphynext.settings.SettingsService;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.Optional;

/**
 * プラグインの通信先の同意と、秘密（API キー）を通信の代行に預ける口。{@code /api/internal/**} なので {@code MainChannelFilter} が
 * Electron main だけに開く。秘密の値は main が OS の保護領域から読んで送り、レンダラ・プラグインは通らない。
 * 返すのは引き換えの札（{@code grantId}）だけ。
 */
@RestController
@RequestMapping("/api/internal/plugin-net")
@Profile("standalone")
public class PluginNetInternalController {

    public record GrantRequest(String pluginId, String secret, String value) {
    }

    /** {@code hosts} は main が確認ダイアログに出した通信先。今の宣言と違えば断る（出した後に宣言が変わった）。 */
    public record ConsentRequest(String pluginId, java.util.List<String> hosts, boolean allowed) {
    }

    private final PluginRegistry registry;
    private final PluginNetService service;
    private final SettingsService settings;

    public PluginNetInternalController(PluginRegistry registry, PluginNetService service, SettingsService settings) {
        this.registry = registry;
        this.service = service;
        this.settings = settings;
    }

    /** 利用者が確認ダイアログで通信先を許した（または取り消した）ことを記録する。 */
    @PutMapping("/consent")
    public ResponseEntity<Object> consent(@RequestBody ConsentRequest req) {
        Optional<PluginManifest> m = registry.manifests().stream().filter(x -> x.id().equals(req.pluginId())).findFirst();
        if (m.isEmpty() || m.get().network() == null) {
            return ResponseEntity.notFound().build();
        }
        String key = PluginNetService.CONSENT_PREFIX + req.pluginId();
        if (!req.allowed()) {
            settings.deleteKeys(java.util.List.of(key));
            return ResponseEntity.ok(Map.of("allowed", false));
        }
        if (req.hosts() == null || !new java.util.TreeSet<>(req.hosts()).equals(new java.util.TreeSet<>(m.get().network().hosts()))) {
            return ResponseEntity.status(409).body(Map.of("error", "hosts-changed"));
        }
        settings.putAll(Map.of(key, PluginNetService.consentValue(m.get().network())));
        return ResponseEntity.ok(Map.of("allowed", true));
    }

    @PostMapping("/grants")
    public ResponseEntity<Object> grant(@RequestBody GrantRequest req) {
        Optional<PluginManifest> m = registry.manifests().stream().filter(x -> x.id().equals(req.pluginId())).findFirst();
        if (m.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        try {
            return ResponseEntity.ok(Map.of("grantId", service.grant(req.pluginId(), m.get().network(), req.secret(), req.value())));
        } catch (Refused e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }
}
