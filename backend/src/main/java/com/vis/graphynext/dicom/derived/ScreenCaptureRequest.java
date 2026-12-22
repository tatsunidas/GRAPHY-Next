/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

/**
 * 表示画像の Secondary Capture 保存の指定。画素は別に PNG で受け取る。
 *
 * @param studyInstanceUid      元の検査（保存先も同じ検査）
 * @param seriesInstanceUid     表示していた元シリーズ（患者・検査の属性を引き継ぐ）
 * @param seriesDescription     空なら {@link ScreenCaptureService#DEFAULT_SERIES_DESCRIPTION}
 * @param derivationDescription 表示条件などの説明（任意）
 * @param containsPatientText   患者を特定できる文字を画素に含むか
 * @param pixelSpacing          画像 1 画素の実寸 [行, 列] mm。実寸が言えないときは null
 * @param sourceSopClassUid     表示していた元画像（特定できないときは null）
 * @param sourceSopInstanceUid  同上
 * @param sourceFrameNumber     多フレームのときのフレーム番号（1 始まり）
 */
public record ScreenCaptureRequest(
        String studyInstanceUid,
        String seriesInstanceUid,
        String seriesDescription,
        String derivationDescription,
        boolean containsPatientText,
        double[] pixelSpacing,
        String sourceSopClassUid,
        String sourceSopInstanceUid,
        Integer sourceFrameNumber) {
}
