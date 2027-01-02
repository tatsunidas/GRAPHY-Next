/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import com.vis.graphynext.anonymize.PixelCodec;
import com.vis.graphynext.dicom.ParametricMapFrameExpander;
import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import ij.ImagePlus;
import ij.ImageStack;
import ij.measure.Calibration;
import ij.process.ByteProcessor;
import ij.process.FloatProcessor;
import ij.process.ImageProcessor;
import io.github.tatsunidas.radiomics.main.FeatureVisualizationMap;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * RadiomicsJ による Texture 可視化マップ計算エンジン。
 *
 * <p>ターゲットシリーズ（＋任意マスク）を {@code ij.ImagePlus} ボリュームに積み、
 * {@link FeatureVisualizationMap} で voxel-wise 特徴マップを計算する。stride は x,y,z 共通で、
 * XY は RadiomicsJ が間引き、Z はここで間引いたのち、低解像度マップを <b>Trilinear 補間</b>で
 * source 次元へ拡大して幾何を共有する（設計 §8-2）。GUI（{@code show()}）は使わずヘッドレス動作。
 */
@Service
public class RadiomicsMapEngine {

    /** マスクを IOP/IPP で整列できたら "1"、スライス順の対応に落ちたら "0"（マスクの ImagePlus の属性）。 */
    static final String PROP_GEOMETRY_ALIGNED = "geometry-aligned";

    private static final Logger log = LoggerFactory.getLogger(RadiomicsMapEngine.class);

    private final DicomStorageService storage;
    private final MapCheckpointStore checkpoints;
    /** テスト用: false なら従来どおり全ボリュームを RadiomicsJ へ渡す（切り出しとの全画素一致の比較に使う）。 */
    boolean cropEnabled = true;
    private final PixelCodec codec;

    public RadiomicsMapEngine(DicomStorageService storage, MapCheckpointStore checkpoints, PixelCodec codec) {
        this.storage = storage;
        this.checkpoints = checkpoints;
        this.codec = codec;
    }

    /**
     * 非可逆になりうる転送構文。JPEG 2000（.91）・HTJ2K（.203）・JPEG XL（.112）は可逆の符号も入れられるが、
     * 転送構文からは区別できないので非可逆として扱う（警告を出しすぎる側に倒す）。
     */
    static final Set<String> LOSSY_TRANSFER_SYNTAXES = Set.of(
            UID.JPEGBaseline8Bit, UID.JPEGExtended12Bit, UID.JPEGLSNearLossless,
            UID.JPEG2000, UID.HTJ2K, UID.JPEGXL);

    /**
     * 計算結果と、その途中結果のキー。派生シリーズの取り込みが済んだら
     * {@link #discardCheckpoints} で途中結果を消す（失敗・キャンセルでは残して、再投入で続きから）。
     */
    public record Computed(MapResult map, String checkpointKey, int checkpointSlices, int restoredSlices,
                           List<MaskShift> maskShifts) {
    }

    /** マップ計算結果（source 次元の float ボリューム＋幾何）。 */
    public record MapResult(
            int width, int height, int slices,
            float[][] data,                 // [z][width*height] row-major float（32bit 原値）
            String featureName,             // "GLCM_JointEntropy" 等（SeriesDescription/RescaleType 用）
            double[] imageOrientationPatient,
            double pixelSpacingRow, double pixelSpacingCol,
            List<double[]> ippPerZ,         // z ごとの ImagePositionPatient（無ければ null 要素）
            List<String> srcSopPerZ,        // z ごとの元 SOPInstanceUID（SourceImageSequence 用）
            String frameOfReferenceUid,
            boolean lossyCompressed,        // 元画像が非可逆圧縮（特徴量は圧縮の影響を受ける）
            ValueCalibration valueCalibration) { // 読み込みで掛けた校正（値の単位・係数）

        /** 校正の記録なし（従来の作り方）。 */
        public MapResult(int width, int height, int slices, float[][] data, String featureName,
                         double[] imageOrientationPatient, double pixelSpacingRow, double pixelSpacingCol,
                         List<double[]> ippPerZ, List<String> srcSopPerZ, String frameOfReferenceUid,
                         boolean lossyCompressed) {
            this(width, height, slices, data, featureName, imageOrientationPatient, pixelSpacingRow,
                    pixelSpacingCol, ippPerZ, srcSopPerZ, frameOfReferenceUid, lossyCompressed,
                    ValueCalibration.UNSET);
        }
    }

    /** ターゲット（＋任意マスク）から 1 特徴のマップを計算する（進み具合は見ない）。 */
    public MapResult compute(TextureSeriesRequest req) throws IOException {
        return compute(req, TextureProgress.NONE);
    }

    /**
     * 読み込んだボリュームとマスク、そして幾何。
     *
     * <p>マップ生成（{@link #compute}）と GLAM 解析（{@link GlamAnalysisService}）は、
     * <b>同じ材料</b>から出発する — 同じシリーズを同じ (C,T) で積み、同じ規則でマスクを Z 整列し、
     * 同じ校正を載せる。違うのはそこから先だけなので、ここまでを 1 か所にまとめる。
     *
     * <p>{@code width}/{@code height}/{@code slices} と {@code calibration} は<b>計算に使う格子</b>
     * のもの。リサンプリングが有効なら元シリーズの格子とは異なり、そのときだけ
     * {@code resampling} に元の格子と逆変換が入る（{@link TextureResampling}）。
     * 一方 {@code ippByZ}/{@code sopPerZ} は<b>常に元シリーズの z</b> で並ぶ。
     *
     * <p>{@code normalPositionsMm} は、**計算に使う格子の各スライス**の、法線方向の位置（{@code IPP·法線}、mm、
     * 向きは IOP の法線のまま）。取り直し（{@code rectified}）のときは取り直した格子の位置（元の IPP は使えない）、
     * そうでなければ元のスライスの位置。Next のリサンプリングで格子が変わったとき、読み込みが失敗したときは null。
     *
     * <p>{@code originLps} は、計算に使う格子の (0,0,0) の画素中心の患者座標（LPS、mm）。取り直したときは取り直した格子の原点、
     * そうでなければ先頭スライスの IPP。別の断面への再スライス（{@link LpsResampler}）に使う。分からないときは null。
     */
    public record LoadedVolume(
            ImagePlus image,
            ImagePlus mask,
            int width, int height, int slices,
            int label,
            boolean hasMask,
            Calibration calibration,
            double[] imageOrientationPatient,
            double pixelSpacingRow, double pixelSpacingCol,
            Map<Integer, double[]> ippByZ,
            String[] sopPerZ,
            String frameOfReferenceUid,
            TextureResampling.Grid resampling,
            boolean lossyCompressed,
            ValueCalibration valueCalibration,
            double[] normalPositionsMm,
            boolean rectified,
            double[] originLps,
            List<MaskShift> maskShifts) {

        /** そろえ直しの記録なし（従来の呼び出し元・試験用）。 */
        public LoadedVolume(ImagePlus image, ImagePlus mask, int width, int height, int slices, int label,
                            boolean hasMask, Calibration calibration, double[] imageOrientationPatient,
                            double pixelSpacingRow, double pixelSpacingCol, Map<Integer, double[]> ippByZ,
                            String[] sopPerZ, String frameOfReferenceUid, TextureResampling.Grid resampling,
                            boolean lossyCompressed, ValueCalibration valueCalibration, double[] normalPositionsMm,
                            boolean rectified, double[] originLps) {
            this(image, mask, width, height, slices, label, hasMask, calibration, imageOrientationPatient,
                    pixelSpacingRow, pixelSpacingCol, ippByZ, sopPerZ, frameOfReferenceUid, resampling,
                    lossyCompressed, valueCalibration, normalPositionsMm, rectified, originLps, List.of());
        }

        /** 格子の原点の記録なし（従来の呼び出し元・試験用）。再スライスはできない。 */
        public LoadedVolume(ImagePlus image, ImagePlus mask, int width, int height, int slices, int label,
                            boolean hasMask, Calibration calibration, double[] imageOrientationPatient,
                            double pixelSpacingRow, double pixelSpacingCol, Map<Integer, double[]> ippByZ,
                            String[] sopPerZ, String frameOfReferenceUid, TextureResampling.Grid resampling,
                            boolean lossyCompressed, ValueCalibration valueCalibration, double[] normalPositionsMm,
                            boolean rectified) {
            this(image, mask, width, height, slices, label, hasMask, calibration, imageOrientationPatient,
                    pixelSpacingRow, pixelSpacingCol, ippByZ, sopPerZ, frameOfReferenceUid, resampling,
                    lossyCompressed, valueCalibration, normalPositionsMm, rectified, null, List.of());
        }

        /**
         * 値の種類・位置の記録なし（従来の呼び出し元・試験用）。{@code normalPositionsMm} は null（位置は IPP から求める）、
         * 取り直しなし。
         */
        public LoadedVolume(ImagePlus image, ImagePlus mask, int width, int height, int slices, int label,
                            boolean hasMask, Calibration calibration, double[] imageOrientationPatient,
                            double pixelSpacingRow, double pixelSpacingCol, Map<Integer, double[]> ippByZ,
                            String[] sopPerZ, String frameOfReferenceUid, TextureResampling.Grid resampling,
                            boolean lossyCompressed, ValueCalibration valueCalibration) {
            this(image, mask, width, height, slices, label, hasMask, calibration, imageOrientationPatient,
                    pixelSpacingRow, pixelSpacingCol, ippByZ, sopPerZ, frameOfReferenceUid, resampling,
                    lossyCompressed, valueCalibration, null, false, null, List.of());
        }

        /** 校正の記録なし（従来の呼び出し元・試験用）。 */
        public LoadedVolume(ImagePlus image, ImagePlus mask, int width, int height, int slices, int label,
                            boolean hasMask, Calibration calibration, double[] imageOrientationPatient,
                            double pixelSpacingRow, double pixelSpacingCol, Map<Integer, double[]> ippByZ,
                            String[] sopPerZ, String frameOfReferenceUid, TextureResampling.Grid resampling,
                            boolean lossyCompressed) {
            this(image, mask, width, height, slices, label, hasMask, calibration, imageOrientationPatient,
                    pixelSpacingRow, pixelSpacingCol, ippByZ, sopPerZ, frameOfReferenceUid, resampling,
                    lossyCompressed, ValueCalibration.UNSET, null, false, null, List.of());
        }
    }

    /**
     * {@link #load} の {@code settings} に入れる、PET の校正の指定のキー（{@link RoiFeatureRequest#calibration}）。
     * 無いときは校正を扱わない（従来の経路）。テクスチャのマップと GLAM 解析は、
     * {@link TextureSeriesRequest#calibration}・{@link GlamAnalysisRequest#calibration}（既定 auto＝PET は SUVbw）を
     * ここへ入れて読む。フィルタ済みシリーズ（{@link FilteredSeriesRequest#calibration}）も同じ。最大断面は渡さない。
     */
    /** 値なし（NaN）を含むシリーズも読む（1）。呼び出し側が {@link NanReach} で入力としてよいか判定する。ROI 特徴量とマップだけが付ける。 */
    public static final String ALLOW_NAN_SETTING = "GRAPHY_ALLOW_NAN";

    public static final String CALIBRATION_SETTING = "graphy.calibration";

    /** ターゲット（＋任意マスク）から 1 特徴のマップを計算する。 */
    public MapResult compute(TextureSeriesRequest req, TextureProgress progress) throws IOException {
        return computeResumable(req, progress).map();
    }

    /** {@link #compute} と同じ計算。スライスごとの途中結果を使い（あれば続きから）、キーも返す。 */
    public Computed computeResumable(TextureSeriesRequest req, TextureProgress progress) throws IOException {
        TextureSeriesRequest.checkCalibration(req.calibration());
        // 校正の指定は読み込みにだけ渡す（req.settings() は RadiomicsJ と途中結果のキーに使われるので汚さない）
        LoadedVolume vol = load(req.studyInstanceUid(), req.sourceSeriesUid(), req.channel(), req.timePoint(),
                req.maskSeriesUid(), req.maskChannel(), parseLabel(req),
                withAllowNaN(TextureSeriesRequest.loadSettings(req.settings(), req.calibration())));
        requireNanAcceptable(req, vol);
        return computeFrom(req, progress, vol);
    }

    /**
     * 値なし（NaN）を含む入力は、窓が届く範囲（カーネルの半径と余白の小さいほう）に NaN が無いときだけ計算する。
     * ROI の内側・届く範囲にあれば、窓の値が静かに変わる（NaN を出さずに別の値になる）ので断る。マスクが無い（全面が ROI）ときも断る。
     */
    private void requireNanAcceptable(TextureSeriesRequest req, LoadedVolume vol) {
        float[][] img = NanReach.slicesOf(vol.image(), vol.slices());
        if (NanReach.countNaN(img) == 0) {
            return;
        }
        boolean[][] roi = NanReach.insideOf(vol.mask(), vol.width(), vol.height(), vol.slices());
        int kernel = req.filterSize() > 0 ? oddUp(req.filterSize()) : 7;
        int margin = req.margin() != null ? Math.max(0, req.margin()) : FeatureVisualizationMap.DEFAULT_MARGIN;
        NanReach.MapNan st = NanReach.assessForMap(img, roi, vol.width(), vol.height(), kernel, margin, req.force2D());
        if (st == NanReach.MapNan.INSIDE || st == NanReach.MapNan.REACHED) {
            throw new IllegalArgumentException("値の無い画素（NaN・無限大）を含むシリーズは、"
                    + (st == NanReach.MapNan.INSIDE ? "ROI の内側に NaN があるため" : "窓が届く範囲（ROI から "
                    + NanReach.mapReachVoxels(kernel, margin) + " 画素以内）に NaN があるため")
                    + "テクスチャを計算できません（窓の値が静かに変わります）。ROI の外が値なしのマップ"
                    + "（テクスチャマップなど）を入力にした可能性があります。元の画像のシリーズを入力にしてください。");
        }
    }

    /** 読み込みの設定に「値なし（NaN）を含むシリーズも読む」を足した写し。 */
    static Map<String, String> withAllowNaN(Map<String, String> loadSettings) {
        Map<String, String> out = new HashMap<>(loadSettings);
        out.put(ALLOW_NAN_SETTING, "1");
        return out;
    }

    /** 他の計算が RadiomicsJ を使っていて、見積もりのための試し計算ができない。 */
    public static final class EstimateBusyException extends RuntimeException {
        EstimateBusyException() {
            super("別の Radiomics 計算が実行中のため、見積もりできません");
        }
    }

    /**
     * 実行前の見積もり。本番と同じ読み込み（マスクの Z 整列・リサンプリング込み）をし、窓数を数え、
     * 同じ特徴量・カーネルで少数の窓を試し計算して 1 窓あたりの時間を測る。結果は保存しない。
     * 他の計算が RadiomicsJ を使っているときは待たずに {@link EstimateBusyException}。
     */
    public TextureEstimate estimate(TextureSeriesRequest req) throws IOException {
        long t0 = System.nanoTime();
        LoadedVolume vol = load(req.studyInstanceUid(), req.sourceSeriesUid(), req.channel(), req.timePoint(),
                req.maskSeriesUid(), req.maskChannel(), parseLabel(req), req.settings());
        return estimateFrom(req, vol, (System.nanoTime() - t0) / 1e6);
    }

    /** {@link #estimate} の、読み込み済みボリュームからの部分（試験で合成ボリュームを渡せるように分けてある）。 */
    TextureEstimate estimateFrom(TextureSeriesRequest req, LoadedVolume vol, double loadMs) {
        ImagePlus img = vol.image();
        ImagePlus mask = vol.mask();
        int nZ = vol.slices();
        int label = vol.label();
        int filterSize = req.filterSize() > 0 ? oddUp(req.filterSize()) : 7;
        int stride = Math.max(1, req.stride());
        boolean d2 = req.force2D();
        int margin = req.margin() != null ? Math.max(0, req.margin()) : FeatureVisualizationMap.DEFAULT_MARGIN;
        boolean glam = GlamMapSupport.isGlam(req.feature());
        if (glam) {
            GlamMapSupport.validate(req, nZ, vol.hasMask(), isotropyWarning(vol.calibration()));
        }
        // スライスごとの窓数（本番と同じ stride の数え方）。
        int v = Math.max(1, Math.min(255, label));
        int w = vol.width();
        int h = vol.height();
        ImageStack ms = mask.getStack();
        long[] perSlice = new long[nZ];
        long windows = 0;
        for (int z = 0; z < nZ; z++) {
            ImageProcessor ip = ms.getProcessor(z + 1);
            long n = 0;
            for (int y = 0; y < h; y += stride) {
                for (int x = 0; x < w; x += stride) {
                    if (ip.getf(x, y) >= v) n++;
                }
            }
            perSlice[z] = n;
            windows += n;
        }
        if (windows == 0) {
            return new TextureEstimate(0, nZ, 0, 0);
        }

        TextureFeatureCatalog.BuiltFeature built =
                TextureFeatureCatalog.build(req.feature(), req.settings(), filterSize);

        // 本番と同じ呼び出し（本物のマスク・同じ stride）で、窓がいちばん多いスライスと少ないスライスを 1 枚ずつ測る。
        // 1 枚の時間 = 固定分 + 窓数 × 窓あたり、の 2 点から両方を出す。窓が 0 のスライスがあればそれも測る。
        int heavy = 0, light = -1, empty = -1;
        for (int z = 0; z < nZ; z++) {
            if (perSlice[z] > perSlice[heavy]) heavy = z;
        }
        for (int z = 0; z < nZ; z++) {
            if (perSlice[z] == 0) { if (empty < 0) empty = z; continue; }
            if (light < 0 || perSlice[z] < perSlice[light]) light = z;
        }
        // 本番（computePerSlice）と同じ切り出し: マスクがあれば ROI の外接箱へ切って 1 枚ずつ計算する。
        MapCrop plan = vol.hasMask() && cropEnabled ? MapCrop.plan(mask, margin, filterSize, d2, stride) : null;
        final MapCrop cropPlan = plan != null && plan.fallbackReason() == null ? plan : null;
        final MapCrop.Source cropSrc = cropPlan != null ? cropPlan.source(img, mask) : null; // 縁に届くときの延長（本番と同じ）
        final int hz = heavy, lz = light; // 切り出すとき、窓の無いスライスは本番でも計算しない（時間 0）
        double[] t = new double[3]; // heavy, light, empty
        Runnable trial = () -> {
            if (lz >= 0 && lz != hz) {
                timeOnce(img, mask, cropPlan, cropSrc, lz, built, filterSize, d2, stride, margin); // 初回（JIT・確保）を捨てる
                t[1] = timeOnce(img, mask, cropPlan, cropSrc, lz, built, filterSize, d2, stride, margin);
            } else {
                timeOnce(img, mask, cropPlan, cropSrc, hz, built, filterSize, d2, stride, margin);
            }
            t[0] = timeOnce(img, mask, cropPlan, cropSrc, hz, built, filterSize, d2, stride, margin);
        };
        Boolean ran = RadiomicsLock.tryGet(() -> {
            try {
                if (glam) {
                    GlamMapSupport.runWithSettings(req.settings(), () -> { trial.run(); return null; });
                } else {
                    trial.run();
                }
            } catch (RuntimeException e) {
                throw e;
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            return Boolean.TRUE;
        });
        if (ran == null) {
            throw new EstimateBusyException();
        }
        boolean twoPoints = lz >= 0 && lz != hz && perSlice[hz] != perSlice[lz];
        long estMs = TextureEstimate.estimateMs(loadMs, perSlice, perSlice[hz], t[0],
                twoPoints ? perSlice[lz] : 0, twoPoints ? t[1] : 0, cropPlan != null ? 0 : -1);
        log.info("[texture] estimate: {} windows, {} slices; heavy slice {} windows {} ms, light slice {} windows {} ms, {} -> {} ms (load {} ms)",
                windows, nZ, perSlice[hz], Math.round(t[0]), twoPoints ? perSlice[lz] : 0, Math.round(t[1]),
                cropPlan != null ? "cropped" : "whole", estMs, Math.round(loadMs));
        return new TextureEstimate(windows, nZ, (int) Math.min(Integer.MAX_VALUE, perSlice[hz] + (twoPoints ? perSlice[lz] : 0)), estMs);
    }

    /** {@link #computePerSlice} の 1 枚ぶん（切り出しあり・なしの両方）と同じ呼び出しの所要 ms。 */
    private static double timeOnce(ImagePlus img, ImagePlus mask, MapCrop cropPlan, MapCrop.Source cropSrc, int z,
                                   TextureFeatureCatalog.BuiltFeature built, int filterSize, boolean d2, int stride,
                                   int margin) {
        long t0 = System.nanoTime();
        MapCrop.Region region = cropPlan != null && !cropPlan.emptySlice(z) ? cropPlan.region(z) : null;
        if (cropPlan != null && (cropPlan.emptySlice(z) || region != null)) {
            if (region != null) {
                ImagePlus cImg = MapCrop.cropImage(cropSrc.img(), region);
                ImagePlus cMask = MapCrop.cropMask(cropSrc.mask(), region);
                FeatureVisualizationMap.generateFeatureMap(cImg, cMask, cropPlan.cropSlice(region, z), built.calculator(),
                        filterSize, d2, stride, margin, (done, total) -> { });
            }
        } else {
            FeatureVisualizationMap.generateFeatureMap(img, mask, z + 1, built.calculator(), filterSize, d2, stride,
                    margin, (done, total) -> { });
        }
        return (System.nanoTime() - t0) / 1e6;
    }

    /** 取り込みが済んだ計算の途中結果を消す。 */
    public void discardCheckpoints(Computed c) {
        checkpoints.clear(c.checkpointKey(), c.checkpointSlices());
    }

    /**
     * シリーズを {@code ij.ImagePlus} のボリュームに積み、マスクを Z 整列し、校正を載せ、
     * 設定で要求されていればリサンプリングする。
     */
    public LoadedVolume load(String studyInstanceUid, String sourceSeriesUid, int channel, int timePoint,
                             String maskSeriesUid, int maskChannel, int label,
                             Map<String, String> settings) throws IOException {
        return load(studyInstanceUid, sourceSeriesUid, channel, timePoint, maskSeriesUid, maskChannel, label,
                settings, false);
    }

    /**
     * @param allowRectify true: 間隔が一様でない・チルトのあるシリーズを、直交・等間隔の格子へ取り直して返す
     *                     （{@link VolumeRectifier}）。スカラー値を返す解析（ROI 特徴量・GLAM）だけが使う。
     *                     取り直した格子は元のスライスと対応しないので、マップ・フィルタ済みシリーズ・最大断面など、
     *                     結果を元のスライスへ戻す解析は false（一様でなければ理由を添えて断る）。
     */
    public LoadedVolume load(String studyInstanceUid, String sourceSeriesUid, int channel, int timePoint,
                             String maskSeriesUid, int maskChannel, int label,
                             Map<String, String> settings, boolean allowRectify) throws IOException {
        SeriesLayout layout = storage.seriesLayout(studyInstanceUid, sourceSeriesUid);
        if (layout == null || layout.cells().isEmpty()) {
            throw new IllegalArgumentException("ターゲットシリーズにフレームがありません: " + sourceSeriesUid);
        }
        int ch = clampDim(channel, layout.nC());
        int tp = clampDim(timePoint, layout.nT());
        final boolean allowNaN = settings != null && "1".equals(settings.get(ALLOW_NAN_SETTING));

        // 指定 (C,T) に一致するセルを z 昇順で収集し、連続ボリュームとして扱う。
        // （T/C が空間位置と一致しない＝各グローバル z にそのセルが無いシリーズでも成立する。）
        Map<Integer, double[]> ippByZGlobal = new HashMap<>();
        if (layout.zSpatial() != null) {
            for (SeriesLayout.ZSpatial zs : layout.zSpatial()) {
                if (zs.imagePositionPatient() != null) ippByZGlobal.put(zs.z(), zs.imagePositionPatient());
            }
        }
        List<SeriesLayout.Cell> sel = new ArrayList<>();
        for (SeriesLayout.Cell cell : layout.cells()) {
            if (cell.c() == ch && cell.t() == tp) sel.add(cell);
        }
        sel.sort(java.util.Comparator.comparingInt(SeriesLayout.Cell::z));
        if (sel.isEmpty()) {
            throw new IllegalArgumentException("選択した C/T にフレームがありません (c=" + ch + ", t=" + tp
                    + ", nC=" + layout.nC() + ", nT=" + layout.nT() + ")");
        }
        int nZ = sel.size();
        final int srcNZ = nZ; // 元のスライス数（取り直しやリサンプリングで nZ が変わる前）
        String[] sopPerZ = new String[nZ];
        int[] framePerZ = new int[nZ];
        Map<Integer, double[]> ippByZ = new HashMap<>(); // k(連続) → IPP
        for (int k = 0; k < nZ; k++) {
            SeriesLayout.Cell c = sel.get(k);
            sopPerZ[k] = c.sopInstanceUid();
            framePerZ[k] = c.frame();
            double[] ipp = ippByZGlobal.get(c.z());
            if (ipp != null) ippByZ.put(k, ipp);
        }

        // 旧版のマップの誤宣言は、PET の校正（別の理由で先に失敗する）より前に断る。画素の読み込み時の判定も残す
        Attributes firstHeader = headerOf(sopPerZ[0]);
        if (firstHeader != null) {
            requireNotMisdeclaredMap(firstHeader, sopPerZ[0]);
        }
        ValueCalibration valueCal = resolveCalibration(settings, sopPerZ);

        // ターゲットボリュームを積む（dcm4che で画素をデコード。圧縮なら PixelCodec で伸長）。
        int w = 0, h = 0;
        boolean lossy = false;
        Calibration cal = null;
        List<ImageProcessor> procs = new ArrayList<>(nZ);
        for (int z = 0; z < nZ; z++) {
            Loaded loaded = openBySop(sopPerZ[z], framePerZ[z]);
            if (loaded == null) {
                throw new IllegalArgumentException("スライスをデコードできません z=" + z + " sop=" + sopPerZ[z]
                        + "（backend ログを確認してください）");
            }
            lossy |= loaded.lossy();
            long nan = allowNaN ? 0 : countNaN(loaded.ip());
            if (nan > 0) {
                // 窓の中の NaN を離散化がどう扱うか（RadiomicsJ）を確かめられていないので、黙って計算しない
                throw new IllegalArgumentException("値の無い画素（NaN・無限大）を含むシリーズはテクスチャを計算できません"
                        + "（z=" + z + " に " + nan + " 画素）。Parametric Map の NaN は背景などの「値なし」です。");
            }
            procs.add(valueCal.scales() ? scaled(loaded.ip(), valueCal.scale()) : loaded.ip());
            if (cal == null && loaded.cal() != null && loaded.cal().calibrated()) cal = loaded.cal();
            w = loaded.ip().getWidth();
            h = loaded.ip().getHeight();
        }
        if (w <= 0 || h <= 0) throw new IllegalStateException("画像サイズを取得できません");
        log.info("[texture] target loaded: c={} t={} slices={} ({}x{})", ch, tp, nZ, w, h);
        ImageStack imgStack = new ImageStack(w, h);
        for (ImageProcessor ip : procs) imgStack.addSlice(ip);
        ImagePlus img = new ImagePlus("texture-src", imgStack);
        Calibration finalCal = (cal != null) ? cal.copy() : img.getCalibration();
        if (layout.pixelSpacingCol() > 0 && layout.pixelSpacingRow() > 0) {
            finalCal.pixelWidth = layout.pixelSpacingCol();
            finalCal.pixelHeight = layout.pixelSpacingRow();
            finalCal.setUnit("mm");
        }
        // スライス間隔。距離をボクセル格子で測る族（GLAM）は、これが無いと Z だけ 1mm 扱いになる。
        // 全スライスの IPP の法線射影から決める（先頭 2 枚の距離をシリーズ全体の代表にしない）。
        SliceLayout targetLayout = SliceLayout.of(ippList(ippByZ, nZ), layout.imageOrientationPatient());
        boolean rectify = !targetLayout.isRegularGrid();
        if (rectify && !allowRectify) {
            // 不等間隔・欠損・チルトのシリーズを直交・等間隔の格子として積むと、体積・形状が黙って誤る。
            throw new IllegalArgumentException(targetLayout.irregularityMessage());
        }
        if (rectify && targetLayout.kind() == SliceLayout.Kind.DUPLICATES) {
            throw new IllegalArgumentException(targetLayout.irregularityMessage()); // 同じ位置のスライスは補間できない
        }
        double spacingZ = targetLayout.nominalSpacing();
        if (spacingZ > 0) {
            finalCal.pixelDepth = spacingZ;
        }
        img.setCalibration(finalCal);

        // マスク（任意）。無ければ全面マスク（LABEL で塗り）。ある場合は IOP/IPP で Z 整列。
        boolean hasMask = maskSeriesUid != null && !maskSeriesUid.isBlank();
        Set<MaskShift> maskShifts = new LinkedHashSet<>(); // 位置をそろえ直したマスクの記録（結果に注記する）
        ImagePlus mask = buildMask(studyInstanceUid, maskSeriesUid, maskChannel, tp, w, h, nZ, label,
                layout.imageOrientationPatient(), ippByZ, targetLayout,
                layout.pixelSpacingCol(), layout.pixelSpacingRow(), layout.frameOfReferenceUID(), maskShifts);

        double[] rectifiedOrigin = null;
        if (rectify) {
            // 不等間隔・欠損・チルト: 直交・等間隔の格子へ取り直す（画像は線形補間、マスクは最近傍）。
            // 取り直したボリュームは元のスライスと対応しない（ippByZ / sopPerZ は元のまま）。
            int srcSlices = nZ, srcW = w, srcH = h;
            float[][] src = new float[nZ][];
            byte[][] msk = new byte[nZ][];
            for (int z = 0; z < nZ; z++) {
                src[z] = (float[]) procs.get(z).convertToFloat().getPixels();
                msk[z] = (byte[]) mask.getStack().getProcessor(z + 1).getPixels();
            }
            double dz = targetLayout.nominalSpacing();
            VolumeRectifier.Result rr = VolumeRectifier.rectify(src, msk, w, h, finalCal.pixelWidth, finalCal.pixelHeight,
                    layout.imageOrientationPatient(), ippList(ippByZ, nZ), dz);
            ImageStack is2 = new ImageStack(rr.width(), rr.height());
            ImageStack ms2 = new ImageStack(rr.width(), rr.height());
            for (int z = 0; z < rr.nSlices(); z++) {
                is2.addSlice(new ij.process.FloatProcessor(rr.width(), rr.height(), rr.slices()[z]));
                ms2.addSlice(new ByteProcessor(rr.width(), rr.height(), rr.mask()[z], null));
            }
            rectifiedOrigin = rr.origin();
            ImagePlus newMask = new ImagePlus("texture-mask", ms2);
            newMask.setProp(PROP_GEOMETRY_ALIGNED, mask.getProp(PROP_GEOMETRY_ALIGNED));
            mask = newMask;
            img = new ImagePlus("texture-src", is2);
            finalCal.pixelDepth = dz;
            img.setCalibration(finalCal);
            w = rr.width();
            h = rr.height();
            nZ = rr.nSlices();
            log.info("[texture] rectified: {} slices -> {} slices (dz={} mm, gaps {}-{} mm, tilt {} deg, in-plane {}x{} -> {}x{}), "
                            + "linear interpolation for the image, nearest for the mask",
                    srcSlices, nZ, String.format("%.3f", dz), String.format("%.3f", targetLayout.minGap()),
                    String.format("%.3f", targetLayout.maxGap()), String.format("%.1f", targetLayout.tiltDeg()),
                    srcW, srcH, w, h);
        }

        // リサンプリング（環境設定 ▸ テクスチャ）。ここから先は計算格子で進み、
        // マップは最後に元の格子へ戻す（幾何は元シリーズと一致させる）。
        TextureResampling.Grid grid = null;
        double[] target = TextureResampling.targetSpacing(settings);
        double[] source = {finalCal.pixelWidth, finalCal.pixelHeight, finalCal.pixelDepth};
        if (target != null && source[0] > 0 && source[1] > 0 && source[2] > 0
                && !TextureResampling.alreadyMatches(source, target)) {
            int[] planned = TextureResampling.plan(w, h, nZ, source, target);
            ImagePlus[] resampled = TextureResampling.resample(img, mask, label, target);
            img = resampled[0];
            mask = resampled[1];
            grid = TextureResampling.Grid.of(w, h, nZ, img.getWidth(), img.getHeight(), img.getNSlices(),
                    source, target);
            finalCal = img.getCalibration();
            log.info("[texture] resampled: {}x{}x{} ({}, {}, {} mm) -> {}x{}x{} ({}, {}, {} mm)",
                    w, h, nZ, source[0], source[1], source[2],
                    img.getWidth(), img.getHeight(), img.getNSlices(), target[0], target[1], target[2]);
            if (img.getWidth() != planned[0] || img.getHeight() != planned[1] || img.getNSlices() != planned[2]) {
                // 見積りと実際がずれたら、ここで気づけるようにしておく（増加率のガードが空振りする）。
                log.warn("[texture] resample grid differs from the estimate ({}x{}x{})",
                        planned[0], planned[1], planned[2]);
            }
            w = img.getWidth();
            h = img.getHeight();
            nZ = img.getNSlices();
            if (hasMask && windowCount(mask, label, 1) == 0) {
                // 粗い格子へ落とすと薄い ROI は部分体積しきい値を通らずに消える。ここで気づかないと
                // 「全面ゼロのマップが黙って出来上がる」側に落ちる（package-info の注意書き）。
                throw new IllegalArgumentException(String.format(
                        "リサンプリング (%s mm) で ROI が消えました。元の ROI が目標間隔に対して薄すぎます。"
                                + "目標間隔を細かくするか、リサンプリングを無効にしてください。",
                        String.join(", ", String.valueOf(target[0]), String.valueOf(target[1]),
                                String.valueOf(target[2]))));
            }
        } else if (target != null) {
            log.info("[texture] resampling requested but the volume is already ({}, {}, {} mm) -> skipped",
                    source[0], source[1], source[2]);
        }

        // 計算格子の各スライスの法線方向の位置。取り直したときは、取り直した格子の位置（先頭は最小位置、dz 刻み）。
        double[] nrmForPos = normalOf(layout.imageOrientationPatient());
        double[] normalPositions = null;
        double[] originLps = null;
        if (nrmForPos != null && grid == null && ippByZ != null) {
            if (rectify) {
                originLps = rectifiedOrigin;
                double tMin = Double.POSITIVE_INFINITY;
                for (double[] ipp : ippList(ippByZ, srcNZ)) {
                    tMin = Math.min(tMin, dot(ipp, nrmForPos));
                }
                normalPositions = new double[nZ];
                for (int m = 0; m < nZ; m++) {
                    normalPositions[m] = tMin + m * finalCal.pixelDepth;
                }
            } else if (ippByZ.size() == nZ) {
                originLps = ippByZ.get(0) == null ? null : ippByZ.get(0).clone();
                normalPositions = new double[nZ];
                for (int z = 0; z < nZ; z++) {
                    double[] ipp = ippByZ.get(z);
                    normalPositions[z] = ipp == null ? Double.NaN : dot(ipp, nrmForPos);
                }
            }
        }
        return new LoadedVolume(img, mask, w, h, nZ, label, hasMask, finalCal,
                layout.imageOrientationPatient(), layout.pixelSpacingRow(), layout.pixelSpacingCol(),
                ippByZ, sopPerZ, layout.frameOfReferenceUID(), grid, lossy, valueCal, normalPositions, rectify, originLps,
                List.copyOf(maskShifts));
    }

    /** 画素値に係数を掛ける（float のまま。NaN は NaN のまま）。PET の SUV 校正だけが使う。 */
    private static ImageProcessor scaled(ImageProcessor ip, double scale) {
        FloatProcessor fp = ip instanceof FloatProcessor f ? f : ip.convertToFloatProcessor();
        float[] px = (float[]) fp.getPixels();
        for (int i = 0; i < px.length; i++) {
            px[i] = (float) (px[i] * scale);
        }
        return fp;
    }

    /** 1 インスタンスの DICOM ヘッダ（画素の前まで）。読めなければ null。 */
    private Attributes headerOf(String sop) throws IOException {
        Path path = storage.resolveInstanceFile(sop);
        if (path == null) {
            return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            return in.readDatasetUntilPixelData();
        }
    }

    /**
     * 読み込みで画素値に掛ける校正を決める。{@code settings} に {@link #CALIBRATION_SETTING} が無ければ何もしない（従来）。
     * 決め方は {@link ValueCalibration#resolve}（ヘッダだけから決める純粋な関数）。
     */
    private ValueCalibration resolveCalibration(Map<String, String> settings, String[] sopPerZ) throws IOException {
        String req = settings == null ? null : settings.get(CALIBRATION_SETTING);
        if (req == null) {
            return ValueCalibration.UNSET;
        }
        Attributes first = headerOf(sopPerZ[0]);
        if (first == null) {
            throw new IllegalArgumentException("校正に必要な DICOM ヘッダを読めません（sop=" + sopPerZ[0] + "）");
        }
        Attributes last = null;
        if (sopPerZ.length > 1 && !sopPerZ[0].equals(sopPerZ[sopPerZ.length - 1])) {
            last = headerOf(sopPerZ[sopPerZ.length - 1]);
        }
        return ValueCalibration.resolve(req, first, last);
    }

    /** {@link #load} で揃えた材料からマップを計算する（compute の後半）。 */
    Computed computeFrom(TextureSeriesRequest req, TextureProgress progress, LoadedVolume vol) {
        ImagePlus img = vol.image();
        ImagePlus mask = vol.mask();
        int w = vol.width();
        int h = vol.height();
        int nZ = vol.slices();
        int label = vol.label();
        boolean hasMask = vol.hasMask();
        Calibration finalCal = vol.calibration();
        Map<Integer, double[]> ippByZ = vol.ippByZ();
        String[] sopPerZ = vol.sopPerZ();
        int filterSize = req.filterSize() > 0 ? oddUp(req.filterSize()) : 7;
        int stride = Math.max(1, req.stride());
        boolean d2 = req.force2D();
        int margin = req.margin() != null ? Math.max(0, req.margin()) : FeatureVisualizationMap.DEFAULT_MARGIN;

        boolean glam = GlamMapSupport.isGlam(req.feature());
        if (glam) {
            // 3D 専用・カーネル下限・マスク必須。ここで弾かないと RadiomicsJ の例外がボクセルごとに
            // 握り潰され、全面ゼロのマップが黙って出来上がる。
            GlamMapSupport.validate(req, nZ, hasMask, isotropyWarning(finalCal));
            long windows = windowCount(mask, label, stride);
            log.info("[texture][GLAM] {} windows, estimated {} s (kernel={}, maxRadius={})",
                    windows, GlamMapSupport.estimateMillis(windows, filterSize) / 1000,
                    filterSize, GlamMapSupport.maxRadiusFor(filterSize, req.settings()));
            if (GlamMapSupport.dependsOnBoundaryCorrection(req.feature())) {
                log.warn("[texture][GLAM] '{}' は境界補正が入ると 1 に張り付きます。"
                        + "BOOL_GLAM_boundaryCorrection=0 での実行を検討してください。", req.feature());
            }
        }

        // calculator（族→ラムダ）。GLAM は窓の大きさで maxRadius が決まるためカーネル径を渡す。
        TextureFeatureCatalog.BuiltFeature built =
                TextureFeatureCatalog.build(req.feature(), req.settings(), filterSize);

        final int mapW = w;
        final int mapH = h;
        long t0 = System.currentTimeMillis();
        TextureProgress sink = (progress != null) ? progress : TextureProgress.NONE;
        String ckptKey = checkpoints.key(req, vol, filterSize, stride, d2, margin);
        int[] restoredCount = new int[1];
        float[][] full = runMap(glam, req, () -> computePerSlice(img, mask, built, filterSize, d2, stride, margin,
                mapW, mapH, nZ, sink, ckptKey, restoredCount, hasMask && cropEnabled));
        log.info("[texture] map '{}' {}x{}x{} stride={} filter={} margin={} in {} ms",
                built.displayName(), w, h, nZ, stride, filterSize, margin, System.currentTimeMillis() - t0);

        // マスクつきのとき、ROI の外は RadiomicsJ が実値 0.0 を書いている（画素値 < 1 が外）。
        // 0 は実在する値と区別できないので、値なし（NaN）にする。チェックポイントは生の値のまま
        // （NaN はここで付けるので、再開しても同じ結果になる）。
        boolean[][] inside = hasMask ? NanReach.insideOf(mask, w, h, nZ) : null;
        if (inside != null && vol.resampling() == null) {
            TextureResampling.blankOutside(full, inside);
        }

        // リサンプリングして計算した場合は、元シリーズの格子へ戻してから DICOM 化する
        // （派生シリーズの幾何を元と一致させ、Fusion で重ねられる状態を保つ）。
        int outW = w;
        int outH = h;
        int outZ = nZ;
        if (vol.resampling() != null) {
            TextureResampling.Grid grid = vol.resampling();
            full = TextureResampling.toSourceGrid(full, w, h, nZ, grid);
            if (inside != null) {
                // 補間の後で付ける（先に NaN を入れると補間で ROI の内側へ広がる）。
                TextureResampling.blankOutside(full, TextureResampling.insideOnSourceGrid(inside, w, h, nZ, grid));
            }
            outW = grid.sourceWidth();
            outH = grid.sourceHeight();
            outZ = grid.sourceSlices();
            log.info("[texture] map mapped back to the source grid {}x{}x{}", outW, outH, outZ);
        }

        List<double[]> ippList = new ArrayList<>(outZ);
        List<String> sopList = new ArrayList<>(outZ);
        for (int z = 0; z < outZ; z++) {
            ippList.add(ippByZ.get(z));
            sopList.add(sopPerZ[z]);
        }
        return new Computed(new MapResult(outW, outH, outZ, full,
                built.displayName(),
                vol.imageOrientationPatient(),
                vol.pixelSpacingRow(), vol.pixelSpacingCol(),
                ippList, sopList, vol.frameOfReferenceUid(), vol.lossyCompressed(), vol.valueCalibration()), ckptKey, nZ, restoredCount[0], vol.maskShifts());
    }

    /**
     * GLAM なら {@code RadiomicsJ.glam*} を設定で上書きしてから走らせ、必ず元へ戻す
     * （プロセス広域の static なので直列化される）。それ以外の族はそのまま走らせる。
     */
    private float[][] runMap(boolean glam, TextureSeriesRequest req, java.util.function.Supplier<float[][]> body) {
        if (!glam) {
            return body.get();
        }
        try {
            return GlamMapSupport.runWithSettings(req.settings(), body::get);
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("GLAM マップの計算に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 非等方ボクセルの説明（等方なら null）。GLAM は距離をボクセル格子で測るため効いてくる。 */
    private static String isotropyWarning(Calibration cal) {
        double sx = cal.pixelWidth, sy = cal.pixelHeight, sz = cal.pixelDepth;
        double tolerance = 1e-3 * Math.max(sx, Math.max(sy, sz));
        if (Math.abs(sx - sy) <= tolerance && Math.abs(sx - sz) <= tolerance) {
            return null;
        }
        return String.format("ボクセルが等方ではありません (%.4f, %.4f, %.4f mm)。"
                + "GLAM は距離をボクセル格子で測るため、等方へリサンプリングした画像を使ってください。", sx, sy, sz);
    }

    /** スライス index 順の IPP 一覧（無いスライスは null）。 */
    private static List<double[]> ippList(Map<Integer, double[]> ippByZ, int nZ) {
        List<double[]> out = new ArrayList<>(nZ);
        for (int z = 0; z < nZ; z++) out.add(ippByZ.get(z));
        return out;
    }

    /** stride を踏まえて実際に特徴計算が走る窓の数（＝マスク内のサンプル点）。 */
    private static long windowCount(ImagePlus mask, int label, int stride) {
        int v = Math.max(1, Math.min(255, label));
        ImageStack st = mask.getStack();
        long count = 0;
        for (int z = 0; z < mask.getNSlices(); z++) {
            ImageProcessor ip = st.getProcessor(z + 1);
            for (int y = 0; y < ip.getHeight(); y += stride) {
                for (int x = 0; x < ip.getWidth(); x += stride) {
                    if (ip.getf(x, y) >= v) count++;
                }
            }
        }
        return count;
    }

    /**
     * 1 スライスずつ計算する（RadiomicsJ の {@code slice} 指定。<b>全スライス一括と全画素一致する</b>ことを
     * 族 6＋GLAM × 2D/3D × stride × margin × マスクで確認済み: {@code fw/cache-store.md}）。
     * 1 枚終わるごとに途中結果を保存し、同じ入力の再投入では保存済みの枚をそのまま使う。
     *
     * <p>stride&gt;1 は XY のみ RadiomicsJ が間引き（<b>Z は常に全スライス</b>）、得られた各スライス
     * （outW×outH）を <b>Bilinear 補間で source 次元（w×h）へ拡大</b>する。保存するのは補間<b>前</b>の
     * 計算結果。キャンセルは 1 枚終わって保存した<b>後</b>の {@code progress} から投げられる。
     *
     * @param key 途中結果のキー。null なら保存も復元もしない
     */
    private float[][] computePerSlice(ImagePlus img, ImagePlus mask, TextureFeatureCatalog.BuiltFeature built,
                                      int filterSize, boolean d2, int stride, int margin, int w, int h, int s,
                                      TextureProgress progress, String key, int[] restoredOut, boolean crop) {
        int outW = (int) Math.ceil((double) w / stride);
        int outH = (int) Math.ceil((double) h / stride);
        MapCrop plan = null;
        if (crop) {
            plan = MapCrop.plan(mask, margin, filterSize, d2, stride);
            if (plan.fallbackReason() == null) {
                log.info("[texture] cropped per slice{}: {}", plan.padded() ? " (ROI reaches the image border: padded as RadiomicsJ does)" : "",
                        plan.describe());
            } else {
                log.info("[texture] not cropped, whole volume {}x{}x{}: {}", w, h, s, plan.fallbackReason());
                plan = null;
            }
        }
        final MapCrop cropPlan = plan;
        final MapCrop.Source cropSrc = cropPlan != null ? cropPlan.source(img, mask) : null;
        boolean misaligned = false;
        float[][] full = new float[s][];
        int restored = 0;
        progress.update(0, s);
        for (int z = 0; z < s; z++) {
            float[] low = key == null ? null : checkpoints.load(key, z, outW * outH).orElse(null);
            if (low != null) {
                restored++;
            } else {
                int slice = z + 1;
                if (cropPlan != null && cropPlan.emptySlice(z)) {
                    // マスクの無いスライスは窓が 1 つも無い（RadiomicsJ は ROI の外に 0f を書く）
                    low = new float[outW * outH];
                } else if (cropPlan != null && cropPlan.region(z) != null) {
                    MapCrop.Region r = cropPlan.region(z);
                    ImagePlus cImg = MapCrop.cropImage(cropSrc.img(), r);
                    ImagePlus cMask = MapCrop.cropMask(cropSrc.mask(), r);
                    int cSlice = cropPlan.cropSlice(r, z);
                    ImagePlus one = RadiomicsLock.get(() -> FeatureVisualizationMap.generateFeatureMap(cImg, cMask, cSlice,
                            built.calculator(), filterSize, d2, stride, margin, (done, total) -> { }));
                    float[] part = (float[]) one.getStack().getProcessor(1).convertToFloatProcessor().getPixels();
                    low = new float[outW * outH];
                    cropPlan.place(r, part, one.getWidth(), one.getHeight(), low, outW, outH);
                } else {
                    if (cropPlan != null && !misaligned) {
                        misaligned = true;
                        log.info("[texture] slice {}: no crop origin on the output grid (stride {}), computed on the whole volume", z, stride);
                    }
                    // 抽出がスライスの切れ目で割り込めるよう、1 枚ずつ取る（RadiomicsLock）。
                    ImagePlus one = RadiomicsLock.get(() -> FeatureVisualizationMap.generateFeatureMap(img, mask, slice,
                            built.calculator(), filterSize, d2, stride, margin, (done, total) -> { }));
                    low = (float[]) one.getStack().getProcessor(1).convertToFloatProcessor().getPixels();
                }
                if (key != null && low.length == outW * outH) {
                    checkpoints.save(key, z, low);
                }
            }
            full[z] = (stride <= 1) ? low : expand(low, outW, outH, w, h, stride);
            progress.update(z + 1, s);
        }
        restoredOut[0] = restored;
        if (restored > 0) {
            log.info("[texture] {} of {} slices restored from checkpoints", restored, s);
        }
        return full;
    }

    private static float[] expand(float[] low, int outW, int outH, int w, int h, int stride) {
        float[] dst = new float[w * h];
        for (int sy = 0; sy < h; sy++) {
            double fy = (double) sy / stride;
            for (int sx = 0; sx < w; sx++) {
                double fx = (double) sx / stride;
                dst[sy * w + sx] = bilinear(low, outW, outH, fx, fy);
            }
        }
        return dst;
    }

    /** 低解像度スライス low[outW*outH] を Bilinear 補間サンプルする（XY のみ）。 */
    private static float bilinear(float[] low, int outW, int outH, double fx, double fy) {
        int x0 = clamp((int) Math.floor(fx), 0, outW - 1);
        int y0 = clamp((int) Math.floor(fy), 0, outH - 1);
        int x1 = Math.min(x0 + 1, outW - 1);
        int y1 = Math.min(y0 + 1, outH - 1);
        double dx = clamp01(fx - x0), dy = clamp01(fy - y0);
        float c00 = low[y0 * outW + x0], c10 = low[y0 * outW + x1];
        float c01 = low[y1 * outW + x0], c11 = low[y1 * outW + x1];
        double c0 = c00 * (1 - dx) + c10 * dx;
        double c1 = c01 * (1 - dx) + c11 * dx;
        return (float) (c0 * (1 - dy) + c1 * dy);
    }

    /**
     * マスク ImagePlus を作る。マスクシリーズがあれば <b>IOP/IPP ベースで Z 整列</b>して積む
     * （Fusion と同方針: 各ターゲットスライスに対し、法線投影距離が最も近いマスクスライスを採用）。
     * マスク画素は <b>値 ≥ 0.5 を LABEL</b> として二値化する。IOP/IPP 不明・OutOfRange の場合は
     * <b>スライスオーダー（index）</b>にフォールバックする。分岐は必ずログ出力する。マスク未指定は全面。
     */
    private ImagePlus buildMask(String studyInstanceUid, String maskSeriesUid, int maskChannel, int timePoint,
                               int w, int h, int nZ, int label,
                               double[] targetIop, Map<Integer, double[]> targetIppByZ,
                               SliceLayout targetLayout, double targetPixelCol, double targetPixelRow,
                               String targetFrameOfReference, Set<MaskShift> shifts)
            throws IOException {
        if (maskSeriesUid == null || maskSeriesUid.isBlank()) {
            log.info("[texture] mask: none specified -> full-face mask (label={})", label);
            return fullFaceMask(w, h, nZ, label);
        }
        SeriesLayout ml = storage.seriesLayout(studyInstanceUid, maskSeriesUid);
        if (ml == null || ml.cells().isEmpty()) {
            log.warn("[texture] mask: series '{}' empty -> full-face mask", maskSeriesUid);
            return fullFaceMask(w, h, nZ, label);
        }
        int mCh = clampDim(maskChannel, ml.nC()); // SEG マルチセグメント=マルチ C の選択。

        // マスクの選択チャンネルのセルを z 昇順で収集（ターゲット同様、連続スタックとして扱う）。
        Map<Integer, double[]> maskIppGlobal = new HashMap<>();
        if (ml.zSpatial() != null) {
            for (SeriesLayout.ZSpatial zs : ml.zSpatial()) {
                if (zs.imagePositionPatient() != null) maskIppGlobal.put(zs.z(), zs.imagePositionPatient());
            }
        }
        // 時相を持つマスクは、画像と同じ時相の面を使う（別の時相の形で代用しない）。
        int mT = ml.nT() > 1 ? timePoint : 0;
        List<SeriesLayout.Cell> mSel = new ArrayList<>();
        for (SeriesLayout.Cell cell : ml.cells()) {
            if (cell.c() == mCh && cell.t() == mT) mSel.add(cell);
        }
        if (mSel.isEmpty() && ml.nT() > 1) {
            throw new IllegalArgumentException("マスクに、この時相（" + (timePoint + 1) + "）の塗りがありません");
        }
        mSel.sort(java.util.Comparator.comparingInt(SeriesLayout.Cell::z));
        if (mSel.isEmpty()) {
            log.warn("[texture] mask channel c={} (nC={}) has no frames -> full-face mask", mCh, ml.nC());
            return fullFaceMask(w, h, nZ, label);
        }
        int mZ = mSel.size();
        if (ml.nC() > 1) {
            log.info("[texture] mask channel selected: c={} of nC={} ({} slices, series={})", mCh, ml.nC(), mZ, maskSeriesUid);
        }
        double[][] maskIpp = new double[mZ][];
        // マスクは本来の大きさのまま持つ（対象の格子への写しは、スライスの対応が決まってから患者座標で行う）。
        ByteProcessor[] maskRaw = new ByteProcessor[mZ];
        for (int k = 0; k < mZ; k++) {
            SeriesLayout.Cell c = mSel.get(k);
            maskIpp[k] = maskIppGlobal.get(c.z());
            Loaded l = openBySop(c.sopInstanceUid(), c.frame());
            maskRaw[k] = (l != null) ? binarize(l.ip(), l.ip().getWidth(), l.ip().getHeight(), label) : null;
        }

        // 幾何整列の可否: ターゲット法線＋両者 IPP が揃うか。
        double[] normal = normalOf(targetIop);
        boolean geomOk = normal != null && hasAllIpp(targetIppByZ, nZ) && anyIpp(maskIpp);
        int[] mapZ = new int[nZ]; // ターゲット z → 採用するマスク z（-1=空）
        if (geomOk) {
            // マスク各 z の法線投影位置。
            double[] mProj = new double[mZ];
            boolean[] mHas = new boolean[mZ];
            for (int z = 0; z < mZ; z++) {
                if (maskIpp[z] != null && maskIpp[z].length == 3) { mProj[z] = dot(maskIpp[z], normal); mHas[z] = true; }
            }
            // 許容差はスライス間隔の半分（最近傍マッチ）。これにより、マスク端の外側にある
            // ターゲットスライス（≒1 スライス間隔だけ離れる）が端のマスクを拾わず空になる。
            // 間隔はターゲットとマスクの**実際の間隔**の大きい方（マスクが粗い格子でも、その 1 枚が覆う範囲のターゲットを拾う）。
            // 以前は先頭 2 枚のターゲット間隔だけで決めていたため、画像と別の格子のマスクを取りこぼした。
            double maskSpacing = SliceLayout.of(java.util.Arrays.asList(maskIpp), targetIop).nominalSpacing();
            double nominalTarget = targetLayout.nominalSpacing() > 0 ? targetLayout.nominalSpacing() : 1.0;
            double tol = 0.5 * Math.max(nominalTarget, maskSpacing); // 局所間隔が不明なときの既定
            int outOfRange = 0;
            for (int z = 0; z < nZ; z++) {
                double tPos = dot(targetIppByZ.get(z), normal);
                // そのスライスの局所間隔（隣り合うスライスとの間隔の大きい方）の半分。ターゲットの間隔が不等でも、
                // 間隔の狭い所でマスクの端の外側のスライスまで拾わない。
                double localTol = 0.5 * Math.max(Math.max(targetLayout.localGap(z), nominalTarget), maskSpacing);
                tol = localTol;
                int best = -1;
                double bestD = Double.MAX_VALUE;
                for (int mz = 0; mz < mZ; mz++) {
                    if (!mHas[mz] || maskRaw[mz] == null) continue;
                    double d = Math.abs(tPos - mProj[mz]);
                    if (d < bestD) { bestD = d; best = mz; }
                }
                if (best >= 0 && bestD <= tol) {
                    mapZ[z] = best;
                } else {
                    // 幾何整列あり かつ マスク範囲外（OutOfRange）: そこにマスクは無い → 空スライス。
                    // （index フォールバックすると無関係なマスクを載せてしまうため採用しない。）
                    mapZ[z] = -1;
                    outOfRange++;
                }
            }
            log.info("[texture] mask: IOP/IPP-aligned (srcZ={}, maskZ={}, tol={}mm, outOfRange={} -> empty)",
                    nZ, mZ, String.format("%.3f", tol), outOfRange);
        } else {
            for (int z = 0; z < nZ; z++) mapZ[z] = (z < mZ && maskRaw[z] != null) ? z : -1;
            log.info("[texture] mask: geometry unknown (targetIOP={}, targetIPP={}, maskIPP={}) -> slice-order mapping (srcZ={}, maskZ={})",
                    normal != null, hasAllIpp(targetIppByZ, nZ), anyIpp(maskIpp), nZ, mZ);
        }

        // 面内: 対象とマスクの向き・間隔・位置がそろえば患者座標で写す（SEG は元画像と IPP の面内の位置・間隔が違うことがある）。
        // そろわないとき、大きさが同じなら画素格子が同じとみなし、違うときは断る。
        boolean inPlane = geomOk && ml.pixelSpacingCol() > 0 && ml.pixelSpacingRow() > 0 && targetPixelCol > 0
                && targetPixelRow > 0 && ml.imageOrientationPatient() != null && targetIop != null;
        // 90 度単位の回転・反転にならない面と、基準座標系が同じと確かめられない格子違いは、当てない（画面の取り込みと同じ規則）
        ByteProcessor first = java.util.Arrays.stream(maskRaw).filter(java.util.Objects::nonNull).findFirst().orElse(null);
        double[] targetIpp = targetIppByZ.get(0);
        if (inPlane && first != null && targetIpp != null) {
            MaskGeometry.Shape shape = MaskGeometry.shape(
                    new MaskGeometry.Plane(ml.imageOrientationPatient(), ml.pixelSpacingCol(), ml.pixelSpacingRow(), targetIpp),
                    first.getWidth(), first.getHeight(),
                    new MaskGeometry.Plane(targetIop, targetPixelCol, targetPixelRow, targetIpp), w, h);
            if (shape == MaskGeometry.Shape.OBLIQUE) {
                throw new IllegalArgumentException("マスクの面が画像に対して斜めです。90 度単位の回転・反転ではない向きは当てられません。");
            }
            String maskFrame = ml.frameOfReferenceUID();
            boolean known = maskFrame != null && targetFrameOfReference != null;
            if (shape != MaskGeometry.Shape.SAME && (known ? !maskFrame.equals(targetFrameOfReference)
                    : shape == MaskGeometry.Shape.RESIZED)) {
                throw new IllegalArgumentException("マスクの格子が画像と違い、基準座標系（Frame of Reference UID）が同じと確かめられません。");
            }
        }
        if (inPlane) {
            requireAligned(maskRaw, maskIpp, mapZ, geomOk ? normal : null, ml, targetIop, targetIppByZ, targetLayout,
                    targetPixelCol, targetPixelRow, w, h, targetFrameOfReference, shifts);
        }
        int shifted = 0;
        ImageStack ms = new ImageStack(w, h);
        for (int z = 0; z < nZ; z++) {
            int mz = mapZ[z];
            if (mz < 0 || maskRaw[mz] == null) {
                ms.addSlice(emptyMask(w, h));
                continue;
            }
            ByteProcessor raw = maskRaw[mz];
            MaskGeometry.Plane mp = new MaskGeometry.Plane(ml.imageOrientationPatient(), ml.pixelSpacingCol(),
                    ml.pixelSpacingRow(), maskIpp[mz]);
            MaskGeometry.Plane tp = new MaskGeometry.Plane(targetIop, targetPixelCol, targetPixelRow,
                    targetIppByZ.get(z));
            if (inPlane && mp.usable() && tp.usable()) {
                if (!MaskGeometry.sameGrid(mp, raw.getWidth(), raw.getHeight(), tp, w, h)) {
                    shifted++;
                    if (MaskGeometry.paintsOutside((byte[]) raw.getPixels(), raw.getWidth(), raw.getHeight(), mp, tp, w, h)) {
                        throw new IllegalArgumentException("マスクの塗りが画像の外にはみ出します。欠けた塗りでは計算しません。");
                    }
                }
                ByteProcessor bp = new ByteProcessor(w, h,
                        MaskGeometry.resample((byte[]) raw.getPixels(), raw.getWidth(), raw.getHeight(), mp, tp, w, h,
                                (byte) Math.max(1, Math.min(255, label))));
                ms.addSlice(bp);
            } else if (raw.getWidth() == w && raw.getHeight() == h) {
                ms.addSlice(raw);
            } else {
                throw new IllegalArgumentException("マスクの大きさが画像と違い、そろえ直すための位置・向き・画素間隔がありません。");
            }
        }
        if (inPlane) {
            log.info("[texture] mask: in-plane mapped by patient coordinates ({} of {} slices on a different grid than the target)",
                    shifted, nZ);
        }
        ImagePlus out = new ImagePlus("texture-mask", ms);
        out.setProp(PROP_GEOMETRY_ALIGNED, geomOk ? "1" : "0");
        return out;
    }

    /**
     * 塗りのあるマスクの面が、位置をそろえて当てられるか（画面の取り込みと同じ規則）。当てられなければ理由を添えて断り、
     * 位置だけがずれていてそろえた量は {@code shifts} に足す。
     *
     * <p>面内: 画素間隔が同じなら、ずれが画素のちょうど整数個のときだけ当てる。大きさも同じ面が整数個ずれているときは、
     * 基準座標系が同じと確かめられることが条件。面に垂直な向き: スライスの間隔が画像と同じ並びなのに、対象の範囲で
     * どのスライスの面にも重ならないマスクは当てない（位置だけがずれている）。スライスの間隔が違うマスク（最も近い面を
     * 使う）と、範囲の外の面は、従来どおり。
     */
    private static void requireAligned(ByteProcessor[] maskRaw, double[][] maskIpp, int[] mapZ, double[] normal,
                                       SeriesLayout ml, double[] targetIop, Map<Integer, double[]> targetIppByZ,
                                       SliceLayout targetLayout, double targetPixelCol, double targetPixelRow,
                                       int w, int h, String targetFrameOfReference, Set<MaskShift> shifts) {
        boolean sameSpace = ml.frameOfReferenceUID() != null && ml.frameOfReferenceUID().equals(targetFrameOfReference);
        boolean sameSlicePitch = normal != null && samePitch(maskIpp, normal, targetLayout.nominalSpacing(),
                Math.max(0.01, 0.05 * Math.min(targetPixelCol, targetPixelRow)));
        for (int mz = 0; mz < maskRaw.length; mz++) {
            ByteProcessor raw = maskRaw[mz];
            if (raw == null || maskIpp[mz] == null || !painted(raw)) {
                continue;
            }
            // 面内のずれは、その面がいちばん近い対象のスライスと比べる（チルトでは面内の原点がスライスごとに違う）
            int nearest = -1;
            double distance = Double.MAX_VALUE;
            for (int z = 0; z < mapZ.length; z++) {
                double[] p = targetIppByZ.get(z);
                if (p == null) continue;
                double d = normal == null ? (mapZ[z] == mz ? 0 : Double.MAX_VALUE)
                        : Math.abs(dot(p, normal) - dot(maskIpp[mz], normal));
                if (d < distance) {
                    distance = d;
                    nearest = z;
                }
            }
            if (nearest < 0) {
                continue;
            }
            MaskGeometry.Plane mp = new MaskGeometry.Plane(ml.imageOrientationPatient(), ml.pixelSpacingCol(),
                    ml.pixelSpacingRow(), maskIpp[mz]);
            MaskGeometry.Plane tp = new MaskGeometry.Plane(targetIop, targetPixelCol, targetPixelRow,
                    targetIppByZ.get(nearest));
            if (!mp.usable() || !tp.usable()) {
                continue;
            }
            double gap = Math.max(targetLayout.localGap(nearest), targetLayout.nominalSpacing());
            boolean beyond = normal != null && distance >= (gap > 0 ? gap : 1.0) - MaskGeometry.toleranceMm(tp);
            if (beyond) {
                continue; // 対象の範囲の外の面
            }
            MaskGeometry.Alignment a = MaskGeometry.align(mp, raw.getWidth(), raw.getHeight(), tp, w, h);
            if (a != null && a.shifted() && !sameSpace) {
                throw new IllegalArgumentException(
                        "マスクの位置がずれていて、基準座標系（Frame of Reference UID）が同じと確かめられません。");
            }
            if (a != null && !a.whole()) {
                throw new IllegalArgumentException("マスクの位置が画像と合いません（" + offsetText(a.right(), a.down())
                        + "のずれ）。ずれが画素の整数個のときだけ、そろえて計算します。");
            }
            if (sameSlicePitch && distance > MaskGeometry.toleranceMm(tp)) {
                throw new IllegalArgumentException(String.format(
                        "マスクの位置が画像と合いません（面に垂直な向きに %.2f mm のずれ）。どのスライスの面にも重ならないマスクは計算に使いません。",
                        distance));
            }
            if (a != null && a.shifted()) {
                int right = (int) Math.rint(a.right()), down = (int) Math.rint(a.down());
                shifts.add(new MaskShift(right, down, right * targetPixelCol, down * targetPixelRow));
            }
        }
    }

    /** マスクの面どうしの距離が、どれも対象のスライス間隔の整数倍か（1 枚だけのマスクは同じとみなす）。 */
    private static boolean samePitch(double[][] maskIpp, double[] normal, double pitch, double tol) {
        double first = Double.NaN;
        for (double[] p : maskIpp) {
            if (p == null) continue;
            double at = dot(p, normal);
            if (Double.isNaN(first)) {
                first = at;
            } else if (pitch > 0 && Math.abs(at - first - Math.rint((at - first) / pitch) * pitch) > tol) {
                return false;
            }
        }
        return true;
    }

    /** 整数個でないずれの向きと量（画素）。 */
    private static String offsetText(double right, double down) {
        List<String> parts = new ArrayList<>();
        if (Math.abs(right) >= 0.005) parts.add(String.format("%sへ %.2f 画素", right > 0 ? "右" : "左", Math.abs(right)));
        if (Math.abs(down) >= 0.005) parts.add(String.format("%sへ %.2f 画素", down > 0 ? "下" : "上", Math.abs(down)));
        return String.join("・", parts);
    }

    private static boolean painted(ByteProcessor bp) {
        for (byte v : (byte[]) bp.getPixels()) {
            if (v != 0) return true;
        }
        return false;
    }

    /** ImageProcessor を w×h に（必要なら nearest 補間）合わせ、値 ≥ 0.5 を label に二値化した ByteProcessor。 */
    private static ByteProcessor binarize(ImageProcessor ip, int w, int h, int label) {
        ImageProcessor src = ip;
        if (ip.getWidth() != w || ip.getHeight() != h) {
            src = ip.duplicate();
            src.setInterpolationMethod(ImageProcessor.NONE);
            src = src.resize(w, h); // nearest（ラベルマスクのため）
        }
        int v = Math.max(1, Math.min(255, label));
        ByteProcessor bp = new ByteProcessor(w, h);
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                bp.set(x, y, src.getf(x, y) >= 0.5f ? v : 0);
            }
        }
        return bp;
    }

    private static ByteProcessor emptyMask(int w, int h) {
        return new ByteProcessor(w, h);
    }

    /** IOP(6) → 面法線（row×col）。無効なら null。 */
    static double[] normalOf(double[] iop) {
        if (iop == null || iop.length != 6) return null;
        double[] r = {iop[0], iop[1], iop[2]};
        double[] c = {iop[3], iop[4], iop[5]};
        double[] n = {r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]};
        double len = Math.sqrt(dot(n, n));
        if (len < 1e-9) return null;
        return new double[]{n[0] / len, n[1] / len, n[2] / len};
    }

    private static double dot(double[] a, double[] b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }

    private static boolean hasAllIpp(Map<Integer, double[]> ippByZ, int nZ) {
        if (ippByZ == null) return false;
        for (int z = 0; z < nZ; z++) {
            double[] p = ippByZ.get(z);
            if (p == null || p.length != 3) return false;
        }
        return true;
    }

    private static boolean anyIpp(double[][] ipp) {
        if (ipp == null) return false;
        for (double[] p : ipp) if (p != null && p.length == 3) return true;
        return false;
    }

    /** 全面マスク（各スライス label で塗りつぶした ByteProcessor）。 */
    private static ImagePlus fullFaceMask(int w, int h, int nZ, int label) {
        int v = Math.max(1, Math.min(255, label));
        ImageStack st = new ImageStack(w, h);
        for (int z = 0; z < nZ; z++) {
            ByteProcessor bp = new ByteProcessor(w, h);
            bp.setValue(v);
            bp.fill();
            st.addSlice(bp);
        }
        return new ImagePlus("texture-fullmask", st);
    }

    private static int parseLabel(TextureSeriesRequest req) {
        if (req.settings() != null) {
            String v = req.settings().get("MASK_LABEL_INT");
            if (v != null && !v.isBlank()) {
                try {
                    return (int) Math.round(Double.parseDouble(v.trim()));
                } catch (NumberFormatException ignore) {
                    // fall through
                }
            }
        }
        return 1;
    }

    /** 読み込んだ 1 枚。{@code lossy} は非可逆圧縮の画像（転送構文か LossyImageCompression=01）。 */
    record Loaded(ImageProcessor ip, Calibration cal, boolean lossy) {}

    /**
     * SOP（＋モザイクフレーム）から ImageProcessor を得る。ImageJ の Opener はヘッドレス backend では
     * DICOM を開けないことがあるため、<b>dcm4che でデータセットを読んで画素を直接デコード</b>する。
     * Rescale を適用してモダリティ値（HU/SUV 等）の FloatProcessor を返す。
     */
    private Loaded openBySop(String sop, int frame) throws IOException {
        if (sop == null) return null;
        if (frame >= 0) {
            byte[] dicom = storage.frameDicom(sop, frame);
            if (dicom == null) {
                Path path = storage.resolveInstanceFile(sop);
                String ts = path == null ? null : transferSyntaxOf(path);
                if (ts != null && !PixelCodec.isUncompressed(ts)) {
                    // フレームの切り出しはビューアと共通で、圧縮のままでは切り出せない
                    throw new IllegalArgumentException("圧縮されたマルチフレーム画像には未対応です（転送構文 "
                            + UID.nameOf(ts) + "）。sop=" + sop);
                }
                return null;
            }
            Attributes ds;
            try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(dicom))) {
                in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
                ds = in.readDataset();
            }
            return processorFrom(ds, sop, ds.getBytes(Tag.PixelData), isLossy(ds, null));
        }
        Path path = storage.resolveInstanceFile(sop);
        if (path == null) return null;
        return readSlice(path, sop, codec);
    }

    /**
     * 1 枚 1 ファイルの画像を読む。圧縮（カプセル化）なら {@link PixelCodec} で伸長してから、
     * 非圧縮と同じ変換（BitsStored・符号・Rescale）に通す。
     */
    static Loaded readSlice(Path path, String sop, PixelCodec codec) throws IOException {
        Attributes ds;
        String ts;
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
            ds = in.readDataset();
            ts = in.getTransferSyntax();
        }
        if (PixelCodec.isUncompressed(ts)) {
            return processorFrom(ds, sop, ds.getBytes(Tag.PixelData), isLossy(ds, ts));
        }
        requireGrayscale(ds, sop);
        if (!codec.available()) {
            throw new IllegalArgumentException("圧縮画像の伸長に必要な部品がありません（" + codec.unavailableReason()
                    + "）。転送構文 " + UID.nameOf(ts));
        }
        // 伸長は PixelData が元ファイルへの参照（BulkData）であることを要求する（PixelCodec.decompress）
        Attributes ref;
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.URI);
            ref = in.readDataset();
        }
        byte[] px = codec.decompress(ref, ts);
        if (px == null) {
            throw new IllegalArgumentException("圧縮画像を伸長できませんでした（転送構文 " + UID.nameOf(ts)
                    + "）。sop=" + sop + "。backend ログを確認してください");
        }
        return processorFrom(ref, sop, px, isLossy(ds, ts));
    }

    static boolean isLossy(Attributes ds, String ts) {
        return (ts != null && LOSSY_TRANSFER_SYNTAXES.contains(ts))
                || "01".equals(ds.getString(Tag.LossyImageCompression));
    }

    private static String transferSyntaxOf(Path path) {
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.readFileMetaInformation(); // 読む前の getTransferSyntax() は推定値（Explicit VR LE）
            return in.getTransferSyntax();
        } catch (IOException e) {
            return null;
        }
    }

    private static void requireGrayscale(Attributes ds, String sop) {
        int spp = ds.getInt(Tag.SamplesPerPixel, 1);
        if (spp != 1) {
            throw new IllegalArgumentException("カラー画像（SamplesPerPixel=" + spp
                    + "）はテクスチャ解析の対象外です。sop=" + sop);
        }
    }

    /**
     * 旧版が書いたマップ・フィルタ済みシリーズ（Secondary Capture・ImageType の 3 つ目が TEXTURE か LOG）は、
     * 画素が 0〜65535 なのに BitsStored=15・HighBit=15 と宣言している。BitsStored で値を切る読み方では
     * 32768 以上の画素が化けるので、黙って計算せず断る。表示は変えない。
     */
    static void requireNotMisdeclaredMap(Attributes ds, String sop) {
        if (com.vis.graphynext.dicom.LegacyMapDeclaration.matches(ds)) {
            throw new IllegalArgumentException("旧版で作られた、画素の宣言が誤っているシリーズです（BitsStored=15・HighBit=15 だが、"
                    + "画素は 16 bit 全域を使っています。32768 以上の画素が誤って読まれます）。作り直してください。sop=" + sop);
        }
    }

    /** 値の変換が表（Modality LUT Sequence）の画像は、表を当てずに計算すると値が画面と違うので断る。 */
    static void requireNoModalityLut(Attributes ds, String sop) {
        if (com.vis.graphynext.dicom.ModalityLutImage.usesTable(ds)) {
            throw new IllegalArgumentException("値の変換が表（Modality LUT Sequence）で書かれた画像は、解析の対象外です。sop=" + sop);
        }
    }

    /** dcm4che データセットと（伸長済みの）画素 → モダリティ値(Rescale 適用)の FloatProcessor。 */
    static Loaded processorFrom(Attributes ds, String sop, byte[] px, boolean lossy) {
        int rows = ds.getInt(Tag.Rows, 0);
        int cols = ds.getInt(Tag.Columns, 0);
        if (rows <= 0 || cols <= 0) {
            log.warn("[texture] no Rows/Columns for {}", sop);
            return null;
        }
        requireGrayscale(ds, sop);
        requireNotMisdeclaredMap(ds, sop);
        requireNoModalityLut(ds, sop);
        if (ParametricMapFrameExpander.hasFloatPixels(ds)) {
            // Parametric Map から切り出した float のフレーム（値は実際の量）。NaN は呼び出し側で断る
            float[] v = ParametricMapFrameExpander.frameValues(ds, 0);
            if (v == null) {
                return null;
            }
            // 無限大は「値なし」として NaN に直す（NIfTI の取り込み・融合の計算と同じ決め）。以降の判定は NaN だけを見る
            for (int i = 0; i < v.length; i++) {
                if (Float.isInfinite(v[i])) {
                    v[i] = Float.NaN;
                }
            }
            return new Loaded(new FloatProcessor(cols, rows, v, null), null, lossy);
        }
        int ba = ds.getInt(Tag.BitsAllocated, 16);
        int bs = ds.getInt(Tag.BitsStored, ba);
        int pr = ds.getInt(Tag.PixelRepresentation, 0);
        double slope = ds.getDouble(Tag.RescaleSlope, 1.0);
        double intercept = ds.getDouble(Tag.RescaleIntercept, 0.0);
        if (px == null) {
            log.warn("[texture] PixelData missing for {}", sop);
            return null;
        }
        int n = rows * cols;
        float[] f = new float[n];
        if (ba != 8 && ba != 16) {
            log.warn("[texture] unsupported BitsAllocated={} for {}", ba, sop);
            return null;
        }
        int bytes = ba / 8;
        if (px.length < n * bytes) {
            log.warn("[texture] PixelData too short ({}<{}) for {}", px.length, n * bytes, sop);
            return null;
        }
        int bits = Math.min(bs, ba);
        int mask = (1 << bits) - 1;
        int signBit = 1 << (bits - 1);
        int span = 1 << bits;
        for (int i = 0; i < n; i++) {
            int cell = bytes == 1 ? px[i] & 0xFF : (px[2 * i] & 0xFF) | ((px[2 * i + 1] & 0xFF) << 8);
            int v = cell & mask;
            if (pr == 1 && (v & signBit) != 0) v -= span; // 符号付き 2 の補数（BitsStored 準拠）
            f[i] = (float) (v * slope + intercept);
        }
        // 値は既にモダリティ値（HU/SUV 等）。Calibration は identity 扱い（radiomicsj は画素値で離散化）。
        FloatProcessor fp = new FloatProcessor(cols, rows, f, null);
        return new Loaded(fp, null, lossy);
    }

    private static long countNaN(ImageProcessor ip) {
        if (!(ip instanceof FloatProcessor fp)) return 0;
        long n = 0;
        for (float v : (float[]) fp.getPixels()) {
            if (Float.isNaN(v)) n++;
        }
        return n;
    }

    private static int oddUp(int n) {
        return (n % 2 == 0) ? n + 1 : n;
    }

    /** C/T インデックスを [0, dim) にクランプ（dim<=0 は 0）。 */
    private static int clampDim(int v, int dim) {
        int d = Math.max(1, dim);
        if (v < 0) return 0;
        return v >= d ? d - 1 : v;
    }

    private static int clamp(int v, int lo, int hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    private static double clamp01(double v) {
        return v < 0 ? 0 : (v > 1 ? 1 : v);
    }
}
