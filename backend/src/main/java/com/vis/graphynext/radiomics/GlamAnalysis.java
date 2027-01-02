/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import java.util.List;
import java.util.Map;

/**
 * GLAM 解析の結果。記述子そのものと、それを潰した特徴量の両方を返す。
 *
 * <p>特徴量 150 個は行列を要約した「答え」だが、解釈に効くのは<b>その手前</b>にある
 * 動径分布関数と親和性行列そのもの（原著論文の図が見せているのはこちら）。数値をそのまま返し、
 * 描画はフロントに任せる。段の関係は {@code fw/texture-radiomics-design.md} §12.9。
 *
 * @param featureCount    この設定で得られる特徴の数（150）
 * @param nBins           離散化のビン数。行列は nBins×nBins
 * @param maxRadius       動径分布を評価した最大距離（ボクセル）
 * @param roiVoxelCount   ROI のボクセル数
 * @param binOccupancy    ビンごとのボクセル数。<b>稀なビンほど g(r) は跳ねる</b>ので、
 *                        曲線を読む前にこれを見る必要がある
 * @param radii           r の値（1..maxRadius）
 * @param selfAffinity    自己親和性 g(α,α,r)。{@code [α][r]}。<b>1.0 が「偶然と区別がつかない」水準</b>
 * @param selfAffinityRandom 同じ並びのランダム参照状態。境界補正が効いていれば 1.0 付近になる
 * @param crossAffinity   異なる濃度値どうしの親和性 g(α,β,r)。{@code [α][β][r]}（対角も含む完全な形）。
 *                        nBins² × maxRadius が大きすぎる設定では <b>null</b>（{@code crossAffinityOmitted}）
 * @param crossAffinityOmitted 上を返さなかった場合の理由（返した場合は null）
 * @param matrices        親和性行列（19 種）。キーは {@code GLAMMatrixType} 名、値は nBins×nBins
 * @param diagonalOnly    自己ペアだけで定義される行列の名前（非対角は意味を持たない）
 * @param features        特徴量 150 個（{@code GLAMFeatureType} 名 → 値）。行列を統計で潰した「答え」。
 *                        ROI にその濃度値が無い等で定義されない特徴は <b>null</b> が入る
 * @param voxelSpacing    <b>計算に使った</b>ボクセル間隔 (x,y,z) mm。等方でなければ距離の意味が歪む
 * @param isotropic       等方ボクセルか
 * @param resampledFrom   リサンプリングした場合の<b>元の</b>ボクセル間隔 (x,y,z) mm。していなければ null
 * @param settings        実際に使われた GLAM の設定（後から値の意味を辿れるように）
 * @param lossyCompressed 元画像が非可逆圧縮（特徴量は圧縮の影響を受ける）
 * @param valueUnit       計算に使った値の単位（{@code HU}・{@code SUVbw}・{@code BQML（未校正）} など）。
 *                        分からなければ空。保存済みの解析で欠けていれば null
 * @param calibration     掛けた校正の記録（{@link ValueCalibration#text()}）。校正しなかったときは空。
 *                        保存済みの解析で欠けていれば null
 * @param maskShifts      マスクの位置をそろえ直して計算した量。そろえていなければ空。保存済みの解析で欠けていれば null
 */
public record GlamAnalysis(
        int featureCount,
        int nBins,
        int maxRadius,
        long roiVoxelCount,
        long[] binOccupancy,
        int[] radii,
        double[][] selfAffinity,
        double[][] selfAffinityRandom,
        double[][][] crossAffinity,
        String crossAffinityOmitted,
        Map<String, double[][]> matrices,
        List<String> diagonalOnly,
        Map<String, Double> features,
        double[] voxelSpacing,
        boolean isotropic,
        double[] resampledFrom,
        Map<String, String> settings,
        boolean lossyCompressed,
        String valueUnit,
        String calibration,
        List<MaskShift> maskShifts) {
}
