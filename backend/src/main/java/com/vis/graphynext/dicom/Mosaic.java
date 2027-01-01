/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;

/** Siemens モザイク（1 枚の画像に多数のスライスをタイル状に並べた形式）の判定とタイルの割り付け。 */
public final class Mosaic {

    /** Siemens 私的タグ NumberOfImagesInMosaic (0019,100a)。 */
    private static final int TAG_NUMBER_OF_IMAGES_IN_MOSAIC = 0x0019100A;

    /** タイルの割り付け。タイル k は列 {@code k % grid}・行 {@code k / grid} にある。 */
    public record Tiles(int count, int grid, int width, int height) {
    }

    private Mosaic() {
    }

    /** ImageType に "MOSAIC" を含むか（Praparat 準拠）。 */
    public static boolean isMosaic(Attributes ds) {
        if (ds == null) {
            return false;
        }
        String[] types = ds.getStrings(Tag.ImageType);
        if (types != null) {
            for (String t : types) {
                if (t != null && t.trim().equalsIgnoreCase("MOSAIC")) {
                    return true;
                }
            }
            return false;
        }
        String it = ds.getString(Tag.ImageType, "");
        return it != null && it.toUpperCase().contains("MOSAIC");
    }

    /**
     * NumberOfImagesInMosaic を読む。直接 (0019,100a) を試し、ダメなら group 0019 の私的クリエータ（SIEMENS …）の
     * ブロックを走査して該当要素 (0019,bb0a) を読む。無ければ -1。
     */
    public static int numberOfImages(Attributes ds) {
        int n = ds.getInt(TAG_NUMBER_OF_IMAGES_IN_MOSAIC, -1);
        if (n > 0) {
            return n;
        }
        for (int block = 0x10; block <= 0xff; block++) {
            int creatorTag = (0x0019 << 16) | block; // (0019,00bb) 私的クリエータ
            String creator = ds.getString(creatorTag);
            if (creator != null && creator.toUpperCase().contains("SIEMENS")) {
                int elemTag = (0x0019 << 16) | (block << 8) | 0x0a; // (0019,bb0a)
                int v = ds.getInt(elemTag, -1);
                if (v > 0) {
                    return v;
                }
            }
        }
        return -1;
    }

    /** タイルの割り付け（ビューアの切り出しと同じ式）。モザイクでない・割り付けられないときは null。 */
    public static Tiles tiles(Attributes ds) {
        if (!isMosaic(ds)) {
            return null;
        }
        int n = numberOfImages(ds);
        if (n <= 0) {
            return null;
        }
        int grid = (int) Math.ceil(Math.sqrt(n));
        int width = ds.getInt(Tag.Columns, 0) / grid;
        int height = ds.getInt(Tag.Rows, 0) / grid;
        return width > 0 && height > 0 ? new Tiles(n, grid, width, height) : null;
    }
}
