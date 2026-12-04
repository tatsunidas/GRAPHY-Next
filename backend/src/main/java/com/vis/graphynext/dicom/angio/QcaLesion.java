/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.angio;

/**
 * 1 区間の中で見つかった病変 1 つ分（{@link QcaSrRequest#lesions()} の要素）。
 *
 * <p>数値の意味と単位の規則は {@link QcaSrRequest} の {@code mld} などと同じ。
 * 主病変の値は、要求本体の値と<b>同じ変数から</b>入れる（本体が小数 3 桁で突き合わせて拒否する）。
 *
 * @param number        病変の番号（近位から 1 始まりの連番）
 * @param primary       主病変か（ちょうど 1 つ）
 * @param significance  "significant"（有意）または "reference"（参考）
 * @param origin        由来（"Automatic" / "User-specified" / "User-modified automatic" など）
 * @param touchesEnd    区間の端に接しているか
 * @param unit          "mm" または "px"。null なら要求本体の単位とみなす。違う単位は拒否される
 * @param minimumSource 最狭窄点の決め方（"User-specified (segment minimum 2.800 mm at 28.0 mm)" など）。null 可
 * @param manualCorrection 手修正の内容。全自動なら null
 */
public record QcaLesion(
        int number,
        boolean primary,
        String significance,
        String origin,
        boolean touchesEnd,
        String unit,
        double mld,
        double rvd,
        double pds,
        double pas,
        double lesionLength,
        Mark proximal,
        Mark distal,
        Mark minimum,
        String minimumSource,
        String manualCorrection) {

    /**
     * 印の位置。
     *
     * @param position 中心線に沿った弧長（要求本体の単位）
     * @param column   画像上の列（<b>0 起点の画素 index</b>。SR に書くとき writer が 0.5 を足す）
     * @param row      画像上の行（同上）
     */
    public record Mark(double position, double column, double row) {
    }
}
