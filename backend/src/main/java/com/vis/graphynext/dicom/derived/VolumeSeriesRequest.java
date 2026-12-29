/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

/**
 * 元シリーズと違う格子のボリュームを派生シリーズとして保存する要求。
 *
 * @param modality             出力の Modality（CT / MR / PT / NM / OT）。null なら参照シリーズのもの。参照が無いときは必須
 * @param sameFrameOfReference 格子が参照シリーズと同じ座標系にあるか。true のときだけ FrameOfReferenceUID を引き継ぐ
 * @param series               格子と画素。{@code studyInstanceUid} と {@code seriesInstanceUid} が患者・検査の参照
 *                             （両方 null なら元の無いデータとして新しい検査にする）。{@code frameOfReferenceUid} は使わない
 */
public record VolumeSeriesRequest(String modality, boolean sameFrameOfReference, DerivedSeriesRequest series) {}
