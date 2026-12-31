/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

/**
 * 塗りが重なっているので Label Map（1 画素に区域番号を 1 つ）では書けない。
 *
 * <p>{@code first}・{@code second} は重なりがいちばん多い組の名前、{@code pixels} はその 2 つが重なる画素数
 * （全スライス・全時相の合計）。
 */
public class SegOverlapException extends IllegalArgumentException {

    private final String first;
    private final String second;
    private final long pixels;

    public SegOverlapException(String first, String second, long pixels) {
        super("「" + first + "」と「" + second + "」が " + pixels
                + " 画素で重なっています。Label Map では重なりを表せないため保存できません");
        this.first = first;
        this.second = second;
        this.pixels = pixels;
    }

    public String first() {
        return first;
    }

    public String second() {
        return second;
    }

    public long pixels() {
        return pixels;
    }
}
