/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

/** 整数の画素のセルから格納値を取り出す。画素の値を読む所は、符号と BitsStored の扱いをここにそろえる。 */
public final class StoredPixels {

    private StoredPixels() {
    }

    /**
     * @param cell       BitsAllocated 幅のセル（上位ビットに何が入っていてもよい）
     * @param bitsStored 値のビット数（1〜32）
     * @param signed     PixelRepresentation が 1（2 の補数）
     */
    public static long value(long cell, int bitsStored, boolean signed) {
        int shift = 64 - bitsStored;
        return signed ? (cell << shift) >> shift : (cell << shift) >>> shift;
    }
}
