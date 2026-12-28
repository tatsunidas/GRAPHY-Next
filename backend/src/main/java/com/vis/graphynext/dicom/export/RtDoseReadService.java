/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;

/**
 * DICOM RT Dose の読み込み（書き出しは {@link RtDoseExportService}）。線量は格納値 × DoseGridScaling を
 * 倍精度で計算して float32 にする。幾何か校正が読み取れないファイルは<b>理由をつけて断る</b>
 * （0 で埋めた線量や、推測した幾何は返さない）。
 */
@Service
public class RtDoseReadService {

    /** フレーム間隔の不ぞろいを許す幅（mm）。 */
    static final double SPACING_TOLERANCE_MM = 1e-3;
    private static final double ORTHOGONAL_TOLERANCE = 1e-6;
    /** DS の桁丸め（小数 6 桁前後）で長さがずれる分。 */
    private static final double UNIT_TOLERANCE = 1e-4;
    /** base64 にした JSON が 2 GB を超えない範囲。 */
    private static final long MAX_VOXELS = 256L * 1024 * 1024;

    private final DicomStorageService storage;
    /** web モードのときだけ存在（WADO-RS 読込用）。standalone では null。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    public RtDoseReadService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this.storage = storage;
        this.webProvider = webProvider;
    }

    /** 読めない理由。{@code code} は画面が文を選ぶための固定の語。 */
    public static final class Unreadable extends IllegalArgumentException {
        private final String code;

        Unreadable(String code, String message) {
            super(code + ": " + message);
            this.code = code;
        }

        public String code() {
            return code;
        }
    }

    /**
     * 線量の見出し（画素は含まない）。
     *
     * @param doseUnits {@code GY} か {@code RELATIVE}。RELATIVE は Gy ではない
     */
    public record Summary(String sopInstanceUid, String doseUnits, String doseType, String summationType,
            String doseComment, String referencedRtPlanSopInstanceUid) {}

    /**
     * 線量格子。
     *
     * @param pixelSpacing      [行間隔, 列間隔] mm
     * @param frameOffsets      各フレームの、先頭フレームから法線方向への距離 mm（先頭は 0。等間隔）
     * @param values            base64 の float32 リトルエンディアン。x（列）が最も速く回る順、frames*rows*columns 個
     */
    public record Grid(Summary summary, String frameOfReferenceUid, int rows, int columns, int frames,
            double[] imageOrientationPatient, double[] imagePositionPatient, double[] pixelSpacing,
            double[] frameOffsets, double maxDose, String values) {}

    /** シリーズ内の RTDOSE の一覧。 */
    public List<Summary> list(String studyUid, String seriesUid) throws IOException {
        List<Summary> out = new ArrayList<>();
        for (Attributes ds : datasets(studyUid, seriesUid)) {
            out.add(summary(ds));
        }
        return out;
    }

    /** {@code sopUid} の線量を読む。null のときは、シリーズに RTDOSE が 1 つだけの場合に限る。 */
    public Grid read(String studyUid, String seriesUid, String sopUid) throws IOException {
        List<Attributes> all = datasets(studyUid, seriesUid);
        if (sopUid != null && !sopUid.isBlank()) {
            all = all.stream().filter(d -> sopUid.equals(d.getString(Tag.SOPInstanceUID))).toList();
        }
        if (all.isEmpty()) {
            throw new Unreadable("rtdose.notFound", "RTDOSE がありません");
        }
        if (all.size() > 1) {
            throw new Unreadable("rtdose.ambiguous", "このシリーズには RTDOSE が " + all.size() + " 件あります。どれかを指定してください");
        }
        return parse(all.get(0));
    }

    private List<Attributes> datasets(String studyUid, String seriesUid) throws IOException {
        List<Attributes> out = new ArrayList<>();
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        if (web != null) {
            for (Attributes inst : web.searchInstances(studyUid, seriesUid, Map.of())) {
                String sop = inst.getString(Tag.SOPInstanceUID);
                if (sop == null || sop.isBlank()) {
                    continue;
                }
                byte[] dicom = web.retrieveInstance(studyUid, seriesUid, sop);
                if (dicom == null) {
                    continue;
                }
                try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(dicom))) {
                    in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
                    add(out, in.readDataset());
                }
            }
            return out;
        }
        for (Path f : storage.resolveFiles(studyUid, List.of(seriesUid))) {
            try (DicomInputStream in = new DicomInputStream(f.toFile())) {
                in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
                add(out, in.readDataset());
            }
        }
        return out;
    }

    private static void add(List<Attributes> out, Attributes ds) {
        if ("RTDOSE".equals(ds.getString(Tag.Modality))) {
            out.add(ds);
        }
    }

    private static Summary summary(Attributes ds) {
        Sequence plan = ds.getSequence(Tag.ReferencedRTPlanSequence);
        return new Summary(ds.getString(Tag.SOPInstanceUID), upper(ds.getString(Tag.DoseUnits)),
                upper(ds.getString(Tag.DoseType)), upper(ds.getString(Tag.DoseSummationType)),
                ds.getString(Tag.DoseComment),
                plan == null || plan.isEmpty() ? null : plan.get(0).getString(Tag.ReferencedSOPInstanceUID));
    }

    private static String upper(String s) {
        return s == null ? null : s.trim().toUpperCase(java.util.Locale.ROOT);
    }

    static Grid parse(Attributes ds) throws IOException {
        Summary summary = summary(ds);
        if (!"GY".equals(summary.doseUnits()) && !"RELATIVE".equals(summary.doseUnits())) {
            throw new Unreadable("rtdose.units", "DoseUnits が GY でも RELATIVE でもありません: " + summary.doseUnits());
        }
        double scaling = ds.getDouble(Tag.DoseGridScaling, Double.NaN);
        if (!(scaling > 0) || Double.isInfinite(scaling)) {
            throw new Unreadable("rtdose.scaling", "DoseGridScaling がありません（または 0 以下です）");
        }
        String forUid = ds.getString(Tag.FrameOfReferenceUID);
        if (forUid == null || forUid.isBlank()) {
            throw new Unreadable("rtdose.frameOfReference", "FrameOfReferenceUID がありません");
        }
        int rows = ds.getInt(Tag.Rows, 0);
        int columns = ds.getInt(Tag.Columns, 0);
        int frames = ds.getInt(Tag.NumberOfFrames, 1);
        if (rows <= 0 || columns <= 0 || frames <= 0 || (long) rows * columns * frames > MAX_VOXELS) {
            throw new Unreadable("rtdose.size", "格子の大きさが正しくないか、大きすぎます: " + columns + "×" + rows + "×" + frames);
        }
        double[] iop = finite(ds.getDoubles(Tag.ImageOrientationPatient), 6, "ImageOrientationPatient");
        double rowLength = Math.sqrt(iop[0] * iop[0] + iop[1] * iop[1] + iop[2] * iop[2]);
        double columnLength = Math.sqrt(iop[3] * iop[3] + iop[4] * iop[4] + iop[5] * iop[5]);
        double dot = iop[0] * iop[3] + iop[1] * iop[4] + iop[2] * iop[5];
        if (Math.abs(rowLength - 1) > UNIT_TOLERANCE || Math.abs(columnLength - 1) > UNIT_TOLERANCE
                || Math.abs(dot) > ORTHOGONAL_TOLERANCE) {
            throw new Unreadable("rtdose.orientation", "ImageOrientationPatient が直交する単位ベクトルではありません");
        }
        double[] ipp = finite(ds.getDoubles(Tag.ImagePositionPatient), 3, "ImagePositionPatient");
        double[] spacing = finite(ds.getDoubles(Tag.PixelSpacing), 2, "PixelSpacing");
        if (!(spacing[0] > 0) || !(spacing[1] > 0)) {
            throw new Unreadable("rtdose.geometry", "PixelSpacing が 0 以下です");
        }
        double[] offsets = frameOffsets(ds.getDoubles(Tag.GridFrameOffsetVector), frames);

        if (ds.getInt(Tag.SamplesPerPixel, 1) != 1) {
            throw new Unreadable("rtdose.pixels", "SamplesPerPixel が 1 ではありません");
        }
        int bits = ds.getInt(Tag.BitsAllocated, 0);
        if ((bits != 16 && bits != 32) || ds.getInt(Tag.BitsStored, bits) != bits) {
            throw new Unreadable("rtdose.pixels", "BitsAllocated が 16 でも 32 でもないか、BitsStored と違います: " + bits);
        }
        Object raw = ds.getValue(Tag.PixelData);
        if (!(raw instanceof byte[] bytes)) {
            throw new Unreadable("rtdose.pixels", "画素がないか、圧縮されています");
        }
        int count = rows * columns * frames;
        long expected = (long) count * (bits / 8);
        // 奇数長の画素は 1 バイト詰められる。16・32 bit では常に偶数なので、長さは一致しなければならない。
        if (bytes.length != expected) {
            throw new Unreadable("rtdose.pixels", "画素の長さが合いません（" + bytes.length + " バイト、必要 " + expected + "）");
        }
        boolean signed = ds.getInt(Tag.PixelRepresentation, 0) == 1;
        ByteBuffer in = ByteBuffer.wrap(bytes).order(ds.bigEndian() ? ByteOrder.BIG_ENDIAN : ByteOrder.LITTLE_ENDIAN);
        ByteBuffer out = ByteBuffer.allocate(count * 4).order(ByteOrder.LITTLE_ENDIAN);
        double max = Double.NEGATIVE_INFINITY;
        for (int i = 0; i < count; i++) {
            long stored;
            if (bits == 16) {
                short v = in.getShort();
                stored = signed ? v : v & 0xffff;
            } else {
                int v = in.getInt();
                stored = signed ? v : v & 0xffffffffL;
            }
            float dose = (float) (stored * scaling);
            out.putFloat(dose);
            max = Math.max(max, dose);
        }
        return new Grid(summary, forUid, rows, columns, frames, iop, ipp, spacing, offsets, max,
                Base64.getEncoder().encodeToString(out.array()));
    }

    private static double[] finite(double[] v, int length, String name) {
        if (v == null || v.length != length) {
            throw new Unreadable("rtdose.geometry", name + " がないか、要素数が違います");
        }
        for (double d : v) {
            if (!Double.isFinite(d)) {
                throw new Unreadable("rtdose.geometry", name + " に数でない値があります");
            }
        }
        return v;
    }

    private static double[] frameOffsets(double[] v, int frames) {
        if (frames == 1) {
            return new double[] {0};
        }
        if (v == null || v.length != frames) {
            throw new Unreadable("rtdose.frameOffsets", "GridFrameOffsetVector がないか、フレーム数と合いません");
        }
        // 先頭が 0 でない書き方（患者の z 座標そのもの）は扱わない。取り違えると位置がずれる。
        if (v[0] != 0) {
            throw new Unreadable("rtdose.frameOffsetsAbsolute", "GridFrameOffsetVector の先頭が 0 ではありません");
        }
        double min = Double.POSITIVE_INFINITY;
        double max = Double.NEGATIVE_INFINITY;
        for (int i = 1; i < v.length; i++) {
            double step = v[i] - v[i - 1];
            min = Math.min(min, step);
            max = Math.max(max, step);
        }
        if (!(max - min <= SPACING_TOLERANCE_MM)) {
            throw new Unreadable("rtdose.unevenFrames", "フレームの間隔がそろっていません（" + min + "〜" + max + " mm）");
        }
        if (min <= 0 && max >= 0) {
            throw new Unreadable("rtdose.frameOffsets", "フレームの位置が進みません");
        }
        return v;
    }
}
