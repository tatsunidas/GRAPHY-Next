/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.vis.graphynext.nifti.NiftiHeader;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Set;
import java.util.zip.GZIPInputStream;

/**
 * サーバーが返した画像ファイル（NIfTI）を、送った画像の格子と型の範囲で確かめて読む。
 * 合わないものは<b>直さず</b>断る。
 */
final class InferenceResultFile {

    private static final double TOL = 1e-3;

    private InferenceResultFile() {
    }

    /** マスク: 0 と宣言した番号だけの整数。uint8 に収まる番号だけ。 */
    static byte[] mask(byte[] file, String fileName, InferenceGrid grid, Set<Integer> labels) {
        double[] v = values(file, fileName, grid);
        byte[] out = new byte[v.length];
        for (int i = 0; i < v.length; i++) {
            double x = v[i];
            if (x != 0 && (x != Math.rint(x) || x < 0 || x > 255 || !labels.contains((int) x))) {
                throw new InferenceException("label-out-of-range");
            }
            out[i] = (byte) (int) x;
        }
        return out;
    }

    /** 確率マップ（{@code probability}＝0〜1）か画像。どちらも有限の値だけ。 */
    static float[] floats(byte[] file, String fileName, InferenceGrid grid, boolean probability) {
        double[] v = values(file, fileName, grid);
        float[] out = new float[v.length];
        for (int i = 0; i < v.length; i++) {
            float x = (float) v[i];
            if (!Float.isFinite(x) || (probability && (x < 0 || x > 1))) {
                throw new InferenceException("value-out-of-range");
            }
            out[i] = x;
        }
        return out;
    }

    private static double[] values(byte[] file, String fileName, InferenceGrid grid) {
        String name = fileName == null ? "" : fileName.toLowerCase(java.util.Locale.ROOT);
        if (!name.endsWith(".nii") && !name.endsWith(".nii.gz")) {
            throw new InferenceException("unsupported-result-format");
        }
        int n = grid.voxels();
        long max = (long) n * 8 + 8192;
        try (InputStream in = file.length > 2 && file[0] == 0x1f && file[1] == (byte) 0x8b
                ? new GZIPInputStream(new ByteArrayInputStream(file)) : new ByteArrayInputStream(file)) {
            byte[] raw = in.readNBytes((int) Math.min(Integer.MAX_VALUE - 16, max + 1));
            if (raw.length > max) {
                throw new InferenceException("bad-grid", "too large");
            }
            NiftiHeader h = NiftiHeader.parse(raw);
            checkGrid(h, grid);
            int bits = switch (h.datatype) {
                case NiftiHeader.DT_UINT8, NiftiHeader.DT_INT8 -> 8;
                case NiftiHeader.DT_INT16, NiftiHeader.DT_UINT16 -> 16;
                case NiftiHeader.DT_INT32, NiftiHeader.DT_UINT32, NiftiHeader.DT_FLOAT32 -> 32;
                case NiftiHeader.DT_FLOAT64 -> 64;
                default -> throw new InferenceException("bad-response", "datatype " + h.datatype);
            };
            if (h.voxOffset < 348 || h.voxOffset + (long) n * bits / 8 > raw.length) {
                throw new InferenceException("bad-grid", "data size");
            }
            ByteBuffer b = ByteBuffer.wrap(raw).order(h.byteOrder);
            b.position((int) h.voxOffset);
            double[] out = new double[n];
            for (int i = 0; i < n; i++) {
                double x = switch (h.datatype) {
                    case NiftiHeader.DT_UINT8 -> b.get() & 0xff;
                    case NiftiHeader.DT_INT8 -> b.get();
                    case NiftiHeader.DT_INT16 -> b.getShort();
                    case NiftiHeader.DT_UINT16 -> b.getShort() & 0xffff;
                    case NiftiHeader.DT_INT32 -> b.getInt();
                    case NiftiHeader.DT_UINT32 -> b.getInt() & 0xffffffffL;
                    case NiftiHeader.DT_FLOAT32 -> b.getFloat();
                    default -> b.getDouble();
                };
                out[i] = x * h.sclSlope + h.sclInter;
            }
            return out;
        } catch (IOException e) {
            throw new InferenceException("bad-response", "nifti");
        }
    }

    /** 寸法と sform（RAS）が、送った格子と一致すること。向きの違うものを並べ替えて合わせることはしない。 */
    private static void checkGrid(NiftiHeader h, InferenceGrid g) {
        long nz = h.dim[0] >= 3 ? h.dim[3] : 1;
        if (h.dim[0] < 2 || h.dim[0] > 7 || h.dim[1] != g.dims()[0] || h.dim[2] != g.dims()[1] || nz != g.dims()[2]) {
            throw new InferenceException("bad-grid", "dimensions");
        }
        for (int d = 4; d <= h.dim[0]; d++) {
            if (h.dim[d] != 1) {
                throw new InferenceException("bad-grid", "extra dimension");
            }
        }
        if (h.sformCode <= 0) {
            throw new InferenceException("bad-grid", "no sform");
        }
        double[][] srow = {h.srowX, h.srowY, h.srowZ};
        for (int row = 0; row < 3; row++) {
            double sign = row < 2 ? -1 : 1; // LPS → RAS
            double[] want = {sign * g.iop()[row] * g.spacing()[0], sign * g.iop()[3 + row] * g.spacing()[1],
                    sign * g.sliceStep()[row], sign * g.ipp()[row]};
            for (int col = 0; col < 4; col++) {
                if (!(Math.abs(srow[row][col] - want[col]) <= TOL)) {
                    throw new InferenceException("bad-grid", "affine");
                }
            }
        }
    }
}
