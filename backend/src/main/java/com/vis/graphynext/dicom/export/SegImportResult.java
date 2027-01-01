/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import java.util.List;

/**
 * DICOM SEG 読込結果（frontend が Cornerstone labelmap（{@code csSeg.addSegmentations}）へ復元する）。
 * 書込 {@link SegExportRequest} と対称（`fw/mask-driven-pipelines-gap-analysis.md` 対応課題#2）。
 *
 * @param rows     行数（=参照画像 Rows）
 * @param columns  列数（=参照画像 Columns）
 * @param segments セグメント群
 * @param frameOfReferenceUid SEG の Frame of Reference UID（無ければ null）
 */
public record SegImportResult(int rows, int columns, List<Segment> segments, String frameOfReferenceUid) {

    public SegImportResult(int rows, int columns, List<Segment> segments) {
        this(rows, columns, segments, null);
    }

    /**
     * @param number      セグメント番号（1-based）
     * @param label       SegmentLabel
     * @param color       RecommendedDisplayCIELabValue から復元した RGB [r,g,b]（0..255）。無ければ null。
     * @param description SegmentDescription（Volumetry 等の数値を書き込んだもの。無ければ null）
     * @param frames      非空スライスのフレーム群（見出しだけを読むときは空）
     * @param frameCount  非空スライスのフレーム数。見出しだけを読むときも入る（運ぶ大きさの見積りに使う）
     */
    public record Segment(int number, String label, int[] color, String description, List<Frame> frames,
            int frameCount) {
    }

    /**
     * @param referencedSopInstanceUid フレームが乗るスライスの参照 SOPInstanceUID（DerivationImageSequence
     *                                 から取得。無ければ null＝frontend 側で IPP 近傍マッチにフォールバック）
     * @param imagePositionPatient     そのフレームの IPP [x,y,z]（PlanePositionSequence。無ければ null）
     * @param mask                     rows*columns の 0/1 バイト列（行優先）を Base64 エンコードした文字列
     * @param sharedReference          参照元を共有の欄から取った（フレームごとの参照が無い）
     * @param referencedFrameNumbers   参照元が複数フレームの画像のとき、その面が重なるフレーム番号（1 始まり。
     *                                 ReferencedFrameNumber）。記録が無ければ null
     * @param imageOrientationPatient  そのフレームの向き（PlaneOrientationSequence。フレームごと→共有）。無ければ null
     * @param pixelSpacing             そのフレームの画素間隔 [行, 列]（PixelMeasuresSequence。同上）。無ければ null
     * @param temporalPositionIndex    そのフレームの時相の番号（1 始まり。Temporal Position Index）。記録が無ければ null
     */
    public record Frame(String referencedSopInstanceUid, double[] imagePositionPatient, String mask,
            boolean sharedReference, List<Integer> referencedFrameNumbers,
            double[] imageOrientationPatient, double[] pixelSpacing, Integer temporalPositionIndex) {
    }
}
