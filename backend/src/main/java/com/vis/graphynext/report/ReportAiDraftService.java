/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * AI の下書き。外部へは送らない（送信は Electron main の確認の窓を通る）。ここは返った文の根拠を確かめ、
 * 人が選んだ文だけを本文に入れ、経緯を追記する。
 */
@Service
public class ReportAiDraftService {

    private static final int MAX_REPLY = 200_000;

    public record Image(String sopInstanceUid, Integer frameNumber) {
    }

    public record ReceiveRequest(String replyText, List<Image> images, String instruction, String providerLabel,
            String model, String endpointHost, String editedBy) {
    }

    public record SentenceDto(int index, String text, Integer image, double[] box, String problem) {
    }

    public record Received(long draftId, List<SentenceDto> sentences) {
    }

    /** @param indices 人が選んだ文 @param bodyMarkdown 画面の今の本文 */
    public record AdoptRequest(List<Integer> indices, String bodyMarkdown, String lang, String editedBy) {
    }

    public record HistoryRow(Instant at, String operator, String providerLabel, String model, int imageCount,
            int total, List<String> sentences) {
    }

    private final ReportAiDraftRepository repo;
    private final ReportService reports;
    private final ObjectMapper mapper = new ObjectMapper();

    public ReportAiDraftService(ReportAiDraftRepository repo, ReportService reports) {
        this.repo = repo;
        this.reports = reports;
    }

    @Transactional
    public Received receive(String reportId, ReceiveRequest req) {
        Report r = editable(reportId, req == null ? null : req.editedBy());
        if (req.images() == null || req.images().isEmpty() || req.replyText() == null
                || req.replyText().length() > MAX_REPLY) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "送った画像と返答が必要です");
        }
        for (Image i : req.images()) {
            boolean key = i != null && r.getKeyImages().stream().anyMatch(k ->
                    k.getSopInstanceUid().equals(i.sopInstanceUid()) && Objects.equals(k.getFrameNumber(), i.frameNumber()));
            if (!key) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "このレポートのキー画像ではありません");
            }
        }
        List<AiDraftReply.Sentence> parsed = AiDraftReply.parse(mapper, req.replyText(), req.images().size());
        List<SentenceDto> sentences = parsed.stream().map(s -> new SentenceDto(s.index(), s.text(), s.image(), s.box(),
                s.problem() == null ? null : s.problem().name())).toList();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("instruction", req.instruction());
        payload.put("images", req.images());
        payload.put("reply", req.replyText());
        payload.put("sentences", sentences);
        ReportAiDraft row = repo.save(new ReportAiDraft(reportId, ReportAiDraft.Kind.RECEIVED, operator(req.editedBy()),
                null, cut(req.providerLabel(), 200), cut(req.model(), 120), cut(req.endpointHost(), 200),
                req.images().size(), json(payload)));
        return new Received(row.getId(), sentences);
    }

    @Transactional
    public ReportDto adopt(String reportId, long draftId, AdoptRequest req) {
        Report r = editable(reportId, req == null ? null : req.editedBy());
        ReportAiDraft draft = repo.findById(draftId)
                .filter(d -> d.getKind() == ReportAiDraft.Kind.RECEIVED && d.getReportId().equals(reportId))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "その下書きはありません"));
        if (req.indices() == null || req.indices().isEmpty() || req.bodyMarkdown() == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "入れる文を選んでください");
        }
        JsonNode stored = read(draft.getPayload()).path("sentences");
        Set<Integer> chosen = new LinkedHashSet<>();
        for (Integer i : req.indices().stream().filter(Objects::nonNull).sorted().toList()) {
            if (i < 0 || i >= stored.size()) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "その文はありません");
            }
            chosen.add(i);
        }
        // 入れる文は画面の指定ではなく、記録した下書きから取る
        List<String> texts = chosen.stream().map(i -> stored.get(i).path("text").asText()).toList();
        r.setBodyMarkdown(FindingsSection.insert(req.bodyMarkdown(), texts));
        r.setAiDraftLang("en".equals(req.lang()) ? "en" : "ja");
        r.setUpdatedAt(Instant.now());
        List<Map<String, Object>> adopted = new ArrayList<>();
        for (Integer i : chosen) {
            adopted.add(Map.of("index", i, "text", stored.get(i).path("text").asText()));
        }
        repo.save(new ReportAiDraft(reportId, ReportAiDraft.Kind.ADOPTED, operator(req.editedBy()), draftId,
                draft.getProviderLabel(), draft.getModel(), draft.getEndpointHost(), draft.getImageCount(),
                json(Map.of("sentences", adopted, "total", stored.size()))));
        return reports.toDto(r);
    }

    @Transactional(readOnly = true)
    public List<HistoryRow> history(String reportId) {
        return repo.findByReportIdOrderByIdAsc(reportId).stream()
                .filter(d -> d.getKind() == ReportAiDraft.Kind.ADOPTED)
                .map(d -> {
                    JsonNode p = read(d.getPayload());
                    List<String> texts = new ArrayList<>();
                    p.path("sentences").forEach(s -> texts.add(s.path("text").asText()));
                    return new HistoryRow(d.getRecordedAt(), d.getOperator(), d.getProviderLabel(), d.getModel(),
                            d.getImageCount(), p.path("total").asInt(), texts);
                })
                .toList();
    }

    /** 確定する。下書きを使ったレポートは、確定した本文（直した後の文章）も追記する。 */
    @Transactional
    public ReportDto finalizeReport(String reportId) throws IOException {
        ReportDto dto = reports.finalizeReport(reportId);
        Report r = reports.findOr404(reportId);
        if (r.getAiDraftLang() != null) {
            repo.save(new ReportAiDraft(reportId, ReportAiDraft.Kind.FINALIZED, operator(r.getLockedBy()), null,
                    null, null, null, 0, json(Map.of("bodyMarkdown", Objects.toString(r.getBodyMarkdown(), "")))));
        }
        return dto;
    }

    private Report editable(String reportId, String editedBy) {
        Report r = reports.findOr404(reportId);
        if (r.getStatus() != ReportStatus.DRAFT) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "確定済みレポートは編集できません");
        }
        reports.requireLockHeldBy(r, editedBy);
        return r;
    }

    private static String operator(String name) {
        return name == null || name.isBlank() ? null : cut(name.strip(), 200);
    }

    private static String cut(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }

    private String json(Object o) {
        try {
            return mapper.writeValueAsString(o);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private JsonNode read(String json) {
        try {
            return mapper.readTree(json);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }
}
