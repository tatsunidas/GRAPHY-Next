/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import java.util.List;

/**
 * 2D ベクタ ROI → DICOM RT Structure Set 書き出しリクエスト。1 要求は 1 スタディ・1 基準座標系で、
 * 画像のシリーズは輪郭ごとに違ってよい（シリーズごとの参照項目に分けて書く）。
 * 各 ROI はスライスごとの閉輪郭（患者座標 mm の点列）で表す（`fw/dicom-seg-rtstruct-design.md` S2）。
 *
 * @param studyInstanceUid    参照シリーズの StudyInstanceUID
 * @param seriesInstanceUid   患者/検査の属性を引き継ぐシリーズ。輪郭がシリーズを持たないときの参照先でもある
 * @param frameOfReferenceUID 参照シリーズの FrameOfReferenceUID（必須）
 * @param structureSetLabel   ストラクチャセットのラベル（null 可）
 * @param rois                ROI 群
 */
public record RtStructExportRequest(
        String studyInstanceUid,
        String seriesInstanceUid,
        String frameOfReferenceUID,
        String structureSetLabel,
        List<Roi> rois) {

    /**
     * @param number   ROI 番号（1-based）
     * @param name     ROI 名
     * @param color    RGB [r,g,b]（0..255）。null 可。
     * @param type     RTROIInterpretedType（"ORGAN" 等。null 可）
     * @param contours スライスごとの閉輪郭
     */
    public record Roi(int number, String name, int[] color, String type, List<Contour> contours) {
    }

    /**
     * @param sopInstanceUid 輪郭が乗るスライスの参照 SOPInstanceUID
     * @param points         [x,y,z,x,y,z,...]（患者座標 mm、閉輪郭の頂点列）
     * @param geometricType  CLOSED_PLANAR / OPEN_PLANAR / POINT。null は CLOSED_PLANAR
     * @param seriesInstanceUid 参照スライスのシリーズ。null は要求のシリーズ
     * @param referencedFrameNumber 参照先が複数フレームの画像のときのフレーム番号（1 始まり）。1 フレームの画像は null
     */
    public record Contour(String sopInstanceUid, double[] points, String geometricType, String seriesInstanceUid,
            Integer referencedFrameNumber) {

        public Contour(String sopInstanceUid, double[] points, String geometricType) {
            this(sopInstanceUid, points, geometricType, null, null);
        }

        public Contour(String sopInstanceUid, double[] points, String geometricType, String seriesInstanceUid) {
            this(sopInstanceUid, points, geometricType, seriesInstanceUid, null);
        }
    }
}
