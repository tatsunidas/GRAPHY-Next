/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

/**
 * SEG シリーズの中の 1 件（取り込む SEG を選ぶ一覧の行）。
 *
 * @param sopInstanceUid SOPInstanceUID
 * @param name           SeriesDescription（無ければ ContentLabel）
 * @param date           作成日（InstanceCreationDate、無ければ ContentDate。YYYYMMDD または null）
 * @param time           作成時刻（同上。HHMMSS または null）
 * @param segmentCount   SegmentSequence の件数
 */
public record SegInstance(String sopInstanceUid, String name, String date, String time, int segmentCount) {
}
