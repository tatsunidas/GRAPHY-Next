/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * SR の SCOORD（画像上の図形）の座標と図形の種類。
 *
 * <p>要求は 0 起点の画素 index（列, 行）で受ける（{@code (0, 0)} が左上の画素の中心）。SCOORD の
 * GraphicData は「左上の画素の左上の角が (0, 0)、画素の幅 1」なので、書くときに各座標へ 0.5 を足す
 * （PS3.3 C.18.6。GSPS の書き出しと同じ約束）。
 *
 * <p>SCOORD の図形は POINT・MULTIPOINT・POLYLINE・CIRCLE・ELLIPSE の 5 種。多角形（POLYGON）は
 * 規格に無いので、始点と終点が同じ閉じた POLYLINE として書く。
 */
final class SrScoord {

    /** 画素 index → SCOORD の座標へ足す量。 */
    static final double CENTER_OFFSET = 0.5;

    private static final Set<String> TYPES =
            Set.of("POINT", "MULTIPOINT", "POLYLINE", "POLYGON", "CIRCLE", "ELLIPSE");

    private SrScoord() {
    }

    /** 画素 index → SCOORD の座標。 */
    static double toSr(double pixelIndex) {
        return pixelIndex + CENTER_OFFSET;
    }

    /** SCOORD の座標 → 画素 index（{@link #toSr} の逆）。 */
    static double toPixelIndex(double srCoordinate) {
        return srCoordinate - CENTER_OFFSET;
    }

    /** 図形の種類（大文字にそろえる）。知らない種類は断る。 */
    static String normalizedType(MeasurementReportRequest.Shape shape) {
        String t = shape.graphicType() == null ? "" : shape.graphicType().trim().toUpperCase(Locale.ROOT);
        if (!TYPES.contains(t)) {
            throw new IllegalArgumentException("未知の図形の種類: " + shape.graphicType() + "（対応: " + TYPES + "）");
        }
        return t;
    }

    /** SCOORD の GraphicType（POLYGON は POLYLINE）。 */
    static String graphicType(MeasurementReportRequest.Shape shape) {
        String t = normalizedType(shape);
        return t.equals("POLYGON") ? "POLYLINE" : t;
    }

    /** 点の数・値の範囲を確かめる。 */
    static void validate(MeasurementReportRequest.Shape shape) {
        String t = normalizedType(shape);
        List<Double> p = shape.points();
        if (p == null || p.isEmpty() || p.size() % 2 != 0) {
            throw new IllegalArgumentException("図形の座標は（列, 行）の組です（個数が偶数で 1 つ以上）: " + p);
        }
        for (Double v : p) {
            if (v == null || !Double.isFinite(v) || toSr(v) < 0) {
                throw new IllegalArgumentException("図形の座標が不正です（有限で、画像の左上の角より内側）: " + v);
            }
        }
        int points = p.size() / 2;
        boolean ok = switch (t) {
            case "POINT" -> points == 1;
            case "MULTIPOINT" -> points >= 1;
            case "POLYLINE" -> points >= 2;
            case "POLYGON" -> points >= 3;
            case "CIRCLE" -> points == 2; // 中心と、円周上の 1 点
            case "ELLIPSE" -> points == 4; // 長軸の両端と短軸の両端
            default -> false;
        };
        if (!ok) {
            throw new IllegalArgumentException(t + " の点の数が不正です: " + points + " 点");
        }
    }

    /**
     * GraphicData（FL）に書く座標。画素 index に 0.5 を足し、多角形は始点を終点に足して閉じる
     * （すでに閉じていれば足さない）。
     */
    static float[] graphicData(MeasurementReportRequest.Shape shape) {
        validate(shape);
        List<Double> p = new ArrayList<>(shape.points());
        if (normalizedType(shape).equals("POLYGON")) {
            int n = p.size();
            boolean closed = p.get(0).equals(p.get(n - 2)) && p.get(1).equals(p.get(n - 1));
            if (!closed) {
                p.add(p.get(0));
                p.add(p.get(1));
            }
        }
        float[] out = new float[p.size()];
        for (int i = 0; i < out.length; i++) {
            out[i] = (float) toSr(p.get(i));
        }
        return out;
    }
}
