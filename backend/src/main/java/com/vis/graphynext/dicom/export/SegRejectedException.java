/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

/** 中身を読めないので取り込まない SEG。{@link #code()} は画面が理由の文を選ぶための分類。 */
public class SegRejectedException extends IllegalArgumentException {

    public static final String PIXEL_LENGTH = "PIXEL_LENGTH";
    public static final String COMPRESSED = "COMPRESSED";
    public static final String BITS = "BITS";
    /** フレーム単位の Deflate で縮めた画素が壊れているか、フレーム数・長さと合わない。 */
    public static final String DEFLATE = "DEFLATE";
    /** Label Map の画素値が Segment Sequence に無い。 */
    public static final String LABEL_VALUE = "LABEL_VALUE";

    private final String code;
    private final long expectedBytes;
    private final long actualBytes;

    public SegRejectedException(String code, String message) {
        super(message);
        this.code = code;
        this.expectedBytes = 0;
        this.actualBytes = 0;
    }

    /** 画素データの長さがどの並びにも合わない。 */
    public SegRejectedException(long expectedBytes, long actualBytes) {
        super("SEG の画素データの長さが合いません（必要 " + expectedBytes + " バイト、実際 " + actualBytes + " バイト）");
        this.code = PIXEL_LENGTH;
        this.expectedBytes = expectedBytes;
        this.actualBytes = actualBytes;
    }

    public String code() {
        return code;
    }

    public long expectedBytes() {
        return expectedBytes;
    }

    public long actualBytes() {
        return actualBytes;
    }
}
