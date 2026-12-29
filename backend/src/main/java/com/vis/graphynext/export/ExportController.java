/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/**
 * Export: 選択シリーズを DICOM 交換メディア（PS3.10）形式の ZIP として配信する。
 *
 * <p>{@code POST /api/export/zip}。本文に {@link ExportService.Selection} の配列とオプションを渡す。
 * 一時 ZIP を生成し {@code Content-Disposition: attachment} でストリーム後に削除する。
 */
@RestController
@RequestMapping("/api/export")
public class ExportController {

    /** この処理が読んでいる検査（一括の削除・移動と、自動削除から守る）。手で組み立てた場合は自前の入れ物。 */
    private com.vis.graphynext.activity.BusyStudies busy = new com.vis.graphynext.activity.BusyStudies();

    @org.springframework.beans.factory.annotation.Autowired
    void setBusyStudies(com.vis.graphynext.activity.BusyStudies busy) {
        this.busy = busy;
    }

    private static final Logger log = LoggerFactory.getLogger(ExportController.class);
    private static final MediaType ZIP = MediaType.parseMediaType("application/zip");

    private final ExportService service;

    public ExportController(ExportService service) {
        this.service = service;
    }

    /** リクエスト本文。 */
    public record ExportRequest(
            List<ExportService.Selection> selections,
            boolean includeDicomDir,
            boolean includePortableViewer,
            boolean includeReadme,
            ExportService.Anonymize anonymize) {

        public ExportRequest(List<ExportService.Selection> selections, boolean includeDicomDir,
                boolean includePortableViewer, boolean includeReadme) {
            this(selections, includeDicomDir, includePortableViewer, includeReadme, null);
        }
    }

    public record PlanRequest(List<ExportService.Selection> selections) {}

    /** 匿名化して書き出すと何件入り、何件除くか（書き出す前に画面に出す）。 */
    @PostMapping("/anonymize-plan")
    public ResponseEntity<ExportService.AnonymizePlan> anonymizePlan(@RequestBody PlanRequest req) {
        if (req.selections() == null || req.selections().isEmpty()) {
            return ResponseEntity.badRequest().build();
        }
        try (com.vis.graphynext.activity.BusyStudies.Hold hold = busy.hold(
                req.selections().stream().map(ExportService.Selection::studyUid).toList())) {
            return ResponseEntity.ok(service.anonymizePlan(req.selections()));
        }
    }

    @PostMapping("/zip")
    public ResponseEntity<StreamingResponseBody> zip(@RequestBody ExportRequest req) throws IOException {
        if (req.selections() == null || req.selections().isEmpty()
                || req.selections().stream().allMatch(s -> s.seriesUids() == null || s.seriesUids().isEmpty())) {
            return ResponseEntity.badRequest().build();
        }
        // ストリーミングは 1 バイト流したらステータスを変えられず、0 件でも「正常な空 ZIP」が返る。先に数えて弾く。
        if (service.countInstances(req.selections()) == 0) {
            return ResponseEntity.status(org.springframework.http.HttpStatus.CONFLICT).header("X-Export-Count", "0").build();
        }
        // 匿名化して 1 件も残らないときは、流し始める前に断る（上の 0 件と同じ理由）。
        if (req.anonymize() != null && service.anonymizePlan(req.selections()).included() == 0) {
            return ResponseEntity.status(org.springframework.http.HttpStatus.CONFLICT).header("X-Export-Count", "0").build();
        }
        ExportService.Options opts = new ExportService.Options(
                req.includeDicomDir(), req.includePortableViewer(), req.includeReadme(), req.anonymize());
        ExportService.BuildResult result;
        try (com.vis.graphynext.activity.BusyStudies.Hold hold = busy.hold(
                req.selections().stream().map(ExportService.Selection::studyUid).toList())) {
            result = service.buildZip(req.selections(), opts);
        }
        Path zip = result.zip();
        long size = Files.size(zip);
        String filename = exportFilename(result.patientIds());

        StreamingResponseBody body = out -> {
            try {
                service.streamAndDelete(zip, out);
            } catch (IOException e) {
                log.warn("export: ストリーム中断", e);
                Files.deleteIfExists(zip);
                throw e;
            }
        };
        return ResponseEntity.ok()
                .contentType(ZIP)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                .header(HttpHeaders.CONTENT_LENGTH, String.valueOf(size))
                .body(body);
    }

    /**
     * 保存ファイル名末尾に患者 ID を含める。1 名なら {@code graphy-export_<pid>.zip}、
     * 複数なら {@code graphy-export_<pid>_+N.zip}。ファイル名に使えない文字は {@code _} へ置換。
     */
    static String exportFilename(List<String> patientIds) {
        return exportBaseName(patientIds) + ".zip";
    }

    /**
     * デスクトップのフォルダ出力名（ZIP 化しても同じ名前）。単一患者は患者 ID そのもの、
     * 複数患者・患者 ID なしは従来の {@code graphy-export_...}。
     */
    static String outputName(List<String> patientIds) {
        List<String> clean = patientIds == null ? List.of()
                : patientIds.stream().filter(p -> p != null && !p.isBlank()).map(ExportController::sanitize)
                        .filter(s -> !s.isEmpty()).toList();
        return clean.size() == 1 ? clean.get(0) : exportBaseName(patientIds);
    }

    /** 拡張子なしの従来名。 */
    static String exportBaseName(List<String> patientIds) {
        List<String> clean = patientIds == null ? List.of()
                : patientIds.stream()
                        .filter(p -> p != null && !p.isBlank())
                        .map(ExportController::sanitize)
                        .filter(s -> !s.isEmpty())
                        .toList();
        if (clean.isEmpty()) {
            return "graphy-export";
        }
        if (clean.size() == 1) {
            return "graphy-export_" + clean.get(0);
        }
        return "graphy-export_" + clean.get(0) + "_+" + (clean.size() - 1);
    }

    private static String sanitize(String s) {
        // ファイル名・ヘッダで安全な文字のみ残す（ASCII 英数字と . _ -）
        String t = s.replaceAll("[^0-9A-Za-z._-]", "_");
        return t.length() <= 64 ? t : t.substring(0, 64);
    }
}
