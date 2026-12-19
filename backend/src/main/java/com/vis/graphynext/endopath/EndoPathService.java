/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.util.Optional;
import java.util.regex.Pattern;

/**
 * 仮想内視鏡の経路の保管（シリーズ単位）。中身は解釈しない。ここでやるのは
 * ①シリーズ単位の保管 ②版の確認（上書き事故の防止）③明らかに壊れた入力の拒否 だけ。
 */
@Service
public class EndoPathService {

    /** JSON の上限（文字数）。経路は制御点の列なので、これを超えるのは壊れた入力。 */
    static final int MAX_JSON_CHARS = 2 * 1024 * 1024;
    /** DICOM の UID（数字とピリオド、64 文字まで）。 */
    private static final Pattern UID = Pattern.compile("[0-9]+(\\.[0-9]+)*");

    private final EndoPathRepository repository;
    private final ObjectMapper mapper = new ObjectMapper();

    public EndoPathService(EndoPathRepository repository) {
        this.repository = repository;
    }

    @Transactional(readOnly = true)
    public EndoPathDto get(String seriesUid) {
        String key = requireUid(seriesUid);
        // 「まだ無い」は正常。空の器を返す（404 にしない）。
        return repository.findById(key).map(this::toDto).orElseGet(() -> new EndoPathDto(key, null, 0, null, null));
    }

    @Transactional
    public EndoPathDto save(String seriesUid, SaveEndoPathRequest req) {
        String key = requireUid(seriesUid);
        if (req == null || req.json() == null || req.json().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "json が空です");
        }
        if (req.json().length() > MAX_JSON_CHARS) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "json が大きすぎます（上限 " + MAX_JSON_CHARS + " 文字）");
        }
        int counted = countPaths(req.json());
        if (counted != req.pathCount()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "pathCount(" + req.pathCount() + ") が json の本数(" + counted + ") と一致しません");
        }
        Optional<EndoPathDocument> existing = repository.findById(key);
        try {
            if (existing.isEmpty()) {
                if (req.version() != null) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "保存先が存在しません（別のウィンドウが削除した可能性があります）。読み直してください");
                }
                return toDto(repository.saveAndFlush(new EndoPathDocument(key, req.json(), counted)));
            }
            EndoPathDocument d = existing.get();
            if (req.version() == null || !req.version().equals(d.getVersion())) {
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "版が違います（保存済み=" + d.getVersion() + " 要求=" + req.version() + "）。読み直してください");
            }
            d.update(req.json(), counted);
            return toDto(repository.saveAndFlush(d));
        } catch (ObjectOptimisticLockingFailureException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "同時に保存されました。読み直してください", e);
        }
    }

    @Transactional
    public void delete(String seriesUid) {
        String key = requireUid(seriesUid);
        if (repository.existsById(key)) {
            repository.deleteById(key);
        }
    }

    private EndoPathDto toDto(EndoPathDocument d) {
        return new EndoPathDto(d.getSeriesUid(), d.getJson(), d.getPathCount(),
                d.getUpdatedAt() == null ? null : d.getUpdatedAt().toString(), d.getVersion());
    }

    private static String requireUid(String seriesUid) {
        if (seriesUid == null || seriesUid.length() > 64 || !UID.matcher(seriesUid).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "seriesUid が UID の形ではありません");
        }
        return seriesUid;
    }

    /** JSON の {@code paths} 配列の本数。構文検査も兼ねる（壊れた JSON を保管しない）。 */
    private int countPaths(String json) {
        JsonNode paths;
        try {
            paths = mapper.readTree(json).get("paths");
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "json を解析できません", e);
        }
        if (paths == null || !paths.isArray()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "json に paths 配列がありません");
        }
        return paths.size();
    }
}
