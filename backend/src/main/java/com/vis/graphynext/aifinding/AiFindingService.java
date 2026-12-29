/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aifinding;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * 所見の追記と読み出し。画像の範囲の検査は本体の画面側（{@code pluginFindingsApi}）がするので、ここは形・値の範囲・
 * シリーズとの対応を確かめる。1 件でも外れたら何も書かない。
 */
@Service
public class AiFindingService {

    public static final int MAX_FINDINGS = 1000;
    public static final int MAX_CLASSES = 500;
    public static final int MAX_REGION_POINTS = 500;
    private static final Pattern SHA = Pattern.compile("^[0-9a-fA-F]{64}$");

    public record Model(String modelId, String name, String version, String weightsSha256) {
    }

    public record Finding(String className, Double probability, String shape, List<List<Double>> points,
                          String sopInstanceUid, Integer frameNumber, Boolean needsReview, String note) {
    }

    public record RecordRequest(String studyUid, String seriesUid, Model model, List<String> allowedClasses,
                                List<Finding> findings) {
    }

    public record Run(Long id, Instant recordedAt, String pluginId, String pluginVersion, String modelId,
                      String modelName, String modelVersion, String weightsSha256, String studyInstanceUid,
                      String seriesInstanceUid, int findingCount, List<AiFinding> findings) {
    }

    private final AiFindingRunRepository runs;
    private final AiFindingRepository findings;
    private final DicomInstanceRepository instances;

    public AiFindingService(AiFindingRunRepository runs, AiFindingRepository findings,
                            DicomInstanceRepository instances) {
        this.runs = runs;
        this.findings = findings;
        this.instances = instances;
    }

    @Transactional
    public AiFindingRun record(String pluginId, String pluginVersion, RecordRequest req) {
        if (req == null || req.model() == null || req.findings() == null) {
            throw new IllegalArgumentException("model と findings は必須です");
        }
        Model model = req.model();
        String name = required(model.name(), 64, "モデルの名前");
        String version = required(model.version(), 64, "モデルの版");
        String modelId = optional(model.modelId(), 64, "モデル id");
        String sha = optional(model.weightsSha256(), 64, "weightsSha256");
        if (sha != null && !SHA.matcher(sha).matches()) {
            throw new IllegalArgumentException("weightsSha256 は 16 進 64 文字です");
        }
        String study = required(req.studyUid(), 64, "studyUid");
        String series = required(req.seriesUid(), 64, "seriesUid");
        List<DicomInstance> stored = instances.findBySeries(study, series);
        if (stored.isEmpty()) {
            throw new IllegalArgumentException("対象のシリーズがありません");
        }
        Set<String> sops = stored.stream().map(DicomInstance::getSopInstanceUid).collect(Collectors.toSet());
        List<String> allowed = req.allowedClasses() == null ? List.of() : req.allowedClasses();
        if (allowed.size() > MAX_CLASSES || req.findings().size() > MAX_FINDINGS) {
            throw new IllegalArgumentException("分類名は " + MAX_CLASSES + " 件、所見は " + MAX_FINDINGS + " 件までです");
        }
        List<String> points = new ArrayList<>();
        for (Finding f : req.findings()) {
            points.add(check(f, allowed, sops));
        }
        AiFindingRun run = runs.save(new AiFindingRun(Instant.now(), pluginId, pluginVersion, modelId, name, version,
                sha, study, series, req.findings().size()));
        for (int i = 0; i < req.findings().size(); i++) {
            Finding f = req.findings().get(i);
            findings.save(new AiFinding(run.getId(), i, f.className(), f.probability(), f.shape(), points.get(i),
                    f.sopInstanceUid(), f.frameNumber(), f.needsReview(), f.note()));
        }
        return run;
    }

    /** 古い順。{@code seriesUid} が null なら絞らない。 */
    @Transactional(readOnly = true)
    public List<Run> list(String seriesUid) {
        List<AiFindingRun> rows = seriesUid == null
                ? runs.findAllByOrderByIdAsc() : runs.findBySeriesInstanceUidOrderByIdAsc(seriesUid);
        var byRun = rows.isEmpty() ? java.util.Map.<Long, List<AiFinding>>of()
                : findings.findByRunIdInOrderByRunIdAscFindingIndexAsc(rows.stream().map(AiFindingRun::getId).toList())
                        .stream().collect(Collectors.groupingBy(AiFinding::getRunId));
        return rows.stream().map(r -> new Run(r.getId(), r.getRecordedAt(), r.getPluginId(), r.getPluginVersion(),
                r.getModelId(), r.getModelName(), r.getModelVersion(), r.getWeightsSha256(), r.getStudyInstanceUid(),
                r.getSeriesInstanceUid(), r.getFindingCount(), byRun.getOrDefault(r.getId(), List.of()))).toList();
    }

    /** 1 件の検査。位置があれば "x,y,z;..." にして返す。 */
    private static String check(Finding f, List<String> allowed, Set<String> sops) {
        if (f == null || f.className() == null || f.className().isBlank() || f.className().length() > 128
                || !allowed.contains(f.className())) {
            throw new IllegalArgumentException("宣言していない分類名です");
        }
        Double p = f.probability();
        if (p != null && !(p >= 0 && p <= 1)) {
            throw new IllegalArgumentException("確率は 0〜1 です");
        }
        if (f.sopInstanceUid() != null && !sops.contains(f.sopInstanceUid())) {
            throw new IllegalArgumentException("SOP Instance が対象のシリーズにありません");
        }
        if (f.frameNumber() != null && (f.sopInstanceUid() == null || f.frameNumber() < 1)) {
            throw new IllegalArgumentException("フレーム番号は SOP Instance と一緒に、1 以上で指定します");
        }
        optional(f.note(), 2000, "note");
        int n = f.points() == null ? 0 : f.points().size();
        boolean ok = f.shape() == null ? n == 0 : switch (f.shape()) {
            case "point" -> n == 1;
            case "box" -> n == 2;
            case "region" -> n >= 3 && n <= MAX_REGION_POINTS;
            default -> false;
        };
        // 位置のある所見は、どの画像の上かが必ず要る
        if (!ok || (n > 0 && f.sopInstanceUid() == null)) {
            throw new IllegalArgumentException("所見の位置の指定が正しくありません");
        }
        if (n == 0) {
            return null;
        }
        StringBuilder out = new StringBuilder();
        for (List<Double> q : f.points()) {
            if (q == null || q.size() != 3 || q.stream().anyMatch(v -> v == null || !Double.isFinite(v))) {
                throw new IllegalArgumentException("座標は有限の数 3 つです");
            }
            out.append(out.isEmpty() ? "" : ";").append(q.get(0)).append(',').append(q.get(1)).append(',').append(q.get(2));
        }
        if (out.length() > 40000) {
            throw new IllegalArgumentException("領域の点が多すぎます");
        }
        return out.toString();
    }

    private static String required(String s, int max, String what) {
        if (s == null || s.isBlank()) {
            throw new IllegalArgumentException(what + "は必須です");
        }
        return optional(s, max, what);
    }

    private static String optional(String s, int max, String what) {
        if (s != null && s.length() > max) {
            throw new IllegalArgumentException(what + "は " + max + " 文字までです");
        }
        return s == null || s.isBlank() ? null : s;
    }
}
