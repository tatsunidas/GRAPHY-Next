/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.imagej;

import com.vis.graphynext.anonymize.PixelCodec;
import com.vis.graphynext.dicom.ParametricMapFrameExpander;
import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.StoredPixels;
import com.vis.graphynext.dicom.store.DicomStorageService;
import ij.IJ;
import ij.ImageJ;
import ij.ImagePlus;
import ij.ImageStack;
import ij.io.Opener;
import ij.measure.Calibration;
import ij.process.FloatProcessor;
import ij.process.ImageProcessor;
import ij.process.ShortProcessor;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.awt.GraphicsEnvironment;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * 表示中シリーズを ImageJ の HyperStack（{@code ij.ImagePlus}）としてブリッジ表示する。
 *
 * <p>backend が保持する DICOM を {@link SeriesLayout}（Z×C×T）の順で ImageJ ハイパースタック
 * （スライス番号 = c + nC*(z + nZ*t) + 1）に積み、pixelSpacing をキャリブレーションして
 * ローカルの ImageJ ウィンドウに表示する。{@code fw/roi-manager-design.md} の「ImageJ ブリッジ」。
 * GUI 表示のため headless では不可（その場合は例外）。
 */
@Service
public class ImageJBridgeService {

    private static final Logger log = LoggerFactory.getLogger(ImageJBridgeService.class);

    private final DicomStorageService storage;

    private final PixelCodec codec;

    public ImageJBridgeService(DicomStorageService storage, PixelCodec codec) {
        this.storage = storage;
        this.codec = codec;
    }

    /** ブリッジ結果（次元）。 */
    public record BridgeResult(int nZ, int nC, int nT, int width, int height) {}

    public BridgeResult bridge(String studyUid, String seriesUid, String title) throws IOException {
        if (GraphicsEnvironment.isHeadless()) {
            throw new IllegalStateException("ImageJ bridge requires a display (headless environment).");
        }
        SeriesLayout layout = storage.seriesLayout(studyUid, seriesUid);
        if (layout == null || layout.cells().isEmpty()) {
            throw new IllegalArgumentException("No frames for series " + seriesUid);
        }
        int nZ = Math.max(1, layout.nZ());
        int nC = Math.max(1, layout.nC());
        int nT = Math.max(1, layout.nT());
        int total = nZ * nC * nT;

        ImageProcessor[] procs = new ImageProcessor[total];
        Calibration[] cals = new Calibration[total];
        int width = layout.imageWidth();
        int height = layout.imageHeight();
        // 値(輝度)キャリブレーション: ImageJ の DICOM Opener が RescaleSlope/Intercept を読み、
        // source ImagePlus に HU 等の直線キャリブレーションを設定する。合成 HyperStack はこれを
        // 引き継がないため、最初に見つかった校正済み source の Calibration を控えて後で適用する。
        Calibration valueCal = null;

        for (SeriesLayout.Cell cell : layout.cells()) {
            Loaded loaded = loadProcessor(cell);
            if (loaded == null || loaded.ip() == null) continue;
            ImageProcessor ip = loaded.ip();
            width = ip.getWidth();
            height = ip.getHeight();
            if (valueCal == null && loaded.cal() != null && loaded.cal().calibrated()) {
                valueCal = loaded.cal();
            }
            int idx = cell.c() + nC * (cell.z() + nZ * cell.t());
            if (idx >= 0 && idx < total) {
                procs[idx] = ip;
                cals[idx] = loaded.cal();
            }
        }
        if (width <= 0 || height <= 0) {
            throw new IllegalStateException("Could not determine image dimensions for series " + seriesUid);
        }

        if (hasFloat(procs)) {
            // 画素型を float にそろえる。値の校正は各スライスに当てるので、全体には付けない。
            toFloat(procs, cals, width, height);
            valueCal = null;
        }
        // ImageJ の HyperStack 順（c 最速 → z → t）でスライスを積む。欠損は空スライスで埋める。
        ImageStack stack = new ImageStack(width, height);
        for (int i = 0; i < total; i++) {
            ImageProcessor ip = procs[i];
            stack.addSlice(ip != null ? ip : new ShortProcessor(width, height));
        }

        // ★ 重要: ImagePlus を生成する「前」に ImageJ を起動する（順序が肝）。
        // ij.ImagePlus は `private ImageJ ij = IJ.getInstance();` というフィールド初期化子を持ち、
        // これは new ImagePlus(...) した瞬間に一度だけ評価される。そのため ImagePlus 生成より後に
        // ImageJ を起動すると、生成済み ImagePlus の内部 ij 参照が null 固定になり、カーソル移動時の
        // IJ.showStatus() による輝度値ステータス表示が永久に動かなくなる（GRAPHY Viewer2DToolBar
        // 「imagej」ボタンの知見）。openProcessor 内の一時 ImagePlus は表示しないので影響なし。
        if (IJ.getInstance() == null) {
            // EMBEDDED = ImageJ ウィンドウを閉じても System.exit() で backend(JVM) を落とさない。
            // STANDALONE は quit 時に JVM を終了させ、Spring Boot backend を巻き込むため使わない。
            ImageJ ij = new ImageJ(ImageJ.EMBEDDED);
            ij.exitWhenQuitting(false);
        }

        String label = (title == null || title.isBlank()) ? ("GRAPHY " + seriesUid) : title;
        ImagePlus imp = new ImagePlus(label, stack);
        imp.setDimensions(nC, nZ, nT);
        imp.setOpenAsHyperStack(nZ * nC * nT > 1);
        // 値(HU 等)キャリブレーションを source から引き継ぎ（copy で函数/係数/単位を保持）、
        // 空間キャリブレーション(pixelWidth/Height, mm)は layout の pixelSpacing で上書きする。
        // これにより ImageJ ステータスバーに座標＋HU 値が表示される（GRAPHY と同方針）。
        Calibration cal = (valueCal != null) ? valueCal.copy() : imp.getCalibration();
        if (layout.pixelSpacingCol() > 0 && layout.pixelSpacingRow() > 0) {
            cal.pixelWidth = layout.pixelSpacingCol();
            cal.pixelHeight = layout.pixelSpacingRow();
            cal.setUnit("mm");
        }
        imp.setCalibration(cal);

        // show() で ImageJ の WindowManager に自動登録され、ステータスバーに座標＋輝度値が出る。
        imp.show();
        log.info("[imagej] bridged series {} as HyperStack {}x{} Z{} C{} T{}", seriesUid, width, height, nZ, nC, nT);
        return new BridgeResult(nZ, nC, nT, width, height);
    }

    private static boolean hasFloat(ImageProcessor[] procs) {
        for (ImageProcessor ip : procs) {
            if (ip instanceof FloatProcessor) return true;
        }
        return false;
    }

    /**
     * float のスライスが 1 枚でもあるときに、残りを校正後の値の FloatProcessor に直し、欠損も float の空の面にする。
     * ImageStack は後から足す面を先頭の面の画素型へ変換するので、先頭が整数だと float の負の値や小数が失われる。
     */
    static void toFloat(ImageProcessor[] procs, Calibration[] cals, int width, int height) {
        for (int i = 0; i < procs.length; i++) {
            ImageProcessor ip = procs[i];
            if (ip instanceof FloatProcessor) continue;
            float[] v = new float[width * height];
            if (ip != null) {
                Calibration cal = cals[i];
                boolean calibrated = cal != null && cal.calibrated();
                for (int p = 0; p < v.length; p++) {
                    v[p] = calibrated ? (float) cal.getCValue(ip.get(p)) : ip.getf(p);
                }
            }
            procs[i] = new FloatProcessor(width, height, v, null);
        }
    }

    /** 読み込んだ 1 枚: ImageProcessor（画素）＋ source ImagePlus の Calibration（HU 等の値校正）。 */
    record Loaded(ImageProcessor ip, Calibration cal) {}

    /** セル（(c,z,t)→SOP, frame）から ImageProcessor と Calibration を得る。 */
    private Loaded loadProcessor(SeriesLayout.Cell cell) throws IOException {
        if (cell.frame() >= 0) {
            // マルチフレーム/モザイク: 単一フレーム DICOM を一時ファイルに書き出して開く。
            byte[] dicom = storage.frameDicom(cell.sopInstanceUid(), cell.frame());
            if (dicom == null) return null;
            try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(dicom))) {
                requireNoModalityLut(in.readDatasetUntilPixelData());
            }
            Loaded floats = floatProcessor(dicom);
            if (floats != null) return floats;
            Path tmp = Files.createTempFile("graphy-ij-", ".dcm");
            try {
                Files.write(tmp, dicom);
                return openProcessor(tmp, 0);
            } finally {
                Files.deleteIfExists(tmp);
            }
        }
        Path path = storage.resolveInstanceFile(cell.sopInstanceUid());
        if (path == null) return null;
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            requireNoModalityLut(in.readDatasetUntilPixelData());
        }
        return openProcessor(path, 0);
    }

    /** 値の変換が表の画像を断るときの例外（画面が理由を出し分けるため、HTTP 422 にする）。 */
    static final class ModalityLutRefused extends IllegalArgumentException {
        ModalityLutRefused() {
            super("値の変換が表（Modality LUT Sequence）で書かれた画像は、ImageJ へは渡せません。");
        }
    }

    /** ImageJ の DICOM の読み込みは Modality LUT Sequence を当てない（格納値がそのまま出る）ので、渡さず断る。 */
    static void requireNoModalityLut(Attributes ds) {
        if (com.vis.graphynext.dicom.ModalityLutImage.usesTable(ds)) {
            throw new ModalityLutRefused();
        }
    }

    /**
     * Float Pixel Data のフレーム（Parametric Map から切り出したもの）なら FloatProcessor を返す。それ以外は null。
     * ImageJ の DICOM の読み込みは PixelData (7FE0,0010) しか知らないので、dcm4che で直接読む。
     * 値は実際の量（RWVM 適用済み）なので値の校正は付けない。NaN はそのまま（ImageJ の統計は NaN を除く）。
     */
    static Loaded floatProcessor(byte[] dicom) throws IOException {
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(dicom))) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
            ds = in.readDataset();
        }
        if (!ParametricMapFrameExpander.hasFloatPixels(ds)) return null;
        float[] v = ParametricMapFrameExpander.frameValues(ds, 0);
        if (v == null) return null;
        return new Loaded(new FloatProcessor(ds.getInt(Tag.Columns, 0),
                ds.getInt(Tag.Rows, 0), v, null), null);
    }

    /** ImageJ Opener で DICOM を開き、指定フレームの ImageProcessor と Calibration を返す。 */
    Loaded openProcessor(Path path, int frameIndex) {
        Path decoded = null;
        try {
            // ImageJ の DICOM 読み込みは圧縮画素（JPEG-LS など）を知らない。圧縮ファイルは復号した一時ファイルで開く。
            if (!isUncompressedFile(path)) {
                decoded = codec.toUncompressedTempFile(path);
                if (decoded == null) {
                    log.warn("[imagej] 圧縮画像を復号できないため開けません（圧縮画素の伸長が使えない可能性）: {}", path.getFileName());
                    return null;
                }
            }
            Path readable = decoded != null ? decoded : path;
            Loaded signed = signedProcessor(readable, frameIndex);
            return signed != null ? signed : openProcessorFile(readable, frameIndex);
        } catch (IOException e) {
            log.warn("[imagej] 画像を開けません: {} ({})", path.getFileName(), e.toString());
            return null;
        } finally {
            if (decoded != null) {
                try {
                    Files.deleteIfExists(decoded);
                } catch (IOException ignore) {
                    // ベストエフォート
                }
            }
        }
    }

    /**
     * 符号付きの白黒画像（非圧縮のファイル）のうち、8 bit か、16 bit で BitsStored が 16 未満のものは、
     * BitsStored・符号・Rescale を当てた FloatProcessor を返す。それ以外は null。ImageJ の DICOM の読み込みは、
     * 符号付き 8 bit を 1 画素 2 バイトとして読み、BitsStored の符号ビットを見ない（負の値が正になる）。
     */
    private static Loaded signedProcessor(Path path, int frameIndex) throws IOException {
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            if (!needsSignedRead(in.readDatasetUntilPixelData())) return null;
        }
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
            ds = in.readDataset();
        }
        int width = ds.getInt(Tag.Columns, 0);
        int height = ds.getInt(Tag.Rows, 0);
        int n = width * height;
        int frame = Math.max(0, Math.min(frameIndex, ds.getInt(Tag.NumberOfFrames, 1) - 1));
        byte[] px = ds.getBytes(Tag.PixelData);
        int bytes = ds.getInt(Tag.BitsAllocated, 8) / 8;
        if (n <= 0 || px == null || px.length < (long) n * bytes * (frame + 1)) {
            throw new IOException("PixelData が足りません");
        }
        boolean bigEndian = ds.bigEndian();
        if (bytes == 1 && bigEndian && ds.getVR(Tag.PixelData) == VR.OW) {
            px = VR.OW.toggleEndian(px, true); // 2 バイト単位で入れ替わっている並びを画素の順に戻す
        }
        int bits = ds.getInt(Tag.BitsStored, bytes * 8);
        double slope = ds.getDouble(Tag.RescaleSlope, 1.0);
        double intercept = ds.getDouble(Tag.RescaleIntercept, 0.0);
        float[] f = new float[n];
        for (int i = 0; i < n; i++) {
            int at = (frame * n + i) * bytes;
            int cell = bytes == 1 ? px[at] & 0xFF
                    : (px[at + (bigEndian ? 1 : 0)] & 0xFF) | ((px[at + (bigEndian ? 0 : 1)] & 0xFF) << 8);
            long v = StoredPixels.value(cell, bits, true);
            f[i] = (float) (v * slope + intercept);
        }
        FloatProcessor fp = new FloatProcessor(width, height, f, null);
        if ("MONOCHROME1".equals(ds.getString(Tag.PhotometricInterpretation))) {
            fp.invertLut();
        }
        return new Loaded(fp, null);
    }

    private static boolean needsSignedRead(Attributes ds) {
        int allocated = ds.getInt(Tag.BitsAllocated, 0);
        return (allocated == 8 || allocated == 16 && ds.getInt(Tag.BitsStored, 16) < 16)
                && ds.getInt(Tag.PixelRepresentation, 0) == 1
                && ds.getInt(Tag.SamplesPerPixel, 1) == 1
                && ds.getString(Tag.PhotometricInterpretation, "").startsWith("MONOCHROME");
    }

    private static boolean isUncompressedFile(Path path) throws IOException {
        try (DicomInputStream in = new DicomInputStream(path.toFile())) {
            Attributes fmi = in.readFileMetaInformation();
            String ts = fmi == null ? null : fmi.getString(Tag.TransferSyntaxUID);
            return ts == null || PixelCodec.isUncompressed(ts);
        }
    }

    private Loaded openProcessorFile(Path path, int frameIndex) {
        ImagePlus imp = new Opener().openImage(path.toString());
        if (imp == null) return null;
        // Calibration は ImagePlus 単位（全フレーム共通）。RescaleSlope/Intercept 由来の値校正を含む。
        Calibration cal = imp.getCalibration();
        ImageProcessor ip = (imp.getStackSize() > 1)
                ? imp.getStack().getProcessor(Math.min(frameIndex + 1, imp.getStackSize()))
                : imp.getProcessor();
        return new Loaded(ip, cal);
    }
}
