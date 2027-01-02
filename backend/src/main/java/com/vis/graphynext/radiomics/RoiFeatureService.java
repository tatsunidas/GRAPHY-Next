/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.settings.SettingsService;
import ij.ImagePlus;
import ij.measure.ResultsTable;
import io.github.tatsunidas.radiomics.main.RadiomicsJ;
import io.github.tatsunidas.radiomics.main.SettingParams;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CancellationException;
import java.util.function.BooleanSupplier;
import java.util.Properties;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * ROI 特徴量表 — RadiomicsJ の一括抽出（{@code extractAll}）を ROI 全体に 1 回かけ、1 ROI = 1 行の表を返す。
 *
 * <p>数値の定義は RadiomicsJ に一本化する。設定は RadiomicsJ の設定キーをそのまま受け取り、Next の
 * テクスチャ設定（マップ用）とは混ぜない。だから同じ設定ファイルを RadiomicsJ の CLI・ImageJ に
 * 渡せば同じ値になる。入力の組み立て（シリーズ→画像、SEG マスクの整列、校正）はマップ・GLAM 解析と
 * 同じ {@link RadiomicsMapEngine#load} を使う。
 *
 * <p>RadiomicsJ の設定は static なので、抽出は {@link RadiomicsLock} の中で行い、終わったら既定へ戻す。
 * 抽出には進み具合も取り消しの口も無い。
 *
 * <p>結果は {@link MapCheckpointStore} に置き、同じ入力（画素・校正・設定・版）の再要求に返す。
 */
@Service
public class RoiFeatureService {

    private static final Logger log = LoggerFactory.getLogger(RoiFeatureService.class);

    /** 患者名・ID・生年月日を DICOM から書く族。常に切る（版と設定の記録は Next が付ける）。 */
    static final String OPERATIONAL_INFO_KEY = SettingParams.BOOL_enableOperationalInfo.name();
    static final String USE_GPU_KEY = SettingParams.BOOL_USE_GPU.name();
    static final String LABEL_KEY = SettingParams.INT_label.name();
    static final String FORCE_2D_KEY = SettingParams.BOOL_force2D.name();
    static final String GLAM_KEY = SettingParams.BOOL_enableGLAM.name();
    /** ROI の大きさの列が Diagnostics から来るので、常に入れる。 */
    static final String DIAGNOSTICS_KEY = SettingParams.BOOL_enableDiagnostics.name();
    /** 環境設定 ▸ テクスチャの「小さい ROI の警告（ボクセル数）」。空なら警告しない。 */
    static final String SMALL_ROI_SETTING = "texture.SmallRoiWarnVoxels";
    /** 同じく 2D（最大断面・スライス別の画素数）。3D と「小さい」の意味が違うので別の設定。 */
    static final String SMALL_ROI_SETTING_2D = "texture.SmallRoiWarnPixels2D";
    // 2: 位置を、取り直した格子の位置・固定の患者軸の向きで出すようにし、幾何（IOP・位置）をキャッシュの鍵に入れた
    static final String SECTION_ENGINE_VERSION = "roi-features-2d-section-2";
    static final String SLICES_ENGINE_VERSION = "roi-features-2d-slices-2";
    private static final String WEIGHT_COLUMN = "Diagnostics_DiagnosticsResegmentedROIIntMaskVoxelCount";

    private static final String DIAG = RoiFeatureDefinitions.DIAGNOSTICS + "_";

    private static final Set<String> KNOWN_KEYS =
            Stream.of(SettingParams.values()).map(Enum::name).collect(Collectors.toUnmodifiableSet());

    /** 計算の段階。抽出の中の進み具合は取れない。 */
    public enum Phase { LOADING, EXTRACTING }

    /** 抽出そのもの（試験で呼び出しを数えるために差し替えられる）。 */
    @FunctionalInterface
    interface Extractor {
        ResultsTable extract(RadiomicsJ radiomics, ImagePlus image, ImagePlus mask, int label) throws Exception;
    }

    private final RadiomicsMapEngine engine;
    private final MapCheckpointStore cache;
    private final RadiomicsMode mode;
    private final ObjectMapper json;
    private final Extractor extractor;
    private final String graphyVersion;
    private final Supplier<String> smallRoiSetting;
    private final Supplier<String> smallRoiSetting2d;

    @Autowired
    public RoiFeatureService(RadiomicsMapEngine engine, MapCheckpointStore cache, RadiomicsMode mode,
                             ObjectMapper json, @Value("${graphy.version:dev}") String graphyVersion,
                             SettingsService settingsService) {
        this(engine, cache, mode, json, (rj, img, mask, label) -> rj.extractAll(img, mask, label), graphyVersion,
                () -> settingsService.getAll().get(SMALL_ROI_SETTING),
                () -> settingsService.getAll().get(SMALL_ROI_SETTING_2D));
    }

    RoiFeatureService(RadiomicsMapEngine engine, MapCheckpointStore cache, RadiomicsMode mode,
                      ObjectMapper json, Extractor extractor, String graphyVersion, Supplier<String> smallRoiSetting) {
        this(engine, cache, mode, json, extractor, graphyVersion, smallRoiSetting, () -> null);
    }

    RoiFeatureService(RadiomicsMapEngine engine, MapCheckpointStore cache, RadiomicsMode mode,
                      ObjectMapper json, Extractor extractor, String graphyVersion, Supplier<String> smallRoiSetting,
                      Supplier<String> smallRoiSetting2d) {
        this.smallRoiSetting2d = smallRoiSetting2d;
        this.engine = engine;
        this.cache = cache;
        this.mode = mode;
        this.json = json;
        this.extractor = extractor;
        this.graphyVersion = graphyVersion;
        this.smallRoiSetting = smallRoiSetting;
    }

    /** 投入の前に通す検査（web モード・必須項目・設定キー）。通らなければ例外。 */
    void check(RoiFeatureRequest req) {
        mode.require("Radiomics 特徴量");
        if (req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()
                || req.sourceSeriesUid() == null || req.sourceSeriesUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid / sourceSeriesUid は必須です");
        }
        if (req.maskSeriesUid() == null || req.maskSeriesUid().isBlank()) {
            // マスクが無いと RadiomicsJ は全面を ROI にする。画像の外形を測ることになるので断る。
            throw new IllegalArgumentException("Radiomics 特徴量には ROI マスクシリーズが必要です。");
        }
        effectiveSettings(req.settings(), labelOf(req.settings()));
        if (!RoiFeatureRequest.CALIBRATIONS.contains(req.calibrationOrAuto())) {
            throw new IllegalArgumentException("calibration は auto・none・bw・sul-james・sul-janma・bsa のどれかです: "
                    + req.calibration());
        }
        smallRoiThreshold(req);
        smallRoiThreshold2d(req);
        if (req.planes() != null && !req.planes().isBlank()
                && !RoiFeatureRequest.PLANES.contains(req.planes().trim().toUpperCase(java.util.Locale.ROOT))) {
            throw new IllegalArgumentException("断面（planes）は ACQUISITION・ALL のどちらかです: " + req.planes());
        }
    }

    /** 環境設定の基準値。空・未設定なら null。整数でない・1 未満なら例外（黙って警告を止めない）。 */
    Integer smallRoiThreshold() {
        return threshold(smallRoiSetting, "小さい ROI の警告（ボクセル数）");
    }

    /** 要求の基準値があればそれ（1 以上）、無ければ環境設定の値。 */
    Integer smallRoiThreshold(RoiFeatureRequest req) {
        Integer own = req.smallRoiWarnVoxels();
        if (own == null) {
            return smallRoiThreshold();
        }
        if (own < 1) {
            throw new IllegalArgumentException("要求の「小さい ROI の警告（ボクセル数）」は 1 以上の整数にしてください: " + own);
        }
        return own;
    }

    /** 2D の基準値（画素数）。要求の値があればそれ（1 以上）、無ければ環境設定の値。 */
    Integer smallRoiThreshold2d(RoiFeatureRequest req) {
        Integer own = req.smallRoiWarnPixels();
        if (own == null) {
            return threshold(smallRoiSetting2d, "小さい ROI の警告（画素数、2D）");
        }
        if (own < 1) {
            throw new IllegalArgumentException("要求の「小さい ROI の警告（画素数、2D）」は 1 以上の整数にしてください: " + own);
        }
        return own;
    }

    private static Integer threshold(Supplier<String> setting, String label) {
        String v = setting.get();
        if (v == null || v.isBlank()) {
            return null;
        }
        try {
            int n = Integer.parseInt(v.trim());
            if (n >= 1) {
                return n;
            }
        } catch (NumberFormatException ignored) {
            // 下の例外にまとめる
        }
        throw new IllegalArgumentException(
                "環境設定の「" + label + "」は 1 以上の整数か空欄にしてください: " + v);
    }

    /** 行（Diagnostics）から ROI の大きさを読み、今の基準値で判定する。 */
    static RoiFeatureResult.RoiSize roiSizeOf(List<RoiFeatureResult.Row> rows, Integer threshold) {
        Map<String, Double> diag = new HashMap<>();
        for (RoiFeatureResult.Row r : rows) {
            if (r.column().startsWith(DIAG)) {
                diag.put(r.column().substring(DIAG.length()), r.value());
            }
        }
        Long initial = count(diag.get("DiagnosticsInitialROIIntMaskVoxelCount"));
        Long intensity = count(diag.get("DiagnosticsResegmentedROIIntMaskVoxelCount"));
        // 形態マスクは再セグメントしない（RadiomicsJ も形態特徴にはリサンプリング後のマスクを使う）ので、
        // リサンプリング後の形態マスクの数を読む。
        Long morph = count(diag.get("DiagnosticsInterpolatedROIMorphMaskVoxelCount"));
        Double dx = diag.get("DiagnosticsInterpolatedImageVoxelDimensionX");
        Double dy = diag.get("DiagnosticsInterpolatedImageVoxelDimensionY");
        Double dz = diag.get("DiagnosticsInterpolatedImageVoxelDimensionZ");
        Double volume = morph == null || dx == null || dy == null || dz == null ? null : morph * dx * dy * dz;
        Boolean small = threshold == null || intensity == null ? null : intensity < threshold;
        return new RoiFeatureResult.RoiSize(initial, intensity, morph, volume, threshold, small);
    }

    private static Long count(Double v) {
        return v == null ? null : Math.round(v);
    }

    /**
     * RadiomicsJ に渡す設定（上書きを済ませたもの）。キーは RadiomicsJ の名前だけ受け付ける —
     * 打ち間違いが黙って既定値になるのを防ぐ。
     */
    static Map<String, String> effectiveSettings(Map<String, String> requested, int label) {
        Map<String, String> out = new TreeMap<>();
        if (requested != null) {
            List<String> unknown = new ArrayList<>();
            for (Map.Entry<String, String> e : requested.entrySet()) {
                if (!KNOWN_KEYS.contains(e.getKey())) {
                    unknown.add(e.getKey());
                } else if (e.getValue() != null) {
                    out.put(e.getKey(), e.getValue().trim());
                }
            }
            if (!unknown.isEmpty()) {
                throw new IllegalArgumentException("RadiomicsJ の設定にないキーです: " + String.join(", ", unknown));
            }
        }
        if (isTrue(out.get(FORCE_2D_KEY))) {
            throw new IllegalArgumentException(
                    "BOOL_force2D は指定できません。2D は「計算の単位」（roiModes: MAX_SECTION_2D・SLICES_2D）で選びます。");
        }
        // 本体の抽出は既定で CPU（RadiomicsJ 2.5.2 までと同じ計算経路。値と再現性を変えない）。要求が明示すれば尊重する。
        out.putIfAbsent(USE_GPU_KEY, "0");
        out.put(OPERATIONAL_INFO_KEY, "0");
        out.put(DIAGNOSTICS_KEY, "1");
        out.put(LABEL_KEY, Integer.toString(label));
        return out;
    }

    /** 進み具合の受け口（スライス別 2D の n / N）。 */
    @FunctionalInterface
    public interface Progress {
        void slice(int done, int total);
    }

    public RoiFeatureResult compute(RoiFeatureRequest req, java.util.function.Consumer<Phase> phase)
            throws IOException {
        return compute(req, phase, (done, total) -> { }, () -> false);
    }

    /**
     * 3D（ROI 全体で一括抽出 1 回）に、選ばれた 2D の単位を足して返す。3D の結果・キャッシュは単位に関わらず同じ。
     */
    public RoiFeatureResult compute(RoiFeatureRequest req, java.util.function.Consumer<Phase> phase,
                                    Progress progress, BooleanSupplier cancelled) throws IOException {
        return compute(req, phase, progress, cancelled, (done, total, rMm) -> { });
    }

    /** 進み具合の受け口（空間スケールの i / N と、今のスケールの r）。 */
    @FunctionalInterface
    public interface ScaleProgress {
        void scale(int done, int total, double scaleMm);
    }

    /**
     * 空間スケール（{@code scalesMm}）を指定したときは、スケールごとに独立した抽出を回して並べる。
     * 取り消しは「今のスケールを最後まで計算し（キャッシュに入る）、残りは始めない」。
     */
    public RoiFeatureResult compute(RoiFeatureRequest req, java.util.function.Consumer<Phase> phase,
                                    Progress progress, BooleanSupplier cancelled, ScaleProgress scaleProgress)
            throws IOException {
        check(req);
        int label = labelOf(req.settings());
        Map<String, String> settings = effectiveSettings(req.settings(), label);

        FilterScale.Conversion conversion = FilterScale.parse(req.scaleConversion());
        FilterScale.Notation notation = FilterScale.parseNotation(req.scaleNotation());
        List<ScaleInput> inputs = req.hasScales() ? scaleInputs(req) : null;
        if (inputs != null) {
            if (settings.containsKey("DOUBLEARRAY_logSigmaMm")) {
                throw new IllegalArgumentException(
                        "スケール（scales）と σ（DOUBLEARRAY_logSigmaMm）は同時に指定できません。どちらか一方にしてください。");
            }
            // 不正な値・係数は、体積を読む前に断る（幅は画素間隔が要るので、ここでは正の数かだけ見る）
            for (ScaleInput in : inputs) {
                double r = notation == FilterScale.Notation.WIDTH_PX
                        ? FilterScale.radiusMmFromWidthPx(in.value(), 1.0) : in.value();
                FilterScale.sigmaMm(r, 3, conversion, req.scaleCoefficient());
                FilterScale.sigmaMm(r, 2, conversion, req.scaleCoefficient());
            }
        }

        phase.accept(Phase.LOADING);
        // Next のテクスチャ設定は渡さない（Next 側のリサンプリングを掛けない。RadiomicsJ の設定に一本化）。
        // PET の校正（SUV）。読み込みで画素値に掛けるので、離散化・範囲・特徴量はすべて校正後の値に対して働く。
        Map<String, String> loadSettings = new HashMap<>();
        loadSettings.put(RadiomicsMapEngine.CALIBRATION_SETTING, req.calibrationOrAuto());
        // NaN を含むシリーズも読み、入力としてよいかはこのあと assessNan が決める（ROI の内側にあれば断る）
        loadSettings.put(RadiomicsMapEngine.ALLOW_NAN_SETTING, "1");
        RadiomicsMapEngine.LoadedVolume vol = engine.load(req.studyInstanceUid(), req.sourceSeriesUid(),
                req.channel(), req.timePoint(), req.maskSeriesUid(), req.maskChannel(), label, loadSettings, true);

        // 値の種類（離散の校正値・連続の校正値・任意単位）で IVH のモードと補間後の丸めを決める。要求ごとの設定に足す
        // （RadiomicsJ の static には書かない。キャッシュの鍵・2D・スケールごとの設定・設定の SHA に同じ値が乗る）。
        settings = applyValueKind(settings, kindOf(req, vol));
        NanReach.RoiNan nan = assessNan(req, vol, label, settings, inputs != null);

        if (inputs == null) {
            return computeUnits(req, vol, label, settings, settings, phase, progress, cancelled, nan);
        }
        List<ResolvedScale> scales = resolveScales(inputs, notation, vol);
        List<RoiFeatureResult.ScaleEntry> entries = new ArrayList<>();
        for (int i = 0; i < scales.size(); i++) {
            if (cancelled.getAsBoolean()) {
                throw new java.util.concurrent.CancellationException("スケールの境界で取り消しました");
            }
            ResolvedScale sc = scales.get(i);
            double r = sc.radiusMm();
            scaleProgress.scale(i, scales.size(), r);
            Double s3 = FilterScale.sigmaMm(r, 3, conversion, req.scaleCoefficient());
            Double s2 = FilterScale.sigmaMm(r, 2, conversion, req.scaleCoefficient());
            RoiFeatureResult res = computeUnits(req, vol, label, withSigma(settings, s3), withSigma(settings, s2),
                    phase, progress, cancelled, nan);
            entries.add(new RoiFeatureResult.ScaleEntry(r, s3, s2, conversion.name(), req.scaleCoefficient(),
                    notation == FilterScale.Notation.WIDTH_PX ? "width_px" : "radius_mm", sc.input().value(),
                    sc.pixelSpacingMm(), sc.input().label(), res));
        }
        scaleProgress.scale(scales.size(), scales.size(), scales.get(scales.size() - 1).radiusMm());
        // 先頭のスケールの結果をトップレベルに置く（スケールを知らない呼び手はそれを読む）
        return entries.get(0).result().withScales(entries);
    }

    /** 値なし（NaN）が ROI の外にある画像を入力にした（ROI の内側には無い）。 */
    public static final String FLAG_NAN_OUTSIDE_ROI = "NAN_OUTSIDE_ROI";

    /** NaN が局所強度の近傍（球半径 {@link NanReach#LOCAL_PEAK_RADIUS_MM}）に届くので、LocalIntensityPeak・GlobalIntensityPeak を空欄にした。 */
    public static final String FLAG_NAN_LOCAL_PEAK_UNDEFINED = "NAN_LOCAL_PEAK_UNDEFINED";

    /** 空欄にした列に付ける注記の符号（{@link RoiFeatureDefinitions} の NOTE_*）。 */
    static final String NOTE_NAN_NEIGHBOUR = "NAN_NEIGHBOUR";

    /** 近傍の NaN で値が決まらない 2 列。 */
    private static final java.util.Set<String> LOCAL_PEAK_COLUMNS =
            java.util.Set.of("LocalIntensity_LocalIntensityPeak", "LocalIntensity_GlobalIntensityPeak");

    /**
     * 値なし（NaN）を含む画像を入力にしてよいか決める（断るときは例外）。
     * ROI の内側の NaN は全族の値を変えるので断る。外側だけなら、ROI 特徴量は局所強度の 2 列を除いて NaN の有無に依らない
     * （実測: {@link NanReach}）。ただし補間・フィルタ・再スライスは NaN を ROI の中へ広げるので、それらを伴う指定は断る。
     */
    static NanReach.RoiNan assessNan(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol, int label,
                                     Map<String, String> settings, boolean scales) {
        float[][] img = NanReach.slicesOf(vol.image(), vol.slices());
        if (NanReach.countNaN(img) == 0) {
            return NanReach.RoiNan.NONE;
        }
        boolean[][] roi = labelInside(vol, label);
        ij.measure.Calibration c = vol.calibration();
        NanReach.RoiNan st = NanReach.assessForRoi(img, roi, vol.width(), vol.height(),
                c.pixelWidth > 0 ? c.pixelWidth : 1, c.pixelHeight > 0 ? c.pixelHeight : 1,
                c.pixelDepth > 0 ? c.pixelDepth : 1);
        String hint = "ROI の外が値なしのマップ（テクスチャマップなど）を入力にした可能性があります。";
        if (st == NanReach.RoiNan.INSIDE) {
            throw new IllegalArgumentException("値の無い画素（NaN・無限大）が ROI の内側にあるため、特徴量を計算できません"
                    + "（全族の値が変わります）。" + hint + "ROI を値のある範囲に絞るか、元の画像を入力にしてください。");
        }
        String spread = null;
        String resample = settings.get("DOUBLEARRAY_resamplingFactorXYZ");
        String sigma = settings.get("DOUBLEARRAY_logSigmaMm");
        if (resample != null && !resample.isBlank()) spread = "リサンプリング";
        else if ((sigma != null && !sigma.isBlank()) || scales) spread = "LoG フィルタ（スケール）";
        else if (vol.rectified()) spread = "取り直した格子（不等間隔・チルトのシリーズ）";
        else if (req.has(RoiFeatureRequest.RoiMode.MAX_SECTION_2D) || req.has(RoiFeatureRequest.RoiMode.SLICES_2D)
                || req.allPlanes()) spread = "2D の単位・全断面";
        if (spread != null) {
            throw new IllegalArgumentException("値の無い画素（NaN・無限大）を含む画像は、" + spread
                    + "を伴う計算に使えません（NaN が ROI の中へ広がります）。" + hint
                    + "元の画像を入力にするか、3D の単位だけ・補間とフィルタなしで計算してください。");
        }
        return st;
    }

    /** ラベルの ROI の内（マスク画素値 &gt;= ラベル）。 */
    private static boolean[][] labelInside(RadiomicsMapEngine.LoadedVolume vol, int label) {
        int hit = Math.max(1, label);
        boolean[][] in = new boolean[vol.slices()][vol.width() * vol.height()];
        for (int z = 0; z < vol.slices(); z++) {
            ij.process.ImageProcessor ip = vol.mask().getStack().getProcessor(z + 1);
            for (int y = 0; y < vol.height(); y++) {
                for (int x = 0; x < vol.width(); x++) {
                    in[z][y * vol.width() + x] = ip.getf(x, y) >= hit;
                }
            }
        }
        return in;
    }

    /** 局所強度の 2 列を空欄（null）にし、理由の注記を付ける。ほかの列は触らない。 */
    static List<RoiFeatureResult.Row> withoutLocalPeaks(List<RoiFeatureResult.Row> rows) {
        List<RoiFeatureResult.Row> out = new ArrayList<>(rows.size());
        for (RoiFeatureResult.Row r : rows) {
            if (LOCAL_PEAK_COLUMNS.contains(r.column())) {
                List<String> notes = new ArrayList<>(r.notes());
                notes.add(NOTE_NAN_NEIGHBOUR);
                out.add(new RoiFeatureResult.Row(r.column(), r.family(), r.feature(), r.ibsi(), null, List.copyOf(notes)));
            } else {
                out.add(r);
            }
        }
        return out;
    }

    /** 画素間隔（PixelSpacing）が DICOM に無く、面内が pixel のまま読み込まれた。 */
    public static final String FLAG_UNCALIBRATED_SPACING = "UNCALIBRATED_SPACING";

    /** 欠損・不等間隔・チルトのシリーズを、直交・等間隔の格子に取り直して計算した（2D の位置は取り直した格子の位置）。 */
    public static final String FLAG_RECTIFIED_GRID = "RECTIFIED_GRID";

    /** 面内の画素間隔があるか。無い画像のリサンプリングの目標値は pixel として読まれ、体積は mm³ にならない。 */
    static boolean spacingCalibrated(RadiomicsMapEngine.LoadedVolume vol) {
        return vol.pixelSpacingRow() > 0 && vol.pixelSpacingCol() > 0;
    }

    /** 読み込みが付ける記録の旗（値の種類とは別）。 */
    static List<String> loadFlagsOf(RadiomicsMapEngine.LoadedVolume vol) {
        List<String> flags = new ArrayList<>();
        if (!spacingCalibrated(vol)) {
            flags.add(FLAG_UNCALIBRATED_SPACING);
        }
        if (vol.rectified()) {
            flags.add(FLAG_RECTIFIED_GRID);
        }
        return List.copyOf(flags);
    }

    /**
     * 2D の結果の鍵に入れる、幾何の指紋（IOP・計算格子の各スライスの位置・間隔）。画素が同じでも位置が違えば別の鍵にする
     * （古い位置を返さない）。
     */
    static String geometryKey(RadiomicsMapEngine.LoadedVolume vol) {
        StringBuilder b = new StringBuilder("iop=").append(java.util.Arrays.toString(vol.imageOrientationPatient()))
                .append(";rectified=").append(vol.rectified())
                .append(";spacing=").append(vol.pixelSpacingRow()).append(',').append(vol.pixelSpacingCol())
                .append(";pos=").append(java.util.Arrays.toString(vol.normalPositionsMm()));
        return b.toString();
    }

    /** 2D の断面（名前と傾き角）。IOP が不正なら null。 */
    private static ImagePlane planeOf(RadiomicsMapEngine.LoadedVolume vol) {
        return ImagePlane.of(vol.imageOrientationPatient());
    }

    private RoiFeatureResult.RoiSize sizeOf(List<RoiFeatureResult.Row> rows, Integer threshold,
                                            RadiomicsMapEngine.LoadedVolume vol) {
        RoiFeatureResult.RoiSize size = roiSizeOf(rows, threshold);
        return spacingCalibrated(vol) ? size : size.withoutVolume();
    }

    /** 要求の指定とヘッダから決めた値の種類。ヘッダだけから決まる（同じ要求・同じ画像なら何度呼んでも同じ）。 */
    static ValueKind kindOf(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol) {
        ValueCalibration vc = vol.valueCalibration();
        ValueKind k = ValueKind.decide(vc == null ? null : vc.facts(), vc, req.valueSpec());
        if (ValueKind.LEGACY.equals(k.kind()) || req.settings() == null) {
            return k;
        }
        for (String key : VALUE_KIND_KEYS) {
            String v = req.settings().get(key);
            if (v != null && !v.isBlank()) {
                List<String> flags = new ArrayList<>(k.flags());
                flags.add(ValueKind.FLAG_SETTING_EXPLICIT);
                return new ValueKind(k.kind(), k.basis(), List.copyOf(flags), k.ivhMode(), k.ivhBinWidth(), k.rounding());
            }
        }
        return k;
    }

    /** 値の種類が決める設定のキー。利用者が直接渡したときは、そちらを優先する。 */
    private static final List<String> VALUE_KIND_KEYS =
            List.of("INT_IVH_MODE", "DOUBLE_IVH_binWidth", "BOOL_interpolation_intensity_rounding");

    /** 値の種類の IVH・丸めの設定を足す。利用者が同じキーを渡していれば、それを残す。分類しない（従来）なら何もしない。 */
    static Map<String, String> applyValueKind(Map<String, String> settings, ValueKind kind) {
        if (ValueKind.LEGACY.equals(kind.kind())) {
            return settings;
        }
        Map<String, String> out = new TreeMap<>(settings);
        if (kind.ivhMode() != null) {
            out.putIfAbsent("INT_IVH_MODE", Integer.toString(kind.ivhMode()));
        }
        if (kind.ivhBinWidth() != null) {
            out.putIfAbsent("DOUBLE_IVH_binWidth", Double.toString(kind.ivhBinWidth()));
        }
        if (kind.rounding()) {
            out.putIfAbsent("BOOL_interpolation_intensity_rounding", "1");
        }
        return out;
    }

    /** 指定された 1 つの値と名札。 */
    private record ScaleInput(double value, String label) {}

    /** 半径 r（mm）に直したスケール。幅（画素）のときだけ画素間隔を持つ。 */
    private record ResolvedScale(ScaleInput input, double radiusMm, Double pixelSpacingMm) {}

    /** 値と名札を組にする。同じ値は先のものを残して 1 つにまとめる。名札の数が合わなければ断る。 */
    private static List<ScaleInput> scaleInputs(RoiFeatureRequest req) {
        List<Double> values = req.scales();
        List<String> labels = req.scaleLabels();
        boolean hasLabels = labels != null && !labels.isEmpty();
        if (hasLabels && labels.size() != values.size()) {
            throw new IllegalArgumentException(String.format(
                    "名札の数（%d）が値の数（%d）と合いません。名札は値と同じ数を入れるか、空にしてください。",
                    labels.size(), values.size()));
        }
        List<ScaleInput> out = new ArrayList<>();
        for (int i = 0; i < values.size(); i++) {
            Double v = values.get(i);
            if (v == null) {
                throw new IllegalArgumentException("スケールに空の値があります。");
            }
            if (out.stream().noneMatch(x -> x.value() == v)) {
                String label = hasLabels && labels.get(i) != null && !labels.get(i).isBlank() ? labels.get(i).trim() : null;
                out.add(new ScaleInput(v, label));
            }
        }
        return out;
    }

    /**
     * 書き方に応じて半径 r（mm）に直す。幅（画素）は読み込んだ画像の元の面内の画素間隔（リサンプリング前）を使い、
     * 縦横が違う画像は断る（1 つの幅に 2 つの長さができる）。換算後に同じ r になるものは 1 つにまとめる。
     */
    private static List<ResolvedScale> resolveScales(List<ScaleInput> inputs, FilterScale.Notation notation,
                                                     RadiomicsMapEngine.LoadedVolume vol) {
        Double spacing = null;
        if (notation == FilterScale.Notation.WIDTH_PX) {
            var c = vol.calibration();
            if (Math.abs(c.pixelWidth - c.pixelHeight) > 1e-3 * Math.max(c.pixelWidth, c.pixelHeight)) {
                throw new IllegalArgumentException(String.format(
                        "画素幅は縦横の間隔が同じ画像だけで使えます（この画像は %.3f × %.3f mm）。半径（mm）で指定してください。",
                        c.pixelWidth, c.pixelHeight));
            }
            spacing = c.pixelWidth;
        }
        List<ResolvedScale> out = new ArrayList<>();
        for (ScaleInput in : inputs) {
            double r = spacing == null ? in.value() : FilterScale.radiusMmFromWidthPx(in.value(), spacing);
            if (out.stream().noneMatch(x -> x.radiusMm() == r)) {
                out.add(new ResolvedScale(in, r, spacing));
            }
        }
        return out;
    }

    /** σ があれば LoG のキーを足した設定（σ が null＝フィルタなしは設定のまま）。 */
    private static Map<String, String> withSigma(Map<String, String> settings, Double sigmaMm) {
        if (sigmaMm == null) {
            return settings;
        }
        Map<String, String> out = new TreeMap<>(settings);
        out.put("DOUBLEARRAY_logSigmaMm", FilterScale.settingValue(sigmaMm));
        return out;
    }

    /**
     * 読み込み済みの体積で、3D（設定 {@code s3}）に選ばれた 2D の単位（設定 {@code s2}）を足して返す。
     * スケールなしでは {@code s3 == s2}。
     */
    private RoiFeatureResult computeUnits(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol, int label,
                                          Map<String, String> s3, Map<String, String> s2,
                                          java.util.function.Consumer<Phase> phase, Progress progress,
                                          BooleanSupplier cancelled, NanReach.RoiNan nan) throws IOException {
        // そろえ直しの記録は、計算でもキャッシュでもなく今の読み込みのもの
        return extractUnits(req, vol, label, s3, s2, phase, progress, cancelled, nan)
                .withMaskShifts(vol.maskShifts());
    }

    private RoiFeatureResult extractUnits(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol, int label,
                                          Map<String, String> s3, Map<String, String> s2,
                                          java.util.function.Consumer<Phase> phase, Progress progress,
                                          BooleanSupplier cancelled, NanReach.RoiNan nan) throws IOException {
        boolean with2d = req.has(RoiFeatureRequest.RoiMode.MAX_SECTION_2D)
                || req.has(RoiFeatureRequest.RoiMode.SLICES_2D);
        checkLogGrid(s3, vol, with2d);
        RoiFeatureResult whole = compute3d(req, vol, label, s3, phase, nan);
        if (!with2d) {
            return whole;
        }
        phase.accept(Phase.EXTRACTING);
        RoiFeatureResult.Section section = req.has(RoiFeatureRequest.RoiMode.MAX_SECTION_2D)
                ? computeSection(req, vol, label, s2) : null;
        RoiFeatureResult.Slices slices = req.has(RoiFeatureRequest.RoiMode.SLICES_2D)
                ? computeSlices(req, vol, label, s2, progress, cancelled) : null;
        ValueCalibration vc = vol.valueCalibration();
        ValueKind kind = kindOf(req, vol);
        // 2D の記録にも校正と値の種類を付ける（付けないと 2D の CSV で単位・種類の列が空になる）
        if (section != null && vc != null) {
            section = section.withRecord(section.record().withCalibration(vc, kind, loadFlagsOf(vol)));
        }
        if (slices != null && vc != null) {
            slices = slices.withRecord(slices.record().withCalibration(vc, kind, loadFlagsOf(vol)));
        }
        RoiFeatureResult result = whole.withModes(section, slices);
        if (!req.allPlanes()) {
            return result;
        }
        return result.withPlanes(computePlanes(req, vol, label, s2, progress, cancelled, vc, kind));
    }

    /** 2D 形状（Shape2D）を有効にしたが、3D の単位では計算しない（2D の単位を選んだときだけ計算される）。 */
    public static final String FLAG_SHAPE2D_NOT_IN_3D = "SHAPE2D_NOT_IN_3D";

    private static final String SHAPE2D_KEY = "BOOL_enableShape2D";

    /** 再スライスした断面の記録に付ける旗（取得面の 2D ではなく、LPS 座標で再スライスした体積で計算した）。 */
    public static final String FLAG_RESLICED_PLANE = "RESLICED_PLANE";

    private static final String[] PATIENT_PLANES = {ImagePlane.AXIAL, ImagePlane.SAGITTAL, ImagePlane.CORONAL};

    /**
     * 全断面: 取り直した体積を、患者の LPS 軸に揃えた 3 断面へ再スライスして、同じ 2D の計算（最大断面・スライス別）を行う。
     * 作れない断面（スライス 1 枚・位置不明・ROI が消えた など）は、理由を持つ結果にして、ほかの断面と 3D の結果は残す。
     */
    private List<RoiFeatureResult.PlaneResult> computePlanes(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol,
                                                              int label, Map<String, String> s2, Progress progress,
                                                              BooleanSupplier cancelled, ValueCalibration vc, ValueKind kind)
            throws IOException {
        double spacing = planeSpacing(s2, vol);
        double maskThreshold = maskThreshold(s2);
        List<String> flags = new ArrayList<>(loadFlagsOf(vol));
        flags.add(FLAG_RESLICED_PLANE);
        List<RoiFeatureResult.PlaneResult> out = new ArrayList<>();
        for (String plane : PATIENT_PLANES) {
            if (cancelled.getAsBoolean()) {
                throw new java.util.concurrent.CancellationException("断面の境界で取り消しました");
            }
            try {
                RadiomicsMapEngine.LoadedVolume pv = LpsResampler.reslice(vol, label, plane, spacing, maskThreshold);
                RoiFeatureResult.Section sec = req.has(RoiFeatureRequest.RoiMode.MAX_SECTION_2D)
                        ? computeSection(req, pv, label, s2) : null;
                RoiFeatureResult.Slices sl = req.has(RoiFeatureRequest.RoiMode.SLICES_2D)
                        ? computeSlices(req, pv, label, s2, progress, cancelled) : null;
                if (sec != null && vc != null) {
                    sec = sec.withRecord(sec.record().withCalibration(vc, kind, flags));
                }
                if (sl != null && vc != null) {
                    sl = sl.withRecord(sl.record().withCalibration(vc, kind, flags));
                }
                out.add(new RoiFeatureResult.PlaneResult(plane, spacing, sec, sl, null));
            } catch (IllegalArgumentException e) {
                log.warn("[roi-features] plane {} not computed: {}", plane, e.getMessage());
                out.add(new RoiFeatureResult.PlaneResult(plane, spacing, null, null, e.getMessage()));
            }
        }
        return out;
    }

    /**
     * 再スライスの間隔（mm、等方）: リサンプリングの設定（{@code DOUBLEARRAY_resamplingFactorXYZ} の先頭の正の値）、
     * 無ければ元の体積の最小の間隔。
     */
    static double planeSpacing(Map<String, String> settings, RadiomicsMapEngine.LoadedVolume vol) {
        String r = settings.get("DOUBLEARRAY_resamplingFactorXYZ");
        if (r != null && !r.isBlank()) {
            try {
                double v = Double.parseDouble(r.split(",")[0].trim());
                if (v > 0 && Double.isFinite(v)) {
                    return v;
                }
            } catch (NumberFormatException ignored) {
                // 読めない値は RadiomicsJ も既定に戻す。ここでも元の最小間隔にする
            }
        }
        double m = Double.MAX_VALUE;
        ij.measure.Calibration c = vol.calibration();
        for (double d : new double[] {c.pixelWidth, c.pixelHeight, c.pixelDepth}) {
            if (d > 0) {
                m = Math.min(m, d);
            }
        }
        if (m == Double.MAX_VALUE) {
            throw new IllegalArgumentException("画素間隔が不明なため、全断面の間隔を決められません。");
        }
        return m;
    }

    /** マスクの部分体積のしきい値（設定 {@code DOUBLE_Mask_PartialVolumeThareshold}。無ければ RadiomicsJ の既定 0.5）。 */
    static double maskThreshold(Map<String, String> settings) {
        String v = settings.get("DOUBLE_Mask_PartialVolumeThareshold");
        if (v != null && !v.isBlank()) {
            try {
                double d = Double.parseDouble(v.trim());
                if (d > 0 && d <= 1) {
                    return d;
                }
            } catch (NumberFormatException ignored) {
                // 既定
            }
        }
        return 0.5;
    }

    /**
     * LoG は画素ごとの値が間隔に依るので、等方でない格子は断る（RadiomicsJ も断るが、メッセージが英語で、
     * 3D と 2D の単位のどちらで落ちたかも分からない）。リサンプリングを指定していれば RadiomicsJ が等方にする。
     * 3D の単位は 3 軸、2D の単位は面内の 2 軸が揃っていること。
     */
    static void checkLogGrid(Map<String, String> settings, RadiomicsMapEngine.LoadedVolume vol, boolean with2d) {
        String sigma = settings.get("DOUBLEARRAY_logSigmaMm");
        String resample = settings.get("DOUBLEARRAY_resamplingFactorXYZ");
        if (sigma == null || sigma.isBlank() || (resample != null && !resample.isBlank())) {
            return;
        }
        // 3D の単位は常に計算するので、3 軸が揃っていること（これは 2D の単位の面内も含む）
        LogGrid.require(vol.calibration(), true);
    }

    private RoiFeatureResult compute3d(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol, int label,
                                       Map<String, String> requested, java.util.function.Consumer<Phase> phase,
                                       NanReach.RoiNan nan) throws IOException {
        Integer threshold = smallRoiThreshold(req);
        // 2D 形状は 1 枚の画像の特徴量で、多断面の体積では RadiomicsJ が黙って計算しない。3D の設定には渡さず、記録に残す
        List<String> flags3d = new ArrayList<>(loadFlagsOf(vol));
        if (nan == NanReach.RoiNan.OUTSIDE_FAR || nan == NanReach.RoiNan.OUTSIDE_NEAR) {
            flags3d.add(FLAG_NAN_OUTSIDE_ROI);
        }
        if (nan == NanReach.RoiNan.OUTSIDE_NEAR) {
            flags3d.add(FLAG_NAN_LOCAL_PEAK_UNDEFINED);
        }
        final Map<String, String> settings;
        if (isTrue(requested.get(SHAPE2D_KEY))) {
            settings = new TreeMap<>(requested);
            settings.put(SHAPE2D_KEY, "0");
            flags3d.add(FLAG_SHAPE2D_NOT_IN_3D);
        } else {
            settings = requested;
        }

        long roiVoxels = GlamAnalysisService.countRoiVoxels(vol.mask(), label);
        if (roiVoxels < 1) {
            // RadiomicsJ はラベルの無いマスクでも例外を投げず、前の画像のまま計算に進むので、ここで止める。
            throw new IllegalArgumentException("ROI が空です。マスクシリーズ・セグメント・ラベル値を確認してください。");
        }
        if (isTrue(settings.get(GLAM_KEY))) {
            double pairs = (double) roiVoxels * GlamAnalysisService.referenceVoxelsOf(settings, roiVoxels);
            if (pairs > GlamAnalysisService.MAX_ESTIMATED_PAIRS) {
                throw new IllegalArgumentException(String.format(
                        "ROI が大きすぎて GLAM を計算できません（%,d ボクセル）。GLAM は ROI のボクセル対を総当たりします。"
                                + "INT_GLAM_maxReferenceVoxels で中心ボクセルを間引くか、GLAM を外してください。",
                        roiVoxels));
            }
        }

        String key = cache.featureKey(settings, vol);
        if (key != null && !req.recompute()) {
            Optional<RoiFeatureResult> hit = readCache(key);
            if (hit.isPresent()) {
                log.info("[roi-features] cache hit key={}", key.substring(0, 12));
                RoiFeatureResult cached = hit.get().asCached();
                return cached.withPerRequest(sizeOf(cached.rows(), threshold, vol), vol.lossyCompressed(),
                        vol.valueCalibration(), kindOf(req, vol), flags3d);
            }
        }

        phase.accept(Phase.EXTRACTING);
        long t0 = System.currentTimeMillis();
        RoiFeatureResult result;
        try {
            result = RadiomicsLock.call(() -> extractLocked(settings, vol, label));
        } catch (IllegalArgumentException | IllegalStateException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("Radiomics 特徴量の計算に失敗しました: " + e.getMessage(), e);
        }
        if (nan == NanReach.RoiNan.OUTSIDE_NEAR) {
            result = result.withRows(withoutLocalPeaks(result.rows()));
        }
        log.info("[roi-features] {} features, roi={} voxels, {} ms", result.rows().size(), roiVoxels,
                System.currentTimeMillis() - t0);
        if (key != null) {
            cache.saveFeatures(key, json.writeValueAsBytes(result));
        }
        return result.withPerRequest(sizeOf(result.rows(), threshold, vol), vol.lossyCompressed(),
                vol.valueCalibration(), kindOf(req, vol), flags3d);
    }

    // ───────────── 2D の単位（最大断面・スライス別） ─────────────

    /** 2D の計算に渡す設定（上書き済みの設定に BOOL_force2D=1 を足したもの）。 */
    private static Map<String, String> settings2d(Map<String, String> settings) {
        Map<String, String> out = new TreeMap<>(settings);
        out.put(FORCE_2D_KEY, "1");
        return out;
    }

    /** 体積から 1 枚だけ切り出す（画像・マスクとも。校正は元の体積のものを写す）。 */
    private static ImagePlus sliceOf(ImagePlus src, int z, ij.measure.Calibration cal) {
        ImagePlus one = new ImagePlus("slice-" + z, src.getStack().getProcessor(z + 1).duplicate());
        one.setCalibration(cal.copy());
        return one;
    }

    private record Prepared(RoiFeatureResult.Record2d record) {}

    private static RoiFeatureResult.Record2d withPlane(RoiFeatureResult.Record2d r, RadiomicsMapEngine.LoadedVolume vol) {
        ImagePlane p = planeOf(vol);
        return p == null ? r : r.withPlane(p.name(), p.tiltDeg());
    }

    /** 2D の設定を RadiomicsJ に読ませ、実際に効いた設定と離散化を記録する。 */
    private Prepared prepare2d(Map<String, String> settings2d) throws IOException {
        try {
            return RadiomicsLock.call(() -> {
                try {
                    RadiomicsJ radiomics = new RadiomicsJ();
                    Properties props = new Properties();
                    props.putAll(settings2d);
                    radiomics.loadSettings(props);
                    RoiFeatureResult.Discretisation disc = new RoiFeatureResult.Discretisation(
                            RadiomicsJ.BOOL_USE_FixedBinNumber, RadiomicsJ.nBins, RadiomicsJ.binWidth,
                            RadiomicsJ.IVH_mode, RadiomicsJ.IVH_binCount, RadiomicsJ.IVH_binWidth);
                    String properties = RadiomicsJSettingsSnapshot.of(radiomics);
                    Instant at = Instant.now();
                    return new Prepared(new RoiFeatureResult.Record2d(at, disc,
                            new RoiFeatureResult.Provenance(graphyVersion, RadiomicsJ.version, at,
                                    RadiomicsJSettingsSnapshot.sha256(properties)), properties));
                } finally {
                    RadiomicsJ.resetSettings();
                    RadiomicsJ.discretiseImp = null;
                }
            });
        } catch (IOException | RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("2D の設定を読み込めませんでした: " + e.getMessage(), e);
        }
    }

    /** 1 枚を 2D で抽出する（ロックは 1 枚ごと）。結果が無ければ null。 */
    private List<RoiFeatureResult.Row> extractOne(Map<String, String> settings2d, ImagePlus image, ImagePlus mask,
                                                 int label) throws Exception {
        return RadiomicsLock.call(() -> {
            try {
                RadiomicsJ radiomics = new RadiomicsJ();
                Properties props = new Properties();
                props.putAll(settings2d);
                radiomics.loadSettings(props);
                ResultsTable rt = extractor.extract(radiomics, image, mask, label);
                return rt == null || rt.size() < 1 ? null : rows(rt);
            } finally {
                RadiomicsJ.resetSettings();
                RadiomicsJ.discretiseImp = null;
            }
        });
    }

    private RoiFeatureResult.Section computeSection(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol,
                                                    int label, Map<String, String> settings) throws IOException {
        double[] pos = MaxSectionService.positionsMm(vol);
        double pixelArea = MaxSectionService.pixelAreaOf(vol);
        int nZ = vol.slices();
        long[] pixels = new long[nZ];
        for (int z = 0; z < nZ; z++) {
            pixels[z] = MaxSectionService.countSlice(vol.mask().getStack().getProcessor(z + 1), label);
        }
        // 取り直した格子には、対応する元のインスタンス（SOP）が無い
        MaxSectionService.Result max = MaxSectionService.analyze(vol.rectified() ? null : vol.sopPerZ(), new int[nZ], pos, pixels, pixelArea);
        int z = -1;
        for (int i = 0; i < nZ; i++) {
            if (pos[i] == max.best().positionMm() && pixels[i] == max.best().pixels()) {
                z = i;
                break;
            }
        }
        Integer threshold = smallRoiThreshold2d(req);
        Map<String, String> s2 = settings2d(settings);
        Map<String, String> keySettings = new TreeMap<>(s2);
        keySettings.put("NEXT_sectionPositionMm", Double.toString(max.best().positionMm()));
        keySettings.put("NEXT_geometry", geometryKey(vol));
        String key = cache.featureKey(SECTION_ENGINE_VERSION, keySettings, vol);
        if (key != null && !req.recompute()) {
            Optional<byte[]> raw = cache.loadFeatures(key);
            if (raw.isPresent()) {
                try {
                    RoiFeatureResult.Section hit = json.readValue(raw.get(), RoiFeatureResult.Section.class);
                    log.info("[roi-features] 2D section cache hit key={}", key.substring(0, 12));
                    return new RoiFeatureResult.Section(true, hit.positionMm(), hit.areaMm2(), hit.pixels(),
                            hit.rows(), hit.record(), roiSizeOf(hit.rows(), threshold));
                } catch (IOException e) {
                    log.warn("[roi-features] 2D section cache unreadable, recomputing: {}", e.toString());
                }
            }
        }
        Prepared prepared = prepare2d(s2);
        List<RoiFeatureResult.Row> rows;
        try {
            rows = extractOne(s2, sliceOf(vol.image(), z, vol.calibration()),
                    sliceOf(vol.mask(), z, vol.calibration()), label);
        } catch (IllegalArgumentException | IllegalStateException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("最大断面 2D の計算に失敗しました: " + e.getMessage(), e);
        }
        if (rows == null) {
            throw new IllegalStateException("RadiomicsJ が最大断面 2D の結果を返しませんでした。");
        }
        RoiFeatureResult.Section out = new RoiFeatureResult.Section(false, max.best().positionMm(),
                max.best().areaMm2(), max.best().pixels(), rows, withPlane(prepared.record(), vol), null);
        if (key != null) {
            cache.saveFeatures(key, json.writeValueAsBytes(out));
        }
        return new RoiFeatureResult.Section(false, out.positionMm(), out.areaMm2(), out.pixels(), rows,
                out.record(), roiSizeOf(rows, threshold));
    }

    private RoiFeatureResult.Slices computeSlices(RoiFeatureRequest req, RadiomicsMapEngine.LoadedVolume vol,
                                                  int label, Map<String, String> settings, Progress progress,
                                                  BooleanSupplier cancelled) throws IOException {
        double[] pos = MaxSectionService.positionsMm(vol);
        double pixelArea = MaxSectionService.pixelAreaOf(vol);
        int nZ = vol.slices();
        List<Integer> fg = new ArrayList<>();
        long[] pixels = new long[nZ];
        for (int z = 0; z < nZ; z++) {
            pixels[z] = MaxSectionService.countSlice(vol.mask().getStack().getProcessor(z + 1), label);
            if (pixels[z] > 0) {
                fg.add(z);
            }
        }
        fg.sort(java.util.Comparator.comparingDouble(z -> pos[z]));
        Integer threshold = smallRoiThreshold2d(req);
        Map<String, String> s2 = settings2d(settings);
        Map<String, String> keySettings = new TreeMap<>(s2);
        keySettings.put("NEXT_geometry", geometryKey(vol));
        String key = cache.featureKey(SLICES_ENGINE_VERSION, keySettings, vol);
        if (key != null && !req.recompute()) {
            Optional<byte[]> raw = cache.loadFeatures(key);
            if (raw.isPresent()) {
                try {
                    RoiFeatureResult.Slices hit = json.readValue(raw.get(), RoiFeatureResult.Slices.class);
                    log.info("[roi-features] 2D slices cache hit key={}", key.substring(0, 12));
                    progress.slice(hit.foregroundSlices(), hit.foregroundSlices());
                    return withSmallRoi(hit, true, threshold);
                } catch (IOException e) {
                    log.warn("[roi-features] 2D slices cache unreadable, recomputing: {}", e.toString());
                }
            }
        }
        Prepared prepared = prepare2d(s2);
        List<RoiFeatureResult.SliceRow> rows = new ArrayList<>();
        List<RoiFeatureResult.SliceFailure> failures = new ArrayList<>();
        int done = 0;
        progress.slice(0, fg.size());
        for (int z : fg) {
            if (cancelled.getAsBoolean()) {
                throw new CancellationException("取り消されました");
            }
            try {
                List<RoiFeatureResult.Row> r = extractOne(s2, sliceOf(vol.image(), z, vol.calibration()),
                        sliceOf(vol.mask(), z, vol.calibration()), label);
                if (r == null) {
                    failures.add(new RoiFeatureResult.SliceFailure(pos[z], "RadiomicsJ が結果を返しませんでした。"));
                } else {
                    rows.add(new RoiFeatureResult.SliceRow(pos[z], pixels[z], pixels[z] * pixelArea, r));
                }
            } catch (Exception e) {
                log.warn("[roi-features] 2D slice at {} mm failed: {}", pos[z], e.toString());
                failures.add(new RoiFeatureResult.SliceFailure(pos[z],
                        e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
            }
            progress.slice(++done, fg.size());
        }
        Aggregation agg = aggregate(rows);
        RoiFeatureResult.Slices out = new RoiFeatureResult.Slices(false, rows, failures, agg.mean,
                agg.weighted, agg.used, fg.size(), withPlane(prepared.record(), vol), null, List.of());
        if (key != null && failures.isEmpty()) {
            // 失敗のあった結果は置かない（次回は再計算して、直っていれば全枚の結果になる）
            cache.saveFeatures(key, json.writeValueAsBytes(out));
        }
        return withSmallRoi(out, false, threshold);
    }

    /** 基準値は返すたびに今の環境設定で判定し直す（キャッシュの値は使わない）。 */
    private static RoiFeatureResult.Slices withSmallRoi(RoiFeatureResult.Slices s, boolean fromCache,
                                                       Integer threshold) {
        List<Double> small = new ArrayList<>();
        if (threshold != null) {
            for (RoiFeatureResult.SliceRow r : s.rows()) {
                Double v = r.rows().stream().filter(x -> x.column().equals(WEIGHT_COLUMN)).map(
                        RoiFeatureResult.Row::value).findFirst().orElse(null);
                if (v != null && v < threshold) {
                    small.add(r.positionMm());
                }
            }
        }
        return new RoiFeatureResult.Slices(fromCache, s.rows(), s.failures(), s.mean(), s.pixelWeightedMean(),
                s.slicesUsed(), s.foregroundSlices(), s.record(), threshold, small);
    }

    private record Aggregation(List<RoiFeatureResult.Row> mean, List<RoiFeatureResult.Row> weighted,
                               Map<String, Integer> used) {}

    /**
     * 列ごとに、値のあるスライスだけで (a) 単純平均、(b) 強度マスクの画素数
     * （{@value #WEIGHT_COLUMN}）で重み付けした平均。使ったスライス数は (a) の数。
     */
    static Aggregation aggregate(List<RoiFeatureResult.SliceRow> slices) {
        java.util.LinkedHashSet<String> columns = new java.util.LinkedHashSet<>();
        for (RoiFeatureResult.SliceRow s : slices) {
            for (RoiFeatureResult.Row r : s.rows()) {
                columns.add(r.column());
            }
        }
        List<RoiFeatureResult.Row> mean = new ArrayList<>();
        List<RoiFeatureResult.Row> weighted = new ArrayList<>();
        Map<String, Integer> used = new java.util.LinkedHashMap<>();
        for (String c : columns) {
            double sum = 0;
            int n = 0;
            double wsum = 0;
            double wtot = 0;
            for (RoiFeatureResult.SliceRow s : slices) {
                Double v = null;
                Double w = null;
                for (RoiFeatureResult.Row r : s.rows()) {
                    if (r.column().equals(c)) v = r.value();
                    if (r.column().equals(WEIGHT_COLUMN)) w = r.value();
                }
                if (v == null) {
                    continue;
                }
                sum += v;
                n++;
                if (w != null && w > 0) {
                    wsum += v * w;
                    wtot += w;
                }
            }
            used.put(c, n);
            mean.add(RoiFeatureDefinitions.row(c, n == 0 ? null : sum / n));
            weighted.add(RoiFeatureDefinitions.row(c, wtot == 0 ? null : wsum / wtot));
        }
        return new Aggregation(mean, weighted, used);
    }

    private RoiFeatureResult extractLocked(Map<String, String> settings, RadiomicsMapEngine.LoadedVolume vol,
                                           int label) throws Exception {
        try {
            RadiomicsJ radiomics = new RadiomicsJ();
            Properties props = new Properties();
            props.putAll(settings);
            radiomics.loadSettings(props);
            RoiFeatureResult.Discretisation disc = new RoiFeatureResult.Discretisation(
                    RadiomicsJ.BOOL_USE_FixedBinNumber, RadiomicsJ.nBins, RadiomicsJ.binWidth,
                    RadiomicsJ.IVH_mode, RadiomicsJ.IVH_binCount, RadiomicsJ.IVH_binWidth);
            // 渡した設定ではなく読み込んだ後の状態を記録する（loadSettings は範囲外の値を黙って丸める）。
            String properties = RadiomicsJSettingsSnapshot.of(radiomics);
            // 読み込んだマスクには校正が無い（マップは使わないため）。形態特徴はマスクの校正で体積を測るので、
            // 渡さないと 1 mm 等方として黙って違う値になる。
            ImagePlus mask = vol.mask();
            mask.setCalibration(vol.calibration().copy());
            ResultsTable rt = extractor.extract(radiomics, vol.image(), mask, label);
            if (rt == null || rt.size() < 1) {
                throw new IllegalStateException("RadiomicsJ が結果を返しませんでした。");
            }
            Instant at = Instant.now();
            RoiFeatureResult.Provenance provenance = new RoiFeatureResult.Provenance(
                    graphyVersion, RadiomicsJ.version, at, RadiomicsJSettingsSnapshot.sha256(properties));
            return new RoiFeatureResult(RadiomicsJ.version, at, false, label, rows(rt), disc, provenance, properties,
                    null, false);
        } finally {
            RadiomicsJ.resetSettings();
            // 例外で抜けると RadiomicsJ は離散化画像を残す。マップの窓がそれを拾うので必ず消す。
            RadiomicsJ.discretiseImp = null;
        }
    }

    /** 結果表の最後の行（今回の抽出）を、列の並びのまま行に直す。 */
    static List<RoiFeatureResult.Row> rows(ResultsTable rt) {
        int last = rt.size() - 1;
        List<RoiFeatureResult.Row> rows = new ArrayList<>();
        for (String column : rt.getHeadings()) {
            if (!rt.columnExists(column)) {
                continue;
            }
            double v = rt.getValue(column, last);
            rows.add(RoiFeatureDefinitions.row(column, Double.isNaN(v) ? null : v));
        }
        return rows;
    }

    private Optional<RoiFeatureResult> readCache(String key) {
        Optional<byte[]> raw = cache.loadFeatures(key);
        if (raw.isEmpty()) {
            return Optional.empty();
        }
        try {
            return Optional.of(json.readValue(raw.get(), RoiFeatureResult.class));
        } catch (IOException e) {
            log.warn("[roi-features] cache entry unreadable, recomputing: {}", e.toString());
            return Optional.empty();
        }
    }

    static int labelOf(Map<String, String> settings) {
        String v = settings == null ? null : settings.get(LABEL_KEY);
        if (v == null || v.isBlank()) {
            return 1;
        }
        try {
            int label = Integer.parseInt(v.trim());
            if (label < 1 || label > 255) {
                throw new IllegalArgumentException("INT_label は 1〜255 で指定してください: " + v);
            }
            return label;
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("INT_label が整数ではありません: " + v);
        }
    }

    /** RadiomicsJ の {@code loadSettings} と同じ判定（"1" か "true"）。 */
    private static boolean isTrue(String v) {
        return v != null && (v.equals("1") || v.equalsIgnoreCase("true"));
    }
}
