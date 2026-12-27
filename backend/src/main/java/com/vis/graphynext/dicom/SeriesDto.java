/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

/**
 * シリーズ一覧の 1 行（standalone=H2 / web=QIDO 共通）。
 */
public record SeriesDto(String seriesInstanceUid, String modality, Integer seriesNumber,
                        String seriesDescription, String sopClassUid, long numberOfInstances,
                        Long numberOfFrames) {

    /** フレーム数が分からない経路向け（QR・web など。{@code numberOfFrames} は null＝不明）。 */
    public SeriesDto(String seriesInstanceUid, String modality, Integer seriesNumber,
                     String seriesDescription, String sopClassUid, long numberOfInstances) {
        this(seriesInstanceUid, modality, seriesNumber, seriesDescription, sopClassUid, numberOfInstances, null);
    }

    /**
     * シリーズ一覧の既定の並び（standalone・web・QR で共通）。シリーズ番号の昇順。
     * 番号の無いもの（null）は 0 と同じに扱う。standalone は取り込み時に番号の無いシリーズを 0 として保存するので、
     * web・QR の null と同じ位置にそろえるため（保存形式は変えない）。同じ番号同士は SeriesInstanceUID の昇順で決める
     * （受け取った順や集計の都合で並びが変わらない）。
     */
    public static int defaultOrder(Integer aNumber, String aUid, Integer bNumber, String bUid) {
        int c = Integer.compare(aNumber == null ? 0 : aNumber, bNumber == null ? 0 : bNumber);
        if (c != 0) {
            return c;
        }
        return java.util.Objects.toString(aUid, "").compareTo(java.util.Objects.toString(bUid, ""));
    }

    /** {@link #defaultOrder} の比較器。 */
    public static final java.util.Comparator<SeriesDto> DEFAULT_ORDER =
            (a, b) -> defaultOrder(a.seriesNumber(), a.seriesInstanceUid(), b.seriesNumber(), b.seriesInstanceUid());
}
