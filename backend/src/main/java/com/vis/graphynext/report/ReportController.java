/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * レポート REST（`fw/report-design.md` R1: データモデル＋CRUD、R2: 確定/SR化）。
 *
 * <ul>
 *   <li>{@code GET /api/reports?studyUid=|patientId=} … 一覧（要約）</li>
 *   <li>{@code GET /api/reports/study-counts?studyUids=a,b} … MainScreen 一覧用の件数集計</li>
 *   <li>{@code GET /api/reports/{id}} … 詳細（本文・参加者・キー画像を含む）</li>
 *   <li>{@code POST /api/reports} … 新規下書き作成</li>
 *   <li>{@code PUT /api/reports/{id}} … 下書き保存（本文/参加者/キー画像）</li>
 *   <li>{@code DELETE /api/reports/{id}} … 下書き削除（確定済みは 409）</li>
 *   <li>{@code POST /api/reports/{id}/lock} / {@code /unlock} … 編集ロック</li>
 *   <li>{@code POST /api/reports/{id}/finalize} … Comprehensive SR として確定</li>
 *   <li>{@code GET /api/reports/{id}/ai-drafts} … AI の下書きを本文に入れた履歴</li>
 *   <li>{@code POST /api/reports/{id}/ai-drafts} … 返った下書きの根拠を確かめて記録（外部へは送らない）</li>
 *   <li>{@code POST /api/reports/{id}/ai-drafts/{draftId}/adopt} … 人が選んだ文だけを本文に入れる</li>
 * </ul>
 *
 * <p>KO（Key Object Selection）生成はフェーズ3で追加する。
 */
@RestController
@RequestMapping("/api/reports")
public class ReportController {

    private final ReportService service;

    private final ReportPdfService pdfService;

    private final ReportAiDraftService aiDrafts;

    public ReportController(ReportService service, ReportPdfService pdfService, ReportAiDraftService aiDrafts) {
        this.aiDrafts = aiDrafts;
        this.service = service;
        this.pdfService = pdfService;
    }

    @GetMapping
    public List<ReportSummaryDto> list(
            @RequestParam(required = false) String studyUid,
            @RequestParam(required = false) String patientId) {
        if (studyUid != null && !studyUid.isBlank()) {
            return service.listByStudy(studyUid);
        }
        if (patientId != null && !patientId.isBlank()) {
            return service.listByPatient(patientId);
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "studyUid または patientId が必要です");
    }

    @GetMapping("/study-counts")
    public List<StudyReportCountDto> studyCounts(@RequestParam String studyUids) {
        List<String> ids = new ArrayList<>();
        for (String s : studyUids.split(",")) {
            if (!s.isBlank()) {
                ids.add(s.trim());
            }
        }
        return service.studyCounts(ids);
    }

    /**
     * 「キー画像のみ」の書き出し・送信の対象（SOP とシリーズ）。確定済みと、既定では下書きのキー画像の和集合。
     */
    @GetMapping("/key-images")
    public ReportService.KeyImageSet keyImages(@RequestParam String studyUid,
                                               @RequestParam(defaultValue = "true") boolean includeDraft) {
        return service.keyImageSet(studyUid, includeDraft);
    }

    @GetMapping("/{id}")
    public ReportDto get(@PathVariable String id) {
        return service.get(id);
    }

    @PostMapping
    public ReportDto create(@RequestBody CreateReportRequest req) {
        return service.create(req);
    }

    @PutMapping("/{id}")
    public ReportDto update(@PathVariable String id, @RequestBody UpdateReportRequest req) {
        return service.update(id, req);
    }

    @DeleteMapping("/{id}")
    public void delete(@PathVariable String id) {
        service.delete(id);
    }

    @PostMapping("/{id}/lock")
    public ReportDto lock(@PathVariable String id, @RequestBody LockRequest req) {
        return service.lock(id, req.lockedBy());
    }

    @PostMapping("/{id}/unlock")
    public ReportDto unlock(@PathVariable String id, @RequestBody LockRequest req) {
        return service.unlock(id, req.lockedBy());
    }

    @PostMapping("/{id}/finalize")
    public ReportDto finalizeReport(@PathVariable String id) {
        try {
            return aiDrafts.finalizeReport(id);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "SR の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    @GetMapping("/{id}/ai-drafts")
    public List<ReportAiDraftService.HistoryRow> aiDraftHistory(@PathVariable String id) {
        return aiDrafts.history(id);
    }

    @PostMapping("/{id}/ai-drafts")
    public ReportAiDraftService.Received aiDraftReceive(@PathVariable String id,
            @RequestBody ReportAiDraftService.ReceiveRequest req) {
        return aiDrafts.receive(id, req);
    }

    @PostMapping("/{id}/ai-drafts/{draftId}/adopt")
    public ReportDto aiDraftAdopt(@PathVariable String id, @PathVariable long draftId,
            @RequestBody ReportAiDraftService.AdoptRequest req) {
        return aiDrafts.adopt(id, draftId, req);
    }

    @GetMapping("/{id}/pdf-info")
    public ReportPdfService.PdfInfo pdfInfo(@PathVariable String id) {
        try {
            return pdfService.info(id);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "検査の情報を読めません: " + e.getMessage(), e);
        }
    }

    @PostMapping("/{id}/pdf")
    public ReportDto savePdf(@PathVariable String id, @RequestBody PdfRequest req) {
        try {
            return pdfService.save(id, req.pdfBase64());
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "PDF の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    public record PdfRequest(String pdfBase64) {
    }

    public record LockRequest(String lockedBy) {
    }
}
