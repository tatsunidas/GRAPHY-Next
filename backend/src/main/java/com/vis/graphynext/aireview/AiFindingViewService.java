/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.aifinding.AiFinding;
import com.vis.graphynext.aifinding.AiFindingRepository;
import com.vis.graphynext.aifinding.AiFindingRun;
import com.vis.graphynext.aifinding.AiFindingRunRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** 記録された所見と、1 件ごとの現在の判断。検査ごとの件数もここで数える。 */
@Service
public class AiFindingViewService {

    public static final String UNREVIEWED = "UNREVIEWED";

    /**
     * @param status {@code UNREVIEWED} か、最後の判断（取り消しの後は {@code UNREVIEWED}）
     * @param latest 最後の行（取り消しを含む。無ければ null）
     */
    public record Finding(Long id, Long runId, int findingIndex, String className, Double probability, String shape,
                          String points, String sopInstanceUid, Integer frameNumber, Boolean needsReview, String note,
                          String status, AiReviewEntry latest) {
    }

    public record Run(Long id, Instant recordedAt, String pluginId, String pluginVersion, String modelId,
                      String modelName, String modelVersion, String weightsSha256, String studyInstanceUid,
                      String seriesInstanceUid, int findingCount, List<Finding> findings) {
    }

    /** 一覧に出す、未確認の所見 1 件。 */
    public record Top(Long findingId, String className, Double probability, String modelName, String modelVersion) {
    }

    /**
     * 所見の実行の記録がある検査だけに作る（記録の無い検査は 0 件ではない）。
     *
     * @param needsReview 未確認のうち、モデルが「要確認」の印を付けた件数。印を返すモデルの所見が 1 件も無ければ null
     */
    public record StudySummary(String studyInstanceUid, int findingCount, int unreviewed, int accepted, int rejected,
                               Integer needsReview, Top top) {
    }

    private final AiFindingRunRepository runs;
    private final AiFindingRepository findings;
    private final AiReviewRepository reviews;
    private final DicomInstanceRepository instances;

    public AiFindingViewService(AiFindingRunRepository runs, AiFindingRepository findings, AiReviewRepository reviews,
                                DicomInstanceRepository instances) {
        this.instances = instances;
        this.runs = runs;
        this.findings = findings;
        this.reviews = reviews;
    }

    /** 古い順。引数が null なら絞らない。 */
    @Transactional(readOnly = true)
    public List<Run> list(String studyUid, String seriesUid) {
        List<AiFindingRun> rows = seriesUid != null ? runs.findBySeriesInstanceUidOrderByIdAsc(seriesUid)
                : studyUid != null ? runs.findByStudyInstanceUidOrderByIdAsc(studyUid) : runs.findAllByOrderByIdAsc();
        if (studyUid != null) {
            rows = rows.stream().filter(r -> studyUid.equals(r.getStudyInstanceUid())).toList();
        }
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<Long, AiReviewEntry> latest = new HashMap<>();
        for (AiReviewEntry e : reviews.findByFindingIdIsNotNullOrderByIdAsc()) {
            latest.put(e.getFindingId(), e);
        }
        Map<Long, List<AiFinding>> byRun = findings
                .findByRunIdInOrderByRunIdAscFindingIndexAsc(rows.stream().map(AiFindingRun::getId).toList())
                .stream().collect(Collectors.groupingBy(AiFinding::getRunId));
        return rows.stream().map(r -> new Run(r.getId(), r.getRecordedAt(), r.getPluginId(), r.getPluginVersion(),
                r.getModelId(), r.getModelName(), r.getModelVersion(), r.getWeightsSha256(), r.getStudyInstanceUid(),
                r.getSeriesInstanceUid(), r.getFindingCount(),
                byRun.getOrDefault(r.getId(), List.of()).stream().map(f -> view(f, latest.get(f.getId()))).toList()))
                .toList();
    }

    /** 今ある検査の分だけ。所見は追記だけで残るので、削除した検査の分は数えない。 */
    @Transactional(readOnly = true)
    public List<StudySummary> summaries() {
        Set<String> stored = instances.findStudyHeaders().stream()
                .map(DicomInstanceRepository.StudyHeader::getStudyInstanceUid).collect(Collectors.toSet());
        Map<String, List<Run>> byStudy = new LinkedHashMap<>();
        for (Run r : list(null, null)) {
            byStudy.computeIfAbsent(r.studyInstanceUid(), k -> new ArrayList<>()).add(r);
        }
        return byStudy.entrySet().stream().filter(e -> stored.contains(e.getKey()))
                .map(e -> summary(e.getKey(), e.getValue())).toList();
    }

    private static StudySummary summary(String study, List<Run> rows) {
        int count = 0;
        int unreviewed = 0;
        int accepted = 0;
        int rejected = 0;
        int needs = 0;
        boolean marked = false;
        record Candidate(Run run, Finding finding) {
        }
        List<Candidate> open = new ArrayList<>();
        for (Run r : rows) {
            for (Finding f : r.findings()) {
                count++;
                marked |= f.needsReview() != null;
                if (UNREVIEWED.equals(f.status())) {
                    unreviewed++;
                    open.add(new Candidate(r, f));
                    if (Boolean.TRUE.equals(f.needsReview())) {
                        needs++;
                    }
                } else if (AiReviewDecision.ACCEPTED.name().equals(f.status())) {
                    accepted++;
                } else {
                    rejected++;
                }
            }
        }
        // 確率はモデルごとに尺度が違うので、比べるのは同じ実行の中だけ: 印あり → 新しい実行 → その中の確率
        Top top = open.stream()
                .min(Comparator.comparing((Candidate c) -> !Boolean.TRUE.equals(c.finding().needsReview()))
                        .thenComparing(c -> -c.run().id())
                        .thenComparing(c -> c.finding().probability() == null ? 1.0 : -c.finding().probability()))
                .map(c -> new Top(c.finding().id(), c.finding().className(), c.finding().probability(),
                        c.run().modelName(), c.run().modelVersion()))
                .orElse(null);
        return new StudySummary(study, count, unreviewed, accepted, rejected,
                count > 0 && !marked ? null : needs, top);
    }

    private static Finding view(AiFinding f, AiReviewEntry e) {
        String status = e == null || AiReviewDecision.REVOKED.name().equals(e.getDecision()) ? UNREVIEWED : e.getDecision();
        return new Finding(f.getId(), f.getRunId(), f.getFindingIndex(), f.getClassName(), f.getProbability(),
                f.getShape(), f.getPoints(), f.getSopInstanceUid(), f.getFrameNumber(), f.getNeedsReview(), f.getNote(),
                status, e);
    }
}
