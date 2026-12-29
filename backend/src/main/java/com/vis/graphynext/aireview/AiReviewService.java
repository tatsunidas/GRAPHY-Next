/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.aifinding.AiFinding;
import com.vis.graphynext.aifinding.AiFindingRepository;
import com.vis.graphynext.aifinding.AiFindingRun;
import com.vis.graphynext.aifinding.AiFindingRunRepository;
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
                                String comment, String revisedSeriesInstanceUid, String revisedSopInstanceUid,
                                RevisionMetrics revision, Long findingId) {
        /** 修正量の無い指定。 */
        public ReviewRequest(String seriesInstanceUid, String sopInstanceUid, AiReviewDecision decision,
                             String comment, String revisedSeriesInstanceUid, String revisedSopInstanceUid) {
            this(seriesInstanceUid, sopInstanceUid, decision, comment, revisedSeriesInstanceUid,
                    revisedSopInstanceUid, null, null);
        }
    }

    /** 確定したマスクを SEG に保存するまでに直した量。 */
    public record SaveRevisionRequest(String seriesInstanceUid, String sopInstanceUid, RevisionMetrics revision) {
    }

    private final AiReviewRepository repo;
    private final AiMaskRevisionRepository maskRevisions;
    private final AiResultService results;
    private final SettingsService settings;
    private final AiFindingRepository findings;
    private final AiFindingRunRepository runs;

    public AiReviewService(AiReviewRepository repo, AiMaskRevisionRepository maskRevisions, AiResultService results,
                           SettingsService settings, AiFindingRepository findings, AiFindingRunRepository runs) {
        this.findings = findings;
        this.runs = runs;
        this.repo = repo;
        this.maskRevisions = maskRevisions;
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
        AiResultService.Target target;
        if (req.findingId() != null) {
            // 所見への判断の対象は、要求の UID ではなく記録された所見から取る
            if (req.decision() == AiReviewDecision.ACCEPTED_WITH_CHANGES) {
                throw new IllegalArgumentException("所見は採用・却下・取り消しだけです");
            }
            AiFinding finding = findings.findById(req.findingId())
                    .orElseThrow(() -> new IllegalArgumentException("その所見はありません"));
            AiFindingRun run = runs.findById(finding.getRunId())
                    .orElseThrow(() -> new IllegalStateException("所見の実行の記録がありません"));
            target = new AiResultService.Target(run.getStudyInstanceUid(), run.getSeriesInstanceUid(),
                    finding.getSopInstanceUid());
        } else {
            String series = blankToNull(req.seriesInstanceUid());
            if (series == null) {
                throw new IllegalArgumentException("seriesInstanceUid は必須です");
            }
            target = results.resolveTarget(series, blankToNull(req.sopInstanceUid()));
        }
        String revisedSeries = blankToNull(req.revisedSeriesInstanceUid());
        String revisedSop = blankToNull(req.revisedSopInstanceUid());
        if (revisedSeries != null || revisedSop != null) {
            if (req.decision() != AiReviewDecision.ACCEPTED_WITH_CHANGES || revisedSeries == null) {
                throw new IllegalArgumentException("直した版は、修正して採用のときに、シリーズと一緒に指定します");
            }
            results.requireStored(revisedSeries, revisedSop);
        }
        String revision = null;
        if (req.revision() != null) {
            if (revisedSeries == null) {
                throw new IllegalArgumentException("修正量は、直した版と一緒に指定します");
            }
            revision = req.revision().toStoredJson();
        }
        if (req.decision() == AiReviewDecision.REVOKED) {
            List<AiReviewEntry> history = req.findingId() != null
                    ? findingHistory(req.findingId()) : history(target.seriesInstanceUid(), target.sopInstanceUid());
            if (history.isEmpty()
                    || AiReviewDecision.REVOKED.name().equals(history.get(history.size() - 1).getDecision())) {
                throw new IllegalArgumentException("取り消す判断がありません");
            }
        }
        return repo.save(new AiReviewEntry(Instant.now(), req.decision(), op.name(), op.affiliation(), op.role(),
                SELF_DECLARED, target.studyInstanceUid(), target.seriesInstanceUid(), target.sopInstanceUid(),
                revisedSeries, revisedSop, comment, revision, req.findingId()));
    }

    /** AI の結果として保存された SEG に、確定した時点からの修正量を 1 行足す。 */
    public AiMaskRevision recordSaveRevision(SaveRevisionRequest req) {
        if (req == null || req.revision() == null || blankToNull(req.seriesInstanceUid()) == null) {
            throw new IllegalArgumentException("seriesInstanceUid と revision は必須です");
        }
        AiResultService.Target target = results.resolveTarget(req.seriesInstanceUid().strip(),
                blankToNull(req.sopInstanceUid()));
        return maskRevisions.save(new AiMaskRevision(Instant.now(), target.seriesInstanceUid(),
                target.sopInstanceUid(), req.revision().toStoredJson()));
    }

    /** 所見 1 件の記録（古い順）。 */
    public List<AiReviewEntry> findingHistory(Long findingId) {
        return repo.findByFindingIdOrderByIdAsc(findingId);
    }

    /** 保存した DICOM への判断の記録（古い順。所見への判断は含めない）。引数が null なら絞らない。 */
    public List<AiReviewEntry> history(String seriesUid, String sopUid) {
        List<AiReviewEntry> rows = seriesUid == null
                ? repo.findAllByOrderByIdAsc() : repo.findBySeriesInstanceUidOrderByIdAsc(seriesUid);
        return rows.stream()
                .filter(e -> e.getFindingId() == null && (sopUid == null || sopUid.equals(e.getSopInstanceUid())))
                .toList();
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
