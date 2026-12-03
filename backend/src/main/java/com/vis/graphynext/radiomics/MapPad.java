/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import ij.ImagePlus;
import ij.ImageStack;
import ij.process.FloatProcessor;

/**
 * RadiomicsJ の {@code FeatureVisualizationMap}（2.5.2）が、ROI が画像の縁から余白以内にあるときに行う延長の写し。
 * 画像は「縁から外へ、すでに分かっている近傍の平均で埋めていく」方式（marching local mean）で、マスクは 0 で、
 * それぞれ XY に padXY・Z に padZ だけ広げる。
 *
 * <p>切り出し（{@link MapCrop}）で縁に届く ROI を扱うために、同じ延長を全ボリュームに 1 回だけ行って、延長後の座標で切り出す。
 * 手順は RadiomicsJ と同じ（比較は {@code MapCropTest} がビット一致で見る）。RadiomicsJ の版を上げたら、ここも突き合わせる。
 */
final class MapPad {

    private MapPad() {}

    /** マスクを 0 で広げる（延長した画像と重なる位置に揃える）。 */
    static ImagePlus padWithZero(ImagePlus mask, int padXY, int padZ) {
        int w = mask.getWidth();
        int h = mask.getHeight();
        int s = mask.getNSlices();
        int pw = w + 2 * padXY;
        int ph = h + 2 * padXY;
        int ps = s + 2 * padZ;

        ImageStack out = new ImageStack(pw, ph);
        ImageStack stack = mask.getStack();
        for (int z = 0; z < ps; z++) {
            FloatProcessor ip = new FloatProcessor(pw, ph);
            int sourceZ = z - padZ;
            if (sourceZ >= 0 && sourceZ < s) {
                float[] src = (float[]) stack.getProcessor(sourceZ + 1).convertToFloatProcessor().getPixels();
                float[] dst = (float[]) ip.getPixels();
                for (int y = 0; y < h; y++) {
                    System.arraycopy(src, y * w, dst, (y + padXY) * pw + padXY, w);
                }
            }
            out.addSlice(ip);
        }
        ImagePlus padded = new ImagePlus(mask.getTitle() + "_padded", out);
        padded.setCalibration(mask.getCalibration().copy());
        return padded;
    }

    /**
     * 画像を延長する。新しい画素は、すでに分かっている画素に接するものから順に（1 巡で 1 画素ぶん）、
     * 接している分かっている近傍（26 近傍）の平均にする。縁の値の繰り返しは「完全に一定の線」という人工のテクスチャになるので使わない。
     */
    static ImagePlus padWithMarchingLocalMean(ImagePlus image, int padXY, int padZ) {
        int w = image.getWidth();
        int h = image.getHeight();
        int s = image.getNSlices();
        int pw = w + 2 * padXY;
        int ph = h + 2 * padXY;
        int ps = s + 2 * padZ;

        float[][] value = new float[ps][pw * ph];
        boolean[][] known = new boolean[ps][pw * ph];
        ImageStack stack = image.getStack();
        int unknown = ps * pw * ph;
        for (int z = 0; z < s; z++) {
            float[] source = (float[]) stack.getProcessor(z + 1).convertToFloatProcessor().getPixels();
            int pz = z + padZ;
            for (int y = 0; y < h; y++) {
                for (int x = 0; x < w; x++) {
                    int index = (y + padXY) * pw + (x + padXY);
                    value[pz][index] = source[y * w + x];
                    known[pz][index] = true;
                    unknown--;
                }
            }
        }

        int[] frontier = new int[pw * ph];
        float[] filled = new float[pw * ph];
        while (unknown > 0) {
            int grew = 0;
            for (int z = 0; z < ps; z++) {
                int found = 0;
                for (int y = 0; y < ph; y++) {
                    for (int x = 0; x < pw; x++) {
                        int index = y * pw + x;
                        if (known[z][index]) {
                            continue;
                        }
                        double sum = 0d;
                        int count = 0;
                        for (int dz = -1; dz <= 1; dz++) {
                            int zz = z + dz;
                            if (zz < 0 || zz >= ps) {
                                continue;
                            }
                            for (int dy = -1; dy <= 1; dy++) {
                                int yy = y + dy;
                                if (yy < 0 || yy >= ph) {
                                    continue;
                                }
                                for (int dx = -1; dx <= 1; dx++) {
                                    int xx = x + dx;
                                    if (xx < 0 || xx >= pw) {
                                        continue;
                                    }
                                    int neighbour = yy * pw + xx;
                                    if (known[zz][neighbour]) {
                                        sum += value[zz][neighbour];
                                        count++;
                                    }
                                }
                            }
                        }
                        if (count > 0) {
                            frontier[found] = index;
                            filled[found] = (float) (sum / count);
                            found++;
                        }
                    }
                }
                // 1 枚（z）ごとに、走査が終わってから書き込む（RadiomicsJ と同じ順序）
                for (int i = 0; i < found; i++) {
                    value[z][frontier[i]] = filled[i];
                    known[z][frontier[i]] = true;
                }
                grew += found;
                unknown -= found;
            }
            if (grew == 0) {
                break; // 分かっている領域に接するものが無い。残りは 0 のまま
            }
        }

        ImageStack out = new ImageStack(pw, ph);
        for (int z = 0; z < ps; z++) {
            out.addSlice(new FloatProcessor(pw, ph, value[z], null));
        }
        ImagePlus padded = new ImagePlus(image.getTitle() + "_padded", out);
        padded.setCalibration(image.getCalibration().copy());
        return padded;
    }
}
