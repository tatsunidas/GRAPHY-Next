/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.data;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.plugin.PluginRegistry;
import com.vis.graphynext.settings.SettingsService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * プラグイン向けの、患者に紐づかないデータの口。
 *
 * <ul>
 *   <li>{@code studies/lookup}: Study UID を指定して、この端末に取り込み済みか（シリーズ数・画像数）を返す。
 *       <b>患者情報は返さない</b>（UID を知っている相手に、有無と件数だけ）。</li>
 *   <li>{@code settings}: プラグイン全体の設定（JSON オブジェクト 1 つ）。秘密は入れない（秘密は Electron main の保護領域）。</li>
 * </ul>
 */
@RestController
public class PluginDataController {

    static final int MAX_UIDS = 500;
    static final int MAX_UID = 64;
    static final int MAX_SETTINGS_CHARS = 64 * 1024;
    /** 設定の置き場のキー。プラグインを削除しても消さない（入れ直しで戻る）。 */
    public static final String SETTINGS_PREFIX = "plugin.settings.";

    public record LookupRequest(List<String> studyInstanceUIDs) {
    }

    public record StudyPresence(String studyInstanceUID, boolean present, long series, long instances) {
    }

    public record SeriesLookupRequest(List<String> seriesInstanceUIDs) {
    }

    public record SeriesPresence(String seriesInstanceUID, boolean present, long instances) {
    }

    private final PluginRegistry registry;
    private final DicomInstanceRepository instances;
    private final SettingsService settings;
    private final ObjectMapper mapper;

    public PluginDataController(PluginRegistry registry, DicomInstanceRepository instances, SettingsService settings,
                                ObjectMapper mapper) {
        this.registry = registry;
        this.instances = instances;
        this.settings = settings;
        this.mapper = mapper;
    }

    @PostMapping("/api/plugins/{id}/studies/lookup")
    public ResponseEntity<Object> lookup(@PathVariable String id, @RequestBody LookupRequest req) {
        if (unknown(id)) return ResponseEntity.notFound().build();
        if (!registry.localFilesAllowed()) return ResponseEntity.status(501).body(Map.of("error", "desktop-only"));
        if (req == null || req.studyInstanceUIDs() == null || req.studyInstanceUIDs().size() > MAX_UIDS) {
            return ResponseEntity.badRequest().body(Map.of("error", "invalid-uids"));
        }
        Set<String> uids = new LinkedHashSet<>();
        for (String u : req.studyInstanceUIDs()) {
            if (u == null || !u.matches("[0-9.]{1," + MAX_UID + "}")) {
                return ResponseEntity.badRequest().body(Map.of("error", "invalid-uid"));
            }
            uids.add(u);
        }
        List<StudyPresence> out = new ArrayList<>();
        for (String u : uids) {
            long n = instances.countByStudyInstanceUid(u);
            out.add(new StudyPresence(u, n > 0, n > 0 ? instances.countSeriesByStudyInstanceUid(u) : 0, n));
        }
        return ResponseEntity.ok(Map.of("studies", out));
    }

    /** シリーズが保管庫にあるかを、Series Instance UID で照会する。返すのは有無と枚数だけ（患者情報は返さない）。 */
    @PostMapping("/api/plugins/{id}/series/lookup")
    public ResponseEntity<Object> lookupSeries(@PathVariable String id, @RequestBody SeriesLookupRequest req) {
        if (unknown(id)) return ResponseEntity.notFound().build();
        if (!registry.localFilesAllowed()) return ResponseEntity.status(501).body(Map.of("error", "desktop-only"));
        if (req == null || req.seriesInstanceUIDs() == null || req.seriesInstanceUIDs().size() > MAX_UIDS) {
            return ResponseEntity.badRequest().body(Map.of("error", "invalid-uids"));
        }
        Set<String> uids = new LinkedHashSet<>();
        for (String u : req.seriesInstanceUIDs()) {
            if (u == null || !u.matches("[0-9.]{1," + MAX_UID + "}")) {
                return ResponseEntity.badRequest().body(Map.of("error", "invalid-uid"));
            }
            uids.add(u);
        }
        List<SeriesPresence> out = new ArrayList<>();
        for (String u : uids) {
            long n = instances.countBySeriesInstanceUid(u);
            out.add(new SeriesPresence(u, n > 0, n));
        }
        return ResponseEntity.ok(Map.of("series", out));
    }

    @GetMapping("/api/plugins/{id}/settings")
    public ResponseEntity<Object> getSettings(@PathVariable String id) throws java.io.IOException {
        if (unknown(id)) return ResponseEntity.notFound().build();
        String raw = settings.getAll().get(SETTINGS_PREFIX + id);
        return ResponseEntity.ok(raw == null || raw.isBlank() ? mapper.createObjectNode() : mapper.readTree(raw));
    }

    @PutMapping("/api/plugins/{id}/settings")
    public ResponseEntity<Object> putSettings(@PathVariable String id, @RequestBody JsonNode body) {
        if (unknown(id)) return ResponseEntity.notFound().build();
        if (body == null || !body.isObject()) {
            return ResponseEntity.badRequest().body(Map.of("error", "settings-must-be-object"));
        }
        String raw = body.toString();
        if (raw.length() > MAX_SETTINGS_CHARS) {
            return ResponseEntity.badRequest().body(Map.of("error", "settings-too-large"));
        }
        settings.putAll(Map.of(SETTINGS_PREFIX + id, raw));
        return ResponseEntity.ok(body);
    }

    private boolean unknown(String id) {
        return registry.manifests().stream().noneMatch(m -> id.equals(m.id()));
    }
}
