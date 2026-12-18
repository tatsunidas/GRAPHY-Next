/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import com.vis.graphynext.plugin.NetworkSpec;
import com.vis.graphynext.plugin.PluginManifest;
import com.vis.graphynext.plugin.PluginRegistry;
import com.vis.graphynext.plugin.net.PluginNetPolicy.Refused;
import com.vis.graphynext.settings.SettingsService;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.util.Map;
import java.util.Optional;

/**
 * プラグインの通信の代行（{@code host.net}）。宣言（{@code network}）の無いプラグイン・利用者が通信先を
 * 許していないプラグインには 403、デスクトップ版以外では 501。断る理由は 400 の {@code error} に、利用者に見せてよい文で入れる。
 */
@RestController
@Profile("standalone")
public class PluginNetController {

    public record NetRequest(String url, String accept, String grantId) {
    }

    public record DownloadRequest(String url, String grantId, PluginNetService.Expect expect) {
    }

    private final PluginRegistry registry;
    private final PluginNetService service;
    private final SettingsService settings;

    public PluginNetController(PluginRegistry registry, PluginNetService service, SettingsService settings) {
        this.registry = registry;
        this.service = service;
        this.settings = settings;
    }

    @PostMapping("/api/plugins/{id}/net/request")
    public ResponseEntity<Object> request(@PathVariable String id, @RequestBody NetRequest req) {
        return with(id, spec -> {
            try {
                return ResponseEntity.ok(service.request(id, spec, req.url(), req.accept(), req.grantId()));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return refused("中断しました");
            } catch (Refused e) {
                return refused(e.getMessage());
            } catch (IOException e) {
                return refused("通信できませんでした");
            }
        });
    }

    @PostMapping("/api/plugins/{id}/net/downloads")
    public ResponseEntity<Object> download(@PathVariable String id, @RequestBody DownloadRequest req) {
        return with(id, spec -> {
            try {
                return ResponseEntity.ok(service.download(id, spec, req.url(), req.grantId(), req.expect()));
            } catch (Refused e) {
                return refused(e.getMessage());
            }
        });
    }

    @GetMapping("/api/plugins/{id}/net/downloads/{jobId}")
    public ResponseEntity<Object> status(@PathVariable String id, @PathVariable String jobId) {
        return with(id, spec -> found(service.get(id, jobId)));
    }

    @PostMapping("/api/plugins/{id}/net/downloads/{jobId}/import")
    public ResponseEntity<Object> importDownload(@PathVariable String id, @PathVariable String jobId) {
        return with(id, spec -> {
            try {
                return found(service.importDownload(id, jobId));
            } catch (Refused e) {
                return refused(e.getMessage());
            }
        });
    }

    @DeleteMapping("/api/plugins/{id}/net/downloads/{jobId}")
    public ResponseEntity<Object> cancel(@PathVariable String id, @PathVariable String jobId) {
        return with(id, spec -> found(service.cancel(id, jobId)));
    }

    private static ResponseEntity<Object> found(Object body) {
        return body == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(body);
    }

    private static ResponseEntity<Object> refused(String message) {
        return ResponseEntity.badRequest().body(Map.of("error", message == null ? "refused" : message));
    }

    private ResponseEntity<Object> with(String id, java.util.function.Function<NetworkSpec, ResponseEntity<Object>> fn) {
        Optional<PluginManifest> m = registry.manifests().stream().filter(x -> id.equals(x.id())).findFirst();
        if (m.isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        if (!registry.localFilesAllowed()) {
            return ResponseEntity.status(501).body(Map.of("error", "desktop-only"));
        }
        if (m.get().network() == null) {
            return ResponseEntity.status(403).body(Map.of("error", "network-not-declared"));
        }
        // 利用者が Electron main の確認ダイアログで許した通信先と、今の宣言が同じときだけ通す
        NetworkSpec spec = m.get().network();
        if (!PluginNetService.consentValue(spec).equals(settings.getAll().get(PluginNetService.CONSENT_PREFIX + id))) {
            return ResponseEntity.status(403).body(Map.of("error", "network-consent-required"));
        }
        return fn.apply(spec);
    }
}
