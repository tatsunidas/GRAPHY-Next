/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;

import java.util.Arrays;
import java.util.TreeSet;

/**
 * Label Map Segmentation（DICOM Supplement 243。SegmentationType = LABELMAP）。画素の値がセグメント番号で、
 * 1 フレームが 1 枚の面。背景は PixelPaddingValue で決まる（PS3.3 C.8.20.2.4）。
 */
public final class SegLabelMap {

    private SegLabelMap() {
    }

    /** DCM の「Background」（背景を表す区域の分類）。 */
    public static final String BACKGROUND_CODE = "125040";

    public static boolean is(Attributes ds) {
        return ds != null && (UID.LabelMapSegmentationStorage.equals(ds.getString(Tag.SOPClassUID))
                || "LABELMAP".equals(ds.getString(Tag.SegmentationType)));
    }

    /**
     * 区域の番号（背景を除く、昇順）。番号 0 は画面の塗りで「塗っていない」を表すので、背景と宣言されていない
     * 区域に 0 を使うものは読まない（黙って落とすと区域が 1 つ消える）。
     */
    public static int[] segmentNumbers(Attributes ds) {
        Sequence seq = ds.getSequence(Tag.SegmentSequence);
        if (seq == null || seq.isEmpty()) {
            throw new IllegalArgumentException("Label Map に Segment Sequence がありません");
        }
        int padding = ds.getInt(Tag.PixelPaddingValue, -1);
        TreeSet<Integer> numbers = new TreeSet<>();
        for (Attributes item : seq) {
            int n = item.getInt(Tag.SegmentNumber, -1);
            if (n < 0) {
                throw new IllegalArgumentException("Label Map の Segment Number がありません");
            }
            if (n == padding || n == 0 && isBackground(item)) {
                continue;
            }
            if (n == 0) {
                throw new IllegalArgumentException("番号 0 を背景でない区域に使う Label Map には対応していません");
            }
            numbers.add(n);
        }
        return numbers.stream().mapToInt(Integer::intValue).toArray();
    }

    private static boolean isBackground(Attributes item) {
        Attributes type = item.getNestedDataset(Tag.SegmentedPropertyTypeCodeSequence);
        return type != null && BACKGROUND_CODE.equals(type.getString(Tag.CodeValue))
                && "DCM".equals(type.getString(Tag.CodingSchemeDesignator));
    }

    /**
     * フレーム 1 枚の画素値（非圧縮の並びから）。{@code px} はそのフレームを含むバイト列、{@code offset} は先頭。
     * 宣言されていない値があれば、推定せずに例外にする。
     */
    public static int[] values(Attributes ds, byte[] px, int offset, int[] numbers) {
        int frameSize = ds.getInt(Tag.Rows, 0) * ds.getInt(Tag.Columns, 0);
        boolean wide = ds.getInt(Tag.BitsAllocated, 0) == 16;
        int padding = ds.getInt(Tag.PixelPaddingValue, -1);
        // 背景の区域として宣言された 0 も、宣言されている値
        boolean zeroDeclared = padding == 0;
        for (Attributes item : ds.getSequence(Tag.SegmentSequence)) {
            zeroDeclared |= item.getInt(Tag.SegmentNumber, -1) == 0;
        }
        int[] out = new int[frameSize];
        for (int p = 0; p < frameSize; p++) {
            int v = wide ? (px[offset + 2 * p] & 0xff) | (px[offset + 2 * p + 1] & 0xff) << 8 : px[offset + p] & 0xff;
            if (v == padding || v == 0 && zeroDeclared) {
                continue;
            }
            if (Arrays.binarySearch(numbers, v) < 0) {
                throw new UndeclaredValue(v);
            }
            out[p] = v;
        }
        return out;
    }

    /** Segment Sequence に無い画素値。 */
    public static final class UndeclaredValue extends IllegalArgumentException {
        private final int value;

        UndeclaredValue(int value) {
            super("Label Map の画素値 " + value + " が Segment Sequence にありません");
            this.value = value;
        }

        public int value() {
            return value;
        }
    }

    /** 8 か 16 ビットの画素か（それ以外は読まない）。 */
    public static boolean supportedBits(Attributes ds) {
        int bits = ds.getInt(Tag.BitsAllocated, 0);
        return bits == 8 || bits == 16;
    }
}
