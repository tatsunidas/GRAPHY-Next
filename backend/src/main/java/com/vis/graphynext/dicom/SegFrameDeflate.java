/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Fragments;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.zip.DataFormatException;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

/**
 * Deflated Image Frame Compression（{@code 1.2.840.10008.1.2.8.1}、PS3.5 A.4.13）の読み書き。
 * 1 フレームを 1 フラグメントにし、フレームごとに RFC 1951 の Deflate（zlib・gzip の見出しなし）で縮める。
 * 1 ビットの画素は、各フレームを先頭のビットから詰める（非圧縮の連続したビット列とは並びが違う）。
 *
 * <p>データセット全体を縮める Deflated Explicit VR Little Endian（{@code 1.2.840.10008.1.2.1.99}）とは別物。
 */
public final class SegFrameDeflate {

    private SegFrameDeflate() {
    }

    public static boolean is(String transferSyntax) {
        return UID.DeflatedImageFrameCompression.equals(transferSyntax);
    }

    /** PixelData がカプセル化されているか（この形式のまま読み込んだデータセット）。 */
    public static boolean isEncapsulated(Attributes ds) {
        return ds.getValue(Tag.PixelData) instanceof Fragments;
    }

    /** 1 フレームの非圧縮の長さ（1 ビットはバイトへ切り上げる）。 */
    private static int frameBytes(Attributes ds) {
        long pixels = (long) ds.getInt(Tag.Rows, 0) * ds.getInt(Tag.Columns, 0) * ds.getInt(Tag.SamplesPerPixel, 1);
        int bits = ds.getInt(Tag.BitsAllocated, 0);
        long n = bits == 1 ? (pixels + 7) / 8 : pixels * (bits / 8);
        if (pixels <= 0 || bits != 1 && bits != 8 && bits != 16 || n > Integer.MAX_VALUE - 8) {
            throw new IllegalArgumentException("圧縮した画素の大きさが不正です（BitsAllocated=" + bits + "）");
        }
        return (int) n;
    }

    /** フレーム 1 枚を伸長する。長さが画素数と合わなければ、欠けた面を作らずに例外にする。 */
    public static byte[] frame(Attributes ds, int frame) {
        int length = frameBytes(ds);
        int frames = ds.getInt(Tag.NumberOfFrames, 1);
        Fragments fragments = (Fragments) ds.getValue(Tag.PixelData);
        // 先頭は Basic Offset Table。1 フレーム＝1 フラグメント
        if (fragments.size() != frames + 1) {
            throw new IllegalArgumentException("圧縮した画素のフラグメント数がフレーム数と合いません（フレーム "
                    + frames + "、フラグメント " + Math.max(0, fragments.size() - 1) + "）");
        }
        if (!(fragments.get(frame + 1) instanceof byte[] compressed)) {
            throw new IllegalArgumentException("圧縮した画素を読めません（フレーム " + (frame + 1) + "）");
        }
        byte[] out = new byte[length];
        Inflater inflater = new Inflater(true);
        try {
            inflater.setInput(compressed);
            int filled = 0;
            while (filled < length && !inflater.finished()) {
                int n = inflater.inflate(out, filled, length - filled);
                if (n == 0 && (inflater.needsInput() || inflater.needsDictionary())) {
                    break;
                }
                filled += n;
            }
            // 奇数長の画素には、埋めの 1 バイトを含めて縮めた実装もある
            byte[] rest = new byte[2];
            int extra = inflater.finished() ? 0 : inflater.inflate(rest);
            boolean padded = extra == 0 || extra == 1 && (length & 1) == 1 && rest[0] == 0;
            if (filled != length || !padded || !inflater.finished()) {
                throw new IllegalArgumentException("圧縮した画素の長さが合いません（フレーム " + (frame + 1)
                        + "、必要 " + length + " バイト）");
            }
        } catch (DataFormatException e) {
            throw new IllegalArgumentException("圧縮した画素を伸長できません（フレーム " + (frame + 1) + "）", e);
        } finally {
            inflater.end();
        }
        return out;
    }

    /** カプセル化した PixelData を、非圧縮の並び（1 ビットは全フレームを通した連続のビット列）に置き換える。 */
    public static void inflate(Attributes ds) throws IOException {
        int frames = ds.getInt(Tag.NumberOfFrames, 1);
        int length = frameBytes(ds);
        int bits = ds.getInt(Tag.BitsAllocated, 0);
        int pixels = ds.getInt(Tag.Rows, 0) * ds.getInt(Tag.Columns, 0) * ds.getInt(Tag.SamplesPerPixel, 1);
        long total = bits == 1 ? ((long) pixels * frames + 7) / 8 : (long) length * frames;
        if (frames <= 0 || total > Integer.MAX_VALUE - 8) {
            throw new IOException("圧縮した画素が大きすぎます");
        }
        byte[] out = new byte[(int) (total + (total & 1))];
        for (int f = 0; f < frames; f++) {
            byte[] one = frame(ds, f);
            if (bits != 1) {
                System.arraycopy(one, 0, out, f * length, length);
                continue;
            }
            long base = (long) f * pixels;
            for (int p = 0; p < pixels; p++) {
                if (((one[p >> 3] >> (p & 7)) & 1) != 0) {
                    long bit = base + p;
                    out[(int) (bit >> 3)] |= (byte) (1 << (int) (bit & 7));
                }
            }
        }
        ds.setBytes(Tag.PixelData, bits > 8 ? VR.OW : VR.OB, out);
    }

    /** 非圧縮の PixelData（リトルエンディアン）を、フレームごとに縮めたカプセル化の形に置き換える。 */
    public static void deflate(Attributes ds) throws IOException {
        byte[] px = ds.getBytes(Tag.PixelData);
        int frames = ds.getInt(Tag.NumberOfFrames, 1);
        int length = frameBytes(ds);
        int bits = ds.getInt(Tag.BitsAllocated, 0);
        int pixels = ds.getInt(Tag.Rows, 0) * ds.getInt(Tag.Columns, 0) * ds.getInt(Tag.SamplesPerPixel, 1);
        ds.remove(Tag.PixelData);
        Fragments fragments = ds.newFragments(Tag.PixelData, VR.OB, frames + 1);
        fragments.add(new byte[0]);
        for (int f = 0; f < frames; f++) {
            byte[] one = new byte[length];
            if (bits != 1) {
                System.arraycopy(px, f * length, one, 0, length);
            } else {
                long base = (long) f * pixels;
                for (int p = 0; p < pixels; p++) {
                    long bit = base + p;
                    if (((px[(int) (bit >> 3)] >> (int) (bit & 7)) & 1) != 0) {
                        one[p >> 3] |= (byte) (1 << (p & 7));
                    }
                }
            }
            fragments.add(compress(one));
        }
    }

    /** 生の Deflate。奇数バイトになったら 0 を 1 バイト足す（フラグメントは偶数長）。 */
    private static byte[] compress(byte[] data) {
        Deflater deflater = new Deflater(Deflater.BEST_COMPRESSION, true);
        try {
            deflater.setInput(data);
            deflater.finish();
            ByteArrayOutputStream out = new ByteArrayOutputStream(data.length / 8 + 64);
            byte[] buffer = new byte[8192];
            while (!deflater.finished()) {
                out.write(buffer, 0, deflater.deflate(buffer));
            }
            if ((out.size() & 1) != 0) {
                out.write(0);
            }
            return out.toByteArray();
        } finally {
            deflater.end();
        }
    }
}
