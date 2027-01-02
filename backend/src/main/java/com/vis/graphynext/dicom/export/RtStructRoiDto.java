/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.List;

/**
 * RTSTRUCT 読込結果の 1 ROI（frontend が Cornerstone アノテーションへ復元する）。
 *
 * @param name     ROI 名
 * @param color    RGB [r,g,b]（0..255）。null 可。
 * @param type     RTROIInterpretedType（null 可）
 * @param contours スライスごとの閉輪郭
 */
public record RtStructRoiDto(String name, int[] color, String type, List<Contour> contours) {

    /**
     * @param referencedSopInstanceUid 輪郭が乗るスライスの参照 SOPInstanceUID
     * @param points                   [x,y,z,...] 患者座標 mm
     * @param geometricType            ContourGeometricType（CLOSED_PLANAR / OPEN_PLANAR / POINT 等。未記載は CLOSED_PLANAR）
     * @param referencedFrameNumbers   参照先が複数フレームの画像のときの ReferencedFrameNumber（1 始まり）。記録が無ければ null
     */
    public record Contour(String referencedSopInstanceUid, double[] points, String geometricType,
            @JsonInclude(JsonInclude.Include.NON_NULL) List<Integer> referencedFrameNumbers) {
    }
}
