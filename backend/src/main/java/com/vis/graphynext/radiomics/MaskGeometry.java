/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

/**
 * マスク 1 枚（SEG の 1 フレームなど）を、対象画像の 1 枚の格子へ患者座標（LPS・mm）で写す純関数。
 *
 * <p>対象の画素 (i, j) の中心は {@code IPP + i·dx·行方向 + j·dy·列方向}。これをマスク側の画素座標
 * {@code u = (P − IPP_m)·行方向_m / dx_m}、{@code v = (P − IPP_m)·列方向_m / dy_m} に直し、最近傍で採る
 * （ラベルなので補間しない）。マスクの外は 0。面の法線方向のずれは見ない（スライスの選択は呼び出し側が法線射影で行う）。
 *
 * <p>同じ格子（向き・間隔・位置が一致）では u・v が整数に落ちる。浮動小数の誤差で 1 画素ずれないよう、
 * 整数に近い値は丸めてから採る（{@link #SNAP}）。
 *
 * <p>画素間隔が同じマスクは、画素の升目が合っている（ずれが画素のちょうど整数個）ときだけ当てる（{@link #align}）。
 * 画面の取り込み（{@code segRegrid}）と同じ規則。
 */
final class MaskGeometry {

    /** 整数とみなす許容（画素単位）。0.5 画素の境界（最近傍の切り替わり）より十分小さい。 */
    static final double SNAP = 1e-6;

    private MaskGeometry() {}

    /** 面内の写像に要る幾何。向き・間隔・位置のどれかが無い（または不正）なら使えない。 */
    record Plane(double[] iop, double dx, double dy, double[] ipp) {
        boolean usable() {
            return iop != null && iop.length == 6 && ipp != null && ipp.length == 3 && dx > 0 && dy > 0;
        }
    }

    /**
     * @param src    マスクの画素（0 以外が内側）。大きさ {@code mw × mh}、行優先
     * @param target 対象の格子（{@code w × h}）の幾何
     * @param mask   マスクの格子の幾何
     * @param value  内側に書く値
     * @return {@code w × h} の画素（内側は {@code value}、外は 0）
     */
    static byte[] resample(byte[] src, int mw, int mh, Plane mask, Plane target, int w, int h, byte value) {
        byte[] out = new byte[w * h];
        double[] tr = {target.iop()[0], target.iop()[1], target.iop()[2]};
        double[] tc = {target.iop()[3], target.iop()[4], target.iop()[5]};
        double[] mr = {mask.iop()[0], mask.iop()[1], mask.iop()[2]};
        double[] mc = {mask.iop()[3], mask.iop()[4], mask.iop()[5]};
        double[] d0 = {target.ipp()[0] - mask.ipp()[0], target.ipp()[1] - mask.ipp()[1], target.ipp()[2] - mask.ipp()[2]};
        // u(i, j) = (d0 + i·dxT·tr + j·dyT·tc)·mr / dxM = u0 + i·uI + j·uJ（v も同様）
        double u0 = dot(d0, mr) / mask.dx(), uI = target.dx() * dot(tr, mr) / mask.dx(), uJ = target.dy() * dot(tc, mr) / mask.dx();
        double v0 = dot(d0, mc) / mask.dy(), vI = target.dx() * dot(tr, mc) / mask.dy(), vJ = target.dy() * dot(tc, mc) / mask.dy();
        for (int j = 0; j < h; j++) {
            for (int i = 0; i < w; i++) {
                int u = nearest(u0 + i * uI + j * uJ);
                int v = nearest(v0 + i * vI + j * vJ);
                if (u >= 0 && u < mw && v >= 0 && v < mh && src[v * mw + u] != 0) {
                    out[j * w + i] = value;
                }
            }
        }
        return out;
    }

    /** 面内の格子が同じか（向き・間隔・面内の位置が一致し、画素数も同じ）。 */
    static boolean sameGrid(Plane a, int aw, int ah, Plane b, int bw, int bh) {
        if (aw != bw || ah != bh) {
            return false;
        }
        for (int k = 0; k < 6; k++) {
            if (Math.abs(a.iop()[k] - b.iop()[k]) > 1e-4) {
                return false;
            }
        }
        // 面内の位置だけ見る（法線方向は、スライスの選択でずれてよい）。
        double[] d = {b.ipp()[0] - a.ipp()[0], b.ipp()[1] - a.ipp()[1], b.ipp()[2] - a.ipp()[2]};
        double[] r = {a.iop()[0], a.iop()[1], a.iop()[2]};
        double[] c = {a.iop()[3], a.iop()[4], a.iop()[5]};
        if (Math.abs(dot(d, r)) > 1e-3 * a.dx() || Math.abs(dot(d, c)) > 1e-3 * a.dy()) {
            return false;
        }
        return Math.abs(a.dx() - b.dx()) < 1e-6 && Math.abs(a.dy() - b.dy()) < 1e-6;
    }

    /** 面の向き・大きさ・画素間隔の関係（原点は見ない）。 */
    enum Shape {
        /** 向き・大きさ・画素間隔が同じ。 */
        SAME,
        /** 90 度単位の回転・反転だけ（大きさと間隔は同じ）。 */
        TURNED,
        /** 大きさか画素間隔が違う（同じ基準座標系のときだけ当てる）。 */
        RESIZED,
        /** 90 度単位の回転・反転にならない向き。 */
        OBLIQUE
    }

    /** 面内の軸の対応。{@code sx}・{@code sy} は、対象の行方向・列方向がマスクの軸と同じ向きなら +1。 */
    private record Axes(boolean turned, int sx, int sy, double drift, boolean sameSpacing, boolean sameSize) {}

    private static Axes axes(Plane mask, int mw, int mh, Plane target, int w, int h) {
        double[] tx = axis(target.iop(), 0), ty = axis(target.iop(), 3);
        double[] mx = axis(mask.iop(), 0), my = axis(mask.iop(), 3);
        boolean turned = Math.abs(dot(tx, my)) > Math.abs(dot(tx, mx));
        double[] ax = turned ? my : mx, ay = turned ? mx : my;
        int sx = dot(tx, ax) < 0 ? -1 : 1, sy = dot(ty, ay) < 0 ? -1 : 1;
        double[] dx = new double[3], dy = new double[3];
        for (int k = 0; k < 3; k++) {
            dx[k] = tx[k] - sx * ax[k];
            dy[k] = ty[k] - sy * ay[k];
        }
        double drift = Math.sqrt(dot(dx, dx)) * (w - 1) * target.dx() + Math.sqrt(dot(dy, dy)) * (h - 1) * target.dy();
        boolean sameSpacing = Math.abs(target.dx() / (turned ? mask.dy() : mask.dx()) - 1) * (w - 1) < 0.5
                && Math.abs(target.dy() / (turned ? mask.dx() : mask.dy()) - 1) * (h - 1) < 0.5;
        boolean sameSize = (turned ? mh : mw) == w && (turned ? mw : mh) == h;
        return new Axes(turned, sx, sy, drift, sameSpacing, sameSize);
    }

    /** 画面の取り込み（{@code segRegrid}）と同じ判定。向き・間隔の違いは、対象の端まで進んでも半画素未満なら同じとみなす。 */
    static Shape shape(Plane mask, int mw, int mh, Plane target, int w, int h) {
        Axes a = axes(mask, mw, mh, target, w, h);
        if (a.drift() >= 0.5 * Math.min(target.dx(), target.dy())) {
            return Shape.OBLIQUE;
        }
        if (!a.sameSpacing() || !a.sameSize()) {
            return Shape.RESIZED;
        }
        return !a.turned() && a.sx() > 0 && a.sy() > 0 ? Shape.SAME : Shape.TURNED;
    }

    /** 位置の一致の許容 [mm]。画面の取り込み（{@code ippToleranceMm}）と同じ。 */
    static double toleranceMm(Plane target) {
        return Math.max(0.01, 0.05 * Math.min(target.dx(), target.dy()));
    }

    /**
     * 画素間隔が同じマスクの、面内の位置の関係。
     *
     * @param right   画素番号どうしで重ねた場合からの、画像の右へのずれ [画素]
     * @param down    同じく下へのずれ
     * @param shifted 大きさ・間隔は同じで、位置だけがずれている
     * @param whole   画素の升目が合っている（ずれが画素のちょうど整数個）
     */
    record Alignment(double right, double down, boolean shifted, boolean whole) {}

    /** 画素間隔が違うときは null（画素の中心に最も近い画素の値を採るので、升目の一致は問わない）。 */
    static Alignment align(Plane mask, int mw, int mh, Plane target, int w, int h) {
        Axes a = axes(mask, mw, mh, target, w, h);
        if (!a.sameSpacing()) {
            return null;
        }
        double[] mx = axis(mask.iop(), 0), my = axis(mask.iop(), 3);
        double[] d = {target.ipp()[0] - mask.ipp()[0], target.ipp()[1] - mask.ipp()[1], target.ipp()[2] - mask.ipp()[2]};
        double c0 = dot(d, mx) / mask.dx(), r0 = dot(d, my) / mask.dy();
        // 大きさが同じなら、本来は同じ範囲を覆う（反転する軸は反対の端から数える）。違うなら升目だけを見る
        double wantC = a.sameSize() ? ((a.turned() ? a.sy() : a.sx()) < 0 ? mw - 1 : 0) : Math.rint(c0);
        double wantR = a.sameSize() ? ((a.turned() ? a.sx() : a.sy()) < 0 ? mh - 1 : 0) : Math.rint(r0);
        double dc = c0 - wantC, dr = r0 - wantR;
        double tol = toleranceMm(target);
        boolean whole = Math.abs(dc - Math.rint(dc)) * mask.dx() <= tol && Math.abs(dr - Math.rint(dr)) * mask.dy() <= tol;
        boolean shifted = a.sameSize() && (Math.abs(dc) * mask.dx() > tol || Math.abs(dr) * mask.dy() > tol);
        double right = a.turned() ? -dr * a.sx() : -dc * a.sx();
        double down = a.turned() ? -dc * a.sy() : -dr * a.sy();
        return new Alignment(right + 0.0, down + 0.0, shifted, whole);
    }

    /** 塗られた画素の中心が、対象の画像の範囲の外にある（当てると欠ける）。面内の位置だけを見る。 */
    static boolean paintsOutside(byte[] src, int mw, int mh, Plane mask, Plane target, int w, int h) {
        double[] tx = axis(target.iop(), 0), ty = axis(target.iop(), 3);
        double[] mx = axis(mask.iop(), 0), my = axis(mask.iop(), 3);
        double[] d = {mask.ipp()[0] - target.ipp()[0], mask.ipp()[1] - target.ipp()[1], mask.ipp()[2] - target.ipp()[2]};
        for (int v = 0; v < mh; v++) {
            for (int u = 0; u < mw; u++) {
                if (src[v * mw + u] == 0) {
                    continue;
                }
                double[] p = new double[3];
                for (int k = 0; k < 3; k++) {
                    p[k] = d[k] + u * mask.dx() * mx[k] + v * mask.dy() * my[k];
                }
                double i = dot(p, tx) / target.dx(), j = dot(p, ty) / target.dy();
                if (i < -0.5 - SNAP || i > w - 0.5 + SNAP || j < -0.5 - SNAP || j > h - 0.5 + SNAP) {
                    return true;
                }
            }
        }
        return false;
    }

    private static double[] axis(double[] iop, int from) {
        return new double[] {iop[from], iop[from + 1], iop[from + 2]};
    }

    private static int nearest(double x) {
        double r = Math.rint(x);
        if (Math.abs(x - r) < SNAP) {
            return (int) r;
        }
        return (int) Math.floor(x + 0.5);
    }

    private static double dot(double[] a, double[] b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }
}
