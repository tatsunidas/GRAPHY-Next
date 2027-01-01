/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

/**
 * SEG の画素の並び。PixelData の長さから決め、どれにも合わなければ読まない。
 *
 * <p>規格（PS3.5 8.1.1）は、1 ビットの複数フレームをフレーム境界で区切らない連続のビット列とする。
 * フレームごとにバイト境界へそろえた並びと、1 画素 1 バイトの並びも受ける。どの長さも、偶数長へそろえる
 * 末尾の 1 バイトを許す。
 */
public enum SegPixelLayout {
    CONTIGUOUS_BITS, FRAME_ALIGNED_BITS, BYTES;

    /** 合う並び。無ければ null。{@code bits} は BitsAllocated（1 か 8）。 */
    public static SegPixelLayout detect(byte[] px, int frameSize, int frames, int bits) {
        long pixels = (long) frameSize * frames;
        if (frameSize <= 0 || frames <= 0) return null;
        if (bits == 8) return fits(px.length, pixels) ? BYTES : null;
        if (bits != 1) return null;
        boolean contiguous = fits(px.length, (pixels + 7) / 8);
        boolean aligned = fits(px.length, (long) ((frameSize + 7) / 8) * frames);
        if (contiguous && aligned && frameSize % 8 != 0) {
            // 長さが同じになる場合。連続の並びなら最後の画素より後ろは 0 なので、1 があればそろえた並び
            return anyBitFrom(px, pixels) ? FRAME_ALIGNED_BITS : CONTIGUOUS_BITS;
        }
        if (contiguous) return CONTIGUOUS_BITS;
        if (aligned) return FRAME_ALIGNED_BITS;
        return fits(px.length, pixels) ? BYTES : null;
    }

    /** 規格の並び（1 ビットは連続）で必要な長さ。偶数に切り上げる。 */
    public static long expectedBytes(int frameSize, int frames, int bits) {
        long pixels = (long) frameSize * frames;
        long n = bits == 1 ? (pixels + 7) / 8 : pixels;
        return n + (n & 1);
    }

    /** フレーム 1 枚を 0/1 の平面にする。長さは {@link #detect} で確かめてあること。 */
    public byte[] plane01(byte[] px, int frame, int frameSize) {
        byte[] out = new byte[frameSize];
        if (this == BYTES) {
            int off = frame * frameSize;
            for (int p = 0; p < frameSize; p++) {
                if (px[off + p] != 0) out[p] = 1;
            }
            return out;
        }
        long base = this == CONTIGUOUS_BITS ? (long) frame * frameSize : (long) frame * ((frameSize + 7) / 8) * 8;
        for (int p = 0; p < frameSize; p++) {
            long bit = base + p;
            if (((px[(int) (bit >> 3)] >> (int) (bit & 7)) & 1) != 0) out[p] = 1;
        }
        return out;
    }

    private static boolean fits(long length, long need) {
        return length == need || ((need & 1) == 1 && length == need + 1);
    }

    private static boolean anyBitFrom(byte[] px, long from) {
        for (long bit = from; bit < (long) px.length * 8; bit++) {
            if (((px[(int) (bit >> 3)] >> (int) (bit & 7)) & 1) != 0) return true;
        }
        return false;
    }
}
