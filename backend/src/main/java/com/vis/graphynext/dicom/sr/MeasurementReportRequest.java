/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.AiAlgorithm;
import java.util.List;

/**
 * 計測レポート（DICOM SR）の生成要求。
 *
 * <p><b>DICOM はプラグインに書かせない</b>。呼び出し側（プラグイン／画面）は「何を測ったか」を
 * この形で渡すだけで、SR の構造・UID 採番・患者/検査属性の引き継ぎは本体が行う
 * （派生シリーズ H4b と同じ考え方）。
 *
 * @param studyInstanceUid  保存先のスタディ（この検査に属する SR として作る）
 * @param seriesDescription シリーズ説明（一覧に出る。プラグイン由来なら接頭辞が付く）
 * @param documentTitle     文書タイトル（自由文。既定は "Imaging Measurement Report"）
 * @param observerName      観測者名（読影医）。空なら Person Observer を書かない
 * @param groups            計測グループ（＝病変 1 つ）。**画像参照を持つのは実測した回だけ**
 * @param findings          所見テキスト（経時判定のまとめなど）。画像参照を持たない
 * @param producer          出所（プラグイン id/名前/版）。null なら本体自身が作ったものとして扱う
 */
public record MeasurementReportRequest(
        String studyInstanceUid,
        String seriesDescription,
        String documentTitle,
        String observerName,
        List<MeasurementGroup> groups,
        List<Finding> findings,
        Producer producer) {

    /**
     * 計測グループ（TID 1500 の Measurement Group 相当）。
     *
     * @param trackingId    病変の追跡 ID（人が読む識別子）
     * @param trackingUid   追跡 UID。省略時は本体が採番する（同じ病変を時系列で結ぶ鍵）
     * @param findingText   所見の説明（"Target lesion" 等）。コード化はしない（後述の制限）
     * @param seriesInstanceUid 計測した画像のシリーズ
     * @param sopInstanceUid    計測した画像のインスタンス
     * @param measurements  この病変の計測値
     * @param frameNumber   計測したフレーム（1 始まり）。省略可能。マルチフレームの画像でだけ
     *                      {@code ReferencedFrameNumber}（0008,1160）として書く。単一フレームの画像では書かない
     * @param shape         計測した ROI の図形（SCOORD として書く）。省略可能。あれば計測値が無くてもグループを残す
     */
    public record MeasurementGroup(
            String trackingId,
            String trackingUid,
            String findingText,
            String seriesInstanceUid,
            String sopInstanceUid,
            List<Measurement> measurements,
            Integer frameNumber,
            Shape shape) {

        /** 図形を持たない形。 */
        public MeasurementGroup(String trackingId, String trackingUid, String findingText,
                                String seriesInstanceUid, String sopInstanceUid, List<Measurement> measurements,
                                Integer frameNumber) {
            this(trackingId, trackingUid, findingText, seriesInstanceUid, sopInstanceUid, measurements,
                    frameNumber, null);
        }

        /** フレーム番号も図形も持たない従来の形。 */
        public MeasurementGroup(String trackingId, String trackingUid, String findingText,
                                String seriesInstanceUid, String sopInstanceUid, List<Measurement> measurements) {
            this(trackingId, trackingUid, findingText, seriesInstanceUid, sopInstanceUid, measurements, null, null);
        }
    }

    /**
     * 画像上の図形。座標は **0 起点の画素 index（列, 行）の並び**（(0, 0) が左上の画素の中心）。
     * SR へは各座標に 0.5 を足して書く（{@code SrScoord}）。
     *
     * @param graphicType POINT・MULTIPOINT・POLYLINE・POLYGON（閉じた多角形）・CIRCLE（中心と円周上の 1 点）・
     *                    ELLIPSE（長軸の両端と短軸の両端）
     * @param points      列, 行, 列, 行, … の並び
     */
    public record Shape(String graphicType, List<Double> points) {
    }

    /**
     * 計測値 1 つ。
     *
     * @param type  計測種別（{@code SrMeasurementConcepts} の表にあるものだけ。それ以外は拒否する）
     * @param value 値
     * @param unit  単位（UCUM）。省略（null・空）なら種別ごとの既定
     * @param name  量の名前（任意。割合・比・スコアは必須）。NUM の修飾として書く
     */
    public record Measurement(String type, Double value, String unit, String name) {
        public Measurement(String type, Double value, String unit) {
            this(type, value, unit, null);
        }
    }

    /**
     * 所見テキスト 1 行。
     *
     * @param label 見出し（"Baseline" / "Best overall response" 等）
     * @param text  本文
     */
    public record Finding(String label, String text) {
    }

    /** 出所（プラグイン）。 */
    public record Producer(String id, String name, String version, AiAlgorithm algorithm) {
        /** 来歴を持たない形。 */
        public Producer(String id, String name, String version) {
            this(id, name, version, null);
        }
    }
}
