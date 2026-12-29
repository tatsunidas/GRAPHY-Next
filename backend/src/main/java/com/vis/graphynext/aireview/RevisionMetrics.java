/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.Set;

/**
 * 記録に残す修正量（画面の {@code aireview/revision.ts} と対応）。差を出せないときは {@code reason} を持ち、値は持たない。
 *
 * @param labels ラベルごとの値（差を出せないときは空）
 * @param reason 差を出せなかった理由。出せたときは null
 */
public record RevisionMetrics(List<Label> labels, String reason) {

    /**
     * @param dice 2 つのマスクの重なり。両方とも空なら null（「計算できない」。0 を入れない）
     */
    public record Label(String label, long beforeVoxels, long afterVoxels, long addedVoxels, long removedVoxels,
                        double beforeMl, double afterMl, double addedMl, double removedMl, Double dice) {
    }

    private static final Set<String> REASONS = Set.of("size", "orientation", "pixelSpacing", "sliceSpacing",
            "position", "offGrid", "duplicate", "multiple", "readError");
    private static final int MAX_LABELS = 1000;
    private static final ObjectMapper JSON = new ObjectMapper();

    /** 値のつじつまを確かめて、記録する形にする。Dice は画面の値を使わず、ボクセル数から計算し直す。 */
    String toStoredJson() {
        if (reason != null) {
            if (!REASONS.contains(reason) || (labels != null && !labels.isEmpty())) {
                throw new IllegalArgumentException("修正量の理由が正しくありません");
            }
            return write(new RevisionMetrics(List.of(), reason));
        }
        if (labels == null || labels.isEmpty() || labels.size() > MAX_LABELS) {
            throw new IllegalArgumentException("修正量のラベルが正しくありません");
        }
        return write(new RevisionMetrics(labels.stream().map(RevisionMetrics::checked).toList(), null));
    }

    private static Label checked(Label l) {
        if (l == null || l.label() == null || l.label().length() > 256
                || l.beforeVoxels() < 0 || l.afterVoxels() < 0 || l.addedVoxels() < 0 || l.removedVoxels() < 0
                || l.removedVoxels() > l.beforeVoxels()
                || l.beforeVoxels() - l.removedVoxels() + l.addedVoxels() != l.afterVoxels()
                || !amount(l.beforeMl()) || !amount(l.afterMl()) || !amount(l.addedMl()) || !amount(l.removedMl())) {
            throw new IllegalArgumentException("修正量の値がつじつまが合いません");
        }
        long total = l.beforeVoxels() + l.afterVoxels();
        Double dice = total == 0 ? null : 2.0 * (l.beforeVoxels() - l.removedVoxels()) / total;
        return new Label(l.label(), l.beforeVoxels(), l.afterVoxels(), l.addedVoxels(), l.removedVoxels(),
                l.beforeMl(), l.afterMl(), l.addedMl(), l.removedMl(), dice);
    }

    private static boolean amount(double v) {
        return Double.isFinite(v) && v >= 0;
    }

    private static String write(RevisionMetrics m) {
        try {
            return JSON.writeValueAsString(m);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }
}
