/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import java.util.Map;
import java.util.Set;

/**
 * SEG の参照元と、選んだ対象（シリーズ・チャンネル・時間点）が合っているかの分類（純関数）。
 *
 * <p>SEG は ReferencedSeriesSequence で、どの画像（SOP）に対するマスクかを持つ。2 回の取得を 1 シリーズにまとめた
 * 画像（C-A-P など）では、SEG は片方の時間点だけを参照するとは限らない（HCC_001 の C-A-P は、36 の位置それぞれ
 * に 1 枚ずつ、2 回の取得から混ぜて参照している）。<b>全部の参照が選択に入れば MATCH</b>、1 つの時間点が全部を含むなら
 * {@code OTHER_TIMEPOINT}、同じシリーズにあるがどの時間点にも収まらなければ {@code SPREAD}、シリーズの外にも
 * 参照があれば {@code PARTIAL}、1 枚も無ければ {@code OTHER_SERIES}。違う画像を選んでも z が重なれば計算は通るので、
 * 黙って別の画像の特徴量が出る。ここで見つけて知らせる（実行は止めない）。
 */
final class MaskCheck {

    enum Status { MATCH, PARTIAL, SPREAD, OTHER_TIMEPOINT, OTHER_SERIES, UNKNOWN }

    /**
     * @param referenced        SEG が参照する画像の数
     * @param matched           そのうち、選んだ対象に含まれる数
     * @param suggestedTimePoint {@code OTHER_TIMEPOINT} のとき、参照を全部含む時間点。無ければ -1
     */
    record Result(Status status, int referenced, int matched, int suggestedTimePoint) {}

    private MaskCheck() {}

    /**
     * @param refSops        SEG が参照する SOPInstanceUID（無ければ空）
     * @param refSeries      SEG が参照する SeriesInstanceUID（無ければ空）
     * @param sourceSeries   選んだ対象のシリーズ
     * @param selectedSops   選んだ対象（チャンネル・時間点）の全スライスの SOPInstanceUID
     * @param sopsByTime     同じシリーズ・同じチャンネルの、時間点ごとの SOPInstanceUID
     */
    static Result classify(Set<String> refSops, Set<String> refSeries, String sourceSeries,
                           Set<String> selectedSops, Map<Integer, Set<String>> sopsByTime) {
        if (refSops.isEmpty()) {
            if (!refSeries.isEmpty() && !refSeries.contains(sourceSeries)) {
                return new Result(Status.OTHER_SERIES, 0, 0, -1);
            }
            return new Result(Status.UNKNOWN, 0, 0, -1);
        }
        int matched = (int) refSops.stream().filter(selectedSops::contains).count();
        if (matched == refSops.size()) {
            return new Result(Status.MATCH, refSops.size(), matched, -1);
        }
        Set<String> inSeries = new java.util.HashSet<>();
        for (Set<String> t : sopsByTime.values()) {
            for (String sop : refSops) {
                if (t.contains(sop)) inSeries.add(sop);
            }
        }
        if (inSeries.isEmpty()) {
            return new Result(Status.OTHER_SERIES, refSops.size(), 0, -1);
        }
        // 1 つの時間点が参照を全部含むなら、選び間違い。
        for (Map.Entry<Integer, Set<String>> e : sopsByTime.entrySet()) {
            if (e.getValue().containsAll(refSops)) {
                return new Result(Status.OTHER_TIMEPOINT, refSops.size(), matched, e.getKey());
            }
        }
        // 全部が同じシリーズにあるが、どの時間点にも収まらない（複数の取得の画像を参照している）。選び間違いではない。
        return new Result(inSeries.size() == refSops.size() ? Status.SPREAD : Status.PARTIAL,
                refSops.size(), matched, -1);
    }
}
