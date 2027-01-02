/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.AiAlgorithm;
import java.util.List;

/**
 * マスク（labelmap）→ DICOM SEG 書き出しリクエスト。
 *
 * frontend が各セグメントの**非空スライスごと**にマスク平面（rows*cols の 0/1 バイト列を Base64）と、
 * その参照 source スライスの SOPInstanceUID・IPP を送る。backend は参照シリーズのヘッダから患者/検査を継承し、
 * BINARY SEG を生成して保管庫へ取り込む（`fw/dicom-seg-rtstruct-design.md` S1）。
 *
 * @param studyInstanceUid        参照シリーズの StudyInstanceUID
 * @param seriesInstanceUid       参照シリーズの SeriesInstanceUID（患者/検査/テンプレート継承元）
 * @param rows                    行数（=参照画像 Rows）。全フレームで同じ
 * @param columns                 列数（=参照画像 Columns）
 * @param imageOrientationPatient IOP 6 要素（{@link Frame#geometry} の無いフレームの値）
 * @param pixelSpacing            [row, col] mm（同上）。0 以下は受け付けない
 * @param sliceThickness          公称のスライス厚 mm（0 なら 1.0。{@link Frame#geometry} の無いフレームの値）
 * @param frameOfReferenceUID     参照シリーズの FoR（null/空なら省略）
 * @param seriesDescription       生成シリーズの説明（null 可）
 * @param segments                セグメント群（{@code labelPlanes} を渡すときは空でよい）
 * @param producer                プラグイン由来の場合の出所（null なら本体の機能による生成）
 * @param spacingBetweenSlices    隣接スライスの中心間距離 mm。間隔が一様なときだけ渡す（0 なら SpacingBetweenSlices を書かない）
 * @param labelPlanes             ラベルの volume をスライスごとの平面で渡す形（host API の H64）。null なら {@code segments} だけ
 * @param format                  {@code "LABELMAP"}（Label Map Segmentation）。null か {@code "BINARY"} は今の形式
 * @param deflate                 true なら画素をフレームごとに Deflate で縮める（値は変わらない）。null は縮めない
 */
public record SegExportRequest(
        String studyInstanceUid,
        String seriesInstanceUid,
        int rows,
        int columns,
        double[] imageOrientationPatient,
        double[] pixelSpacing,
        double sliceThickness,
        String frameOfReferenceUID,
        String seriesDescription,
        List<Segment> segments,
        Producer producer,
        LabelPlanes labelPlanes,
        double spacingBetweenSlices,
        String format,
        Boolean deflate) {

    public static final String FORMAT_BINARY = "BINARY";
    public static final String FORMAT_LABELMAP = "LABELMAP";

    /** 形式と圧縮を指定しない呼び出し（今の形式・非圧縮）。 */
    public SegExportRequest(String studyInstanceUid, String seriesInstanceUid, int rows, int columns,
                            double[] imageOrientationPatient, double[] pixelSpacing, double sliceThickness,
                            String frameOfReferenceUID, String seriesDescription, List<Segment> segments,
                            Producer producer, LabelPlanes labelPlanes, double spacingBetweenSlices) {
        this(studyInstanceUid, seriesInstanceUid, rows, columns, imageOrientationPatient, pixelSpacing,
                sliceThickness, frameOfReferenceUID, seriesDescription, segments, producer, labelPlanes,
                spacingBetweenSlices, null, null);
    }

    /**
     * 間隔を明示しない呼び出し（ラベルの平面を渡す H64 など、格子が一様な呼び出し側）。従来どおり {@code sliceThickness} を
     * 中心間距離としても使う。
     */
    public SegExportRequest(String studyInstanceUid, String seriesInstanceUid, int rows, int columns,
                            double[] imageOrientationPatient, double[] pixelSpacing, double sliceThickness,
                            String frameOfReferenceUID, String seriesDescription, List<Segment> segments,
                            Producer producer, LabelPlanes labelPlanes) {
        this(studyInstanceUid, seriesInstanceUid, rows, columns, imageOrientationPatient, pixelSpacing,
                sliceThickness, frameOfReferenceUID, seriesDescription, segments, producer, labelPlanes, sliceThickness);
    }

    /** 既存の呼び出し（ラベルの平面なし）。 */
    public SegExportRequest(String studyInstanceUid, String seriesInstanceUid, int rows, int columns,
                            double[] imageOrientationPatient, double[] pixelSpacing, double sliceThickness,
                            String frameOfReferenceUID, String seriesDescription, List<Segment> segments,
                            Producer producer) {
        this(studyInstanceUid, seriesInstanceUid, rows, columns, imageOrientationPatient, pixelSpacing,
                sliceThickness, frameOfReferenceUID, seriesDescription, segments, producer, null);
    }

    /**
     * ラベルの volume（1 ボクセル 1 値・0 は背景）をスライスごとの平面で受ける（H64）。
     *
     * <p>セグメントごとに volume 大の 0/1 マスクを送る形（{@link Segment}）では、104 ラベルのような多ラベルの結果が
     * 「ラベル × 前景のあるスライス」枚の平面になり、画面側のメモリも JSON も GB 級になる。こちらは「前景のあるスライス」
     * 枚だけで済み、ラベルごとのフレームへの展開は backend が行う。出力は同じ BINARY SEG。
     *
     * @param bytesPerVoxel 1（uint8）か 2（uint16・リトルエンディアン）
     * @param labels        保存するラベル（値・名前・色・説明）。ここに無い値は背景として捨てる
     * @param planes        前景のあるスライスの平面（空のスライスは送らない）
     */
    public record LabelPlanes(int bytesPerVoxel, List<Label> labels, List<Plane> planes) {}

    /** @param value ボクセルの値（1 以上） */
    /** @param trackingId 追跡 ID（省略可能）。あれば {@link Segment} と同じく TrackingID・TrackingUID を書く */
    public record Label(int value, String label, int[] color, String description, String trackingId, String trackingUid) {
        /** 追跡 ID を持たない従来の形。 */
        public Label(int value, String label, int[] color, String description) {
            this(value, label, color, description, null, null);
        }
    }

    /** @param data rows*cols*bytesPerVoxel のバイト列（行優先）を Base64 */
    public record Plane(String sopInstanceUid, double[] imagePositionPatient, String data, Integer frameNumber) {
        /** フレーム番号を持たない形（単一フレームの参照元）。 */
        public Plane(String sopInstanceUid, double[] imagePositionPatient, String data) {
            this(sopInstanceUid, imagePositionPatient, data, null);
        }
    }

    /**
     * プラグインが作った SEG であることの出所（host API の H22）。
     *
     * <p>派生シリーズ（H4b）・SR（H9）・RTDOSE（H23）と同じ扱い:
     * ①`SeriesDescription` に接頭辞（`[Plugin] `）を付け、
     * ②`ContributingEquipmentSequence` に id・版を書く。
     * <b>プラグインは本体と同じ権限で動くので、出力の由来を消せる状態にしない。</b>
     *
     * <p>⚠ ここが抜けていたことに実機検証で気付いた（2026-08-23）。SEG だけ、他の 3 経路と違って
     * 出所が残らなかった。
     */
    public record Producer(String id, String name, String version, AiAlgorithm algorithm) {
        /** 来歴を持たない形。 */
        public Producer(String id, String name, String version) {
            this(id, name, version, null);
        }
    }

    /**
     * @param number      セグメント番号（1-based）
     * @param label       セグメント名
     * @param color       RGB [r,g,b]（0..255）。null 可。
     * @param description SegmentDescription へ書き込む説明文（Volumetry 等の計測結果）。null/空なら省略。
     * @param frames      非空スライスのフレーム群
     * @param trackingId  追跡 ID（病変の名前。SR の Tracking Identifier と同じ）。省略可能。あれば TrackingID・TrackingUID を書く
     * @param trackingUid 追跡 UID。省略時は、検査・出所・追跡 ID で本体が記録した値（SR と同じ値）を使う
     * @param algorithm   この区域を計算したアルゴリズム。本体の機能で作った区域に使う（プラグインの出所は
     *                    {@link Producer#algorithm}）。省略可
     */
    public record Segment(int number, String label, int[] color, String description, List<Frame> frames,
                          String trackingId, String trackingUid, AiAlgorithm algorithm) {

        /** 区域ごとの来歴を持たない形。 */
        public Segment(int number, String label, int[] color, String description, List<Frame> frames,
                       String trackingId, String trackingUid) {
            this(number, label, color, description, frames, trackingId, trackingUid, null);
        }

        /** 追跡 ID を持たない従来の形。 */
        public Segment(int number, String label, int[] color, String description, List<Frame> frames) {
            this(number, label, color, description, frames, null, null, null);
        }
    }

    /**
     * @param sopInstanceUid        参照 source スライスの SOPInstanceUID
     * @param imagePositionPatient  そのスライスの IPP [x,y,z]
     * @param mask                  rows*cols の 0/1 バイト列（行優先）を Base64 エンコードした文字列。
     *                              前景ゼロの平面は転送量削減のため空文字列（全 0 平面として扱う）。
     * @param frameNumber           参照 source が複数フレームの画像のときのフレーム番号（1 始まり）。省略可。
     *                              参照元が 1 フレームの画像なら書き出さない
     * @param temporalPositionIndex 時相の番号（1 始まり。Temporal Position Index）。時相のないシリーズでは省略
     * @param geometry              参照元スライスの向き・画素間隔・厚みがリクエストの値と違うときだけ渡す。省略可
     */
    public record Frame(String sopInstanceUid, double[] imagePositionPatient, String mask, Integer frameNumber,
                        Integer temporalPositionIndex, Geometry geometry) {

        public Frame(String sopInstanceUid, double[] imagePositionPatient, String mask, Integer frameNumber,
                     Integer temporalPositionIndex) {
            this(sopInstanceUid, imagePositionPatient, mask, frameNumber, temporalPositionIndex, null);
        }

        public Frame(String sopInstanceUid, double[] imagePositionPatient, String mask, Integer frameNumber) {
            this(sopInstanceUid, imagePositionPatient, mask, frameNumber, null);
        }

        /** フレーム番号を持たない形（単一フレームの参照元）。 */
        public Frame(String sopInstanceUid, double[] imagePositionPatient, String mask) {
            this(sopInstanceUid, imagePositionPatient, mask, null);
        }
    }

    /** 1 枚の参照元スライスの幾何。意味はリクエストの同名の値と同じ。 */
    public record Geometry(double[] imageOrientationPatient, double[] pixelSpacing, double sliceThickness) {
    }
}
