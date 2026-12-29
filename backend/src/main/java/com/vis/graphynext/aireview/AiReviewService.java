/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.settings.OperatorProfile;
import com.vis.graphynext.settings.SettingsService;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;

/** 判断の追記と履歴。操作者は要求からは受けず、この PC の設定から取る。 */
@Service
public class AiReviewService {

    /** 識別の方法: 利用者が自分で入れた名前（認証なし）。 */
    public static final String SELF_DECLARED = "SELF_DECLARED";

    public record ReviewRequest(String seriesInstanceUid, String sopInstanceUid, AiReviewDecision decision,
                                String comment, String revisedSeriesInstanceUid, String revisedSopInstanceUid) {
    }

    private final AiReviewRepository repo;
    private final AiResultService results;
    private final SettingsService settings;

    public AiReviewService(AiReviewRepository repo, AiResultService results, SettingsService settings) {
        this.repo = repo;
        this.results = results;
        this.settings = settings;
    }

    public synchronized AiReviewEntry record(ReviewRequest req) {
        if (req == null || req.decision() == null) {
            throw new IllegalArgumentException("decision は必須です");
        }
        OperatorProfile op = OperatorProfile.from(settings.getAll());
        if (op.name().isEmpty()) {
            throw new IllegalArgumentException("利用者の名前が未設定です");
        }
        // 黙って切らない（別の人・別の所属に読める）
        limit(op.name(), 64, "利用者の名前");
        limit(op.affiliation(), 128, "所属");
        limit(op.role(), 64, "役割");
        String comment = blankToNull(req.comment());
        limit(comment, 2000, "コメント");
        String series = blankToNull(req.seriesInstanceUid());
        if (series == null) {
            throw new IllegalArgumentException("seriesInstanceUid は必須です");
        }
        AiResultService.Target target = results.resolveTarget(series, blankToNull(req.sopInstanceUid()));
        String revisedSeries = blankToNull(req.revisedSeriesInstanceUid());
        String revisedSop = blankToNull(req.revisedSopInstanceUid());
        if (revisedSeries != null || revisedSop != null) {
            if (req.decision() != AiReviewDecision.ACCEPTED_WITH_CHANGES || revisedSeries == null) {
                throw new IllegalArgumentException("直した版は、修正して採用のときに、シリーズと一緒に指定します");
            }
            results.requireStored(revisedSeries, revisedSop);
        }
        if (req.decision() == AiReviewDecision.REVOKED) {
            List<AiReviewEntry> history = history(target.seriesInstanceUid(), target.sopInstanceUid());
            if (history.isEmpty()
                    || AiReviewDecision.REVOKED.name().equals(history.get(history.size() - 1).getDecision())) {
                throw new IllegalArgumentException("取り消す判断がありません");
            }
        }
        return repo.save(new AiReviewEntry(Instant.now(), req.decision(), op.name(), op.affiliation(), op.role(),
                SELF_DECLARED, target.studyInstanceUid(), target.seriesInstanceUid(), target.sopInstanceUid(),
                revisedSeries, revisedSop, comment));
    }

    /** 古い順。引数が null なら絞らない。 */
    public List<AiReviewEntry> history(String seriesUid, String sopUid) {
        List<AiReviewEntry> rows = seriesUid == null
                ? repo.findAllByOrderByIdAsc() : repo.findBySeriesInstanceUidOrderByIdAsc(seriesUid);
        return sopUid == null ? rows : rows.stream().filter(e -> sopUid.equals(e.getSopInstanceUid())).toList();
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.strip();
    }

    private static void limit(String s, int max, String what) {
        if (s != null && s.length() > max) {
            throw new IllegalArgumentException(what + "は " + max + " 文字までです");
        }
    }
}
