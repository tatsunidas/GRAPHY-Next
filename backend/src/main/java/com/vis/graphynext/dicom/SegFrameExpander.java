/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.util.UIDUtils;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * DICOM SEG（マルチフレーム Segmentation Storage）の per-frame 展開ロジック。standalone
 * ({@code DicomStorageService}) と web ({@code SeriesLayoutAssembler}/{@code StudyController}) の
 * 両モードから共有し、モード間でスライス数の解釈が食い違わないようにする（各セグメント=C・各スライス=Z）。
 * GRAPHY Praparat 準拠（ReferencedSegmentNumber→C、PlanePositionSequence の IPP→Z）。
 */
public final class SegFrameExpander {

    private SegFrameExpander() {
    }

    /** DICOM Segmentation Storage の SOP Class。 */
    public static final String SOP_CLASS_SEG = "1.2.840.10008.5.1.4.1.1.66.4";

    /** SEG（per-frame に SegmentIdentificationSequence を持つマルチフレーム）か。 */
    public static boolean isSegDataset(Attributes ds) {
        if (ds == null) {
            return false;
        }
        if (SOP_CLASS_SEG.equals(ds.getString(Tag.SOPClassUID)) || SegLabelMap.is(ds)) {
            return true;
        }
        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        return pf != null && !pf.isEmpty() && pf.get(0).getNestedDataset(Tag.SegmentIdentificationSequence) != null;
    }

    /** 共有(なければ先頭フレーム/ルート) の ImageOrientationPatient。 */
    public static double[] sharedIop(Attributes ds) {
        Sequence sh = ds.getSequence(Tag.SharedFunctionalGroupsSequence);
        if (sh != null && !sh.isEmpty()) {
            Attributes po = sh.get(0).getNestedDataset(Tag.PlaneOrientationSequence);
            if (po != null) {
                double[] v = po.getDoubles(Tag.ImageOrientationPatient);
                if (v != null && v.length >= 6) return v;
            }
        }
        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        if (pf != null && !pf.isEmpty()) {
            Attributes po = pf.get(0).getNestedDataset(Tag.PlaneOrientationSequence);
            if (po != null) {
                double[] v = po.getDoubles(Tag.ImageOrientationPatient);
                if (v != null && v.length >= 6) return v;
            }
        }
        return ds.getDoubles(Tag.ImageOrientationPatient);
    }

    /** 共有(なければルート) の PixelSpacing。 */
    public static double[] sharedPixelSpacing(Attributes ds) {
        Sequence sh = ds.getSequence(Tag.SharedFunctionalGroupsSequence);
        if (sh != null && !sh.isEmpty()) {
            Attributes pm = sh.get(0).getNestedDataset(Tag.PixelMeasuresSequence);
            if (pm != null) {
                double[] v = pm.getDoubles(Tag.PixelSpacing);
                if (v != null && v.length >= 2) return v;
            }
        }
        return ds.getDoubles(Tag.PixelSpacing);
    }

    /** 指定フレームの PlanePositionSequence > ImagePositionPatient。無ければ null。 */
    public static double[] perFrameIpp(Attributes ds, int frame) {
        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        if (pf != null && frame >= 0 && frame < pf.size()) {
            Attributes pp = pf.get(frame).getNestedDataset(Tag.PlanePositionSequence);
            if (pp != null) {
                double[] v = pp.getDoubles(Tag.ImagePositionPatient);
                if (v != null && v.length >= 3) return v;
            }
        }
        return null;
    }

    /**
     * フレームが属するセグメント番号（ReferencedSegmentNumber）。フレームごとの項目を先に見て、無ければ共通の項目
     * （Shared Functional Groups）を見る。どちらにも無ければ 0。単一セグメントの SEG は共通側にだけ持つ実装が多い
     * （TCIA の ePAD・3D Slicer 製など）ため、フレームごとだけを読むと番号が 0 になり、SegmentSequence の番号と合わない。
     */
    public static int referencedSegmentNumber(Attributes ds, int frame) {
        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        if (pf != null && frame >= 0 && frame < pf.size()) {
            Attributes segId = pf.get(frame).getNestedDataset(Tag.SegmentIdentificationSequence);
            if (segId != null) return segId.getInt(Tag.ReferencedSegmentNumber, 0);
        }
        Sequence sh = ds.getSequence(Tag.SharedFunctionalGroupsSequence);
        if (sh != null && !sh.isEmpty()) {
            Attributes segId = sh.get(0).getNestedDataset(Tag.SegmentIdentificationSequence);
            if (segId != null) return segId.getInt(Tag.ReferencedSegmentNumber, 0);
        }
        return 0;
    }

    /** フレームの時相の番号（FrameContentSequence の Temporal Position Index。1 始まり）。無ければ null。 */
    public static Integer temporalPositionIndex(Attributes ds, int frame) {
        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        if (pf == null || frame < 0 || frame >= pf.size()) {
            return null;
        }
        Attributes fc = pf.get(frame).getNestedDataset(Tag.FrameContentSequence);
        int t = fc == null ? 0 : fc.getInt(Tag.TemporalPositionIndex, 0);
        return t > 0 ? t : null;
    }

    /** 読めない Label Map（区域の表が無いなど）は、面を持たないものとして扱う。理由は取り込みで出す。 */
    private static int[] labelsOf(Attributes ds) {
        try {
            return SegLabelMap.segmentNumbers(ds);
        } catch (IllegalArgumentException e) {
            return new int[0];
        }
    }

    /**
     * SEG ヘッダ群（{@link #isSegDataset} が true の Attributes。各々 NumberOfFrames/
     * PerFrameFunctionalGroupsSequence を保持していること）を per-frame 解析し、各セグメント=C・
     * 各スライス=Z の {@link SeriesLayout} に展開する。時相の番号が 2 種類以上あれば時相=T（番号 n が t=n-1）。SEG でなければ（空/Rows・Columns 欠落なら）null。
     */
    public static SeriesLayout layout(List<Attributes> segHeaders) {
        if (segHeaders == null || segHeaders.isEmpty()) {
            return null;
        }
        Attributes first = segHeaders.get(0);
        int rows = first.getInt(Tag.Rows, 0);
        int cols = first.getInt(Tag.Columns, 0);
        if (rows <= 0 || cols <= 0) {
            return null;
        }
        double[] iop = sharedIop(first);
        double[] ps = sharedPixelSpacing(first);
        if (ps == null) {
            // 画素間隔を共有の欄でなくフレームごとに書く SEG がある。落とすと、格子の違うマスクを画素番号で当ててしまう
            Sequence perFrame = first.getSequence(Tag.PerFrameFunctionalGroupsSequence);
            Attributes measures = perFrame == null || perFrame.isEmpty()
                    ? null : perFrame.get(0).getNestedDataset(Tag.PixelMeasuresSequence);
            ps = measures == null ? null : measures.getDoubles(Tag.PixelSpacing);
        }
        double pxRow = (ps != null && ps.length >= 2) ? ps[0] : 0;
        double pxCol = (ps != null && ps.length >= 2) ? ps[1] : 0;
        double nx = 0, ny = 0, nz = 1;
        if (iop != null && iop.length == 6) {
            double tnx = iop[1] * iop[5] - iop[2] * iop[4];
            double tny = iop[2] * iop[3] - iop[0] * iop[5];
            double tnz = iop[0] * iop[4] - iop[1] * iop[3];
            double len = Math.sqrt(tnx * tnx + tny * tny + tnz * tnz);
            if (len > 0) { nx = tnx / len; ny = tny / len; nz = tnz / len; }
        }

        record SF(String sop, int frame, double zpos, int segNum, double[] ipp, int time) {
        }
        List<SF> sfs = new ArrayList<>();
        for (Attributes ds : segHeaders) {
            String sop = ds.getString(Tag.SOPInstanceUID);
            if (sop == null || sop.isBlank()) {
                continue;
            }
            int nf = ds.getInt(Tag.NumberOfFrames, 1);
            Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
            // Label Map は 1 フレームに全区域が入るので、区域ごとの仮想フレーム（区域の順位 × フレーム数 + フレーム）に分ける
            int[] labels = SegLabelMap.is(ds) ? labelsOf(ds) : null;
            int planes = labels == null ? nf : labels.length * nf;
            for (int virtual = 0; virtual < planes; virtual++) {
                int i = virtual % nf;
                int segNum = labels == null ? referencedSegmentNumber(ds, i) : labels[virtual / nf];
                double[] ipp = null;
                if (pf != null && i < pf.size()) {
                    Attributes fr = pf.get(i);
                    Attributes pp = fr.getNestedDataset(Tag.PlanePositionSequence);
                    if (pp != null) {
                        double[] v = pp.getDoubles(Tag.ImagePositionPatient);
                        if (v != null && v.length >= 3) ipp = v;
                    }
                }
                double zpos = (ipp != null) ? (ipp[0] * nx + ipp[1] * ny + ipp[2] * nz) : i;
                Integer time = temporalPositionIndex(ds, i);
                sfs.add(new SF(sop, virtual, zpos, segNum, ipp, time == null ? 1 : time));
            }
        }
        if (sfs.isEmpty()) {
            return null;
        }
        // Z=スライス位置（量子化）、C=セグメント番号（昇順 rank）。
        TreeSet<Long> zKeys = new TreeSet<>();
        TreeSet<Integer> segSet = new TreeSet<>();
        for (SF s : sfs) { zKeys.add(Math.round(s.zpos() * 1000.0)); segSet.add(s.segNum()); }
        Map<Long, Integer> zIdx = new LinkedHashMap<>();
        int zi = 0;
        for (Long k : zKeys) zIdx.put(k, zi++);
        Map<Integer, Integer> cIdx = new LinkedHashMap<>();
        int ci = 0;
        for (Integer s : segSet) cIdx.put(s, ci++);
        int nZ = zKeys.size();
        int nC = segSet.size();

        List<SeriesLayout.Cell> cells = new ArrayList<>();
        Map<Integer, double[]> zToIpp = new TreeMap<>();
        boolean timed = sfs.stream().mapToInt(SF::time).distinct().count() > 1;
        int nT = timed ? sfs.stream().mapToInt(SF::time).max().orElse(1) : 1;
        for (SF s : sfs) {
            int z = zIdx.get(Math.round(s.zpos() * 1000.0));
            int c = cIdx.get(s.segNum());
            cells.add(new SeriesLayout.Cell(c, z, timed ? s.time() - 1 : 0, s.sop(), s.frame()));
            if (s.ipp() != null && !zToIpp.containsKey(z)) zToIpp.put(z, s.ipp());
        }
        List<SeriesLayout.ZSpatial> zSpatials = null;
        if (!zToIpp.isEmpty()) {
            zSpatials = new ArrayList<>();
            for (var e : zToIpp.entrySet()) {
                zSpatials.add(new SeriesLayout.ZSpatial(e.getKey(), e.getValue()));
            }
        }
        return new SeriesLayout(
                nZ, nC, nT, nC > 1 ? "Seg" : null, timed ? "Temporal" : null, cells,
                iop, pxRow, pxCol, cols, rows, zSpatials, first.getString(Tag.FrameOfReferenceUID),
                // SEG は展開後 8bit マスク（extractFrame が BINARY を 0/255 へ展開する）。
                // ヘッダの BitsAllocated=1 をそのまま返すと予測が過小になるため 8bit として返す。
                new SeriesLayout.PixelFormat(8, 0, 1, 1.0, 0.0),
                null);
    }

    /**
     * マルチフレーム DICOM（SEG/Enhanced、ピクセルデータ込みで読み込み済みの {@code ds}）の指定フレームを
     * 単一フレーム画像として返す。Label Map の {@code frame} は {@link #layout} の仮想フレーム番号で、
     * その区域だけの 0/255 の面を返す。フレーム単位の Deflate で縮めた画素は、そのフレームだけを伸長する。SEG BINARY(BitsAllocated=1) は {@link SegPixelLayout} で並びを判定して 8bit
     * マスク(0/255)へ展開（どの並びにも合わなければ null）、8/16bit はフレームブロックをそのままコピー。per-frame IPP・共有 IOP/PixelSpacing
     * を付与する。呼び出し側で転送構文が非圧縮であることを確認しておくこと。
     */
    public static byte[] extractFrame(Attributes ds, int frame) {
        return extractFrame(ds, frame, null, null, null);
    }

    /**
     * 幾何を外から与えられる版（NM 断層のように <b>per-frame の幾何をデータが持たない</b> 形式のため。
     * {@link NmFrameExpander} が使う）。null を渡した項目は従来どおりデータから拾う。
     *
     * @param ippOverride     そのフレームの ImagePositionPatient（null ならデータから）
     * @param iopOverride     ImageOrientationPatient（null ならデータから）
     * @param sliceThickness  スライス厚 [mm]（null なら書かない）
     */
    public static byte[] extractFrame(Attributes ds, int frame, double[] ippOverride,
            double[] iopOverride, Double sliceThickness) {
        int rows = ds.getInt(Tag.Rows, 0);
        int cols = ds.getInt(Tag.Columns, 0);
        int nf = ds.getInt(Tag.NumberOfFrames, 1);
        if (rows <= 0 || cols <= 0 || nf <= 0 || frame < 0) {
            return null;
        }
        boolean labelMap = SegLabelMap.is(ds);
        int[] labels = labelMap ? labelsOf(ds) : null;
        if (frame >= (labelMap ? (long) labels.length * nf : nf)) {
            return null;
        }
        // PixelData の中の何枚目か（Label Map は仮想フレーム）
        int stored = frame % nf;
        int bits = ds.getInt(Tag.BitsAllocated, 8);
        boolean encapsulated = SegFrameDeflate.isEncapsulated(ds);
        byte[] px;
        try {
            // 縮めてあるものは、そのフレームだけを伸長する（px はフレーム 1 枚）
            px = encapsulated ? SegFrameDeflate.frame(ds, stored) : ds.getBytes(Tag.PixelData);
        } catch (java.io.IOException | IllegalArgumentException e) {
            return null;
        }
        if (px == null) {
            return null;
        }
        int frameSize = rows * cols;
        boolean binary = (bits == 1) || labelMap;
        int outBits = binary ? 8 : bits;
        int inFrames = encapsulated ? 1 : nf;
        int inFrame = encapsulated ? 0 : stored;
        byte[] outPx;
        if (labelMap) {
            long bytes = (long) frameSize * (bits / 8);
            if (!SegLabelMap.supportedBits(ds) || px.length < bytes * inFrames) {
                return null;
            }
            int[] values;
            try {
                values = SegLabelMap.values(ds, px, (int) (bytes * inFrame), labels);
            } catch (SegLabelMap.UndeclaredValue e) {
                return null;
            }
            int segment = labels[frame / nf];
            outPx = new byte[frameSize];
            for (int p = 0; p < frameSize; p++) {
                if (values[p] == segment) outPx[p] = (byte) 255;
            }
        } else {
            // SEG は長さがどの並びにも合わなければ作らない（欠けた・ずれた面を出さない）。
            boolean packed = bits == 1 || (bits == 8 && isSegDataset(ds));
            SegPixelLayout layout = packed ? SegPixelLayout.detect(px, frameSize, inFrames, bits) : null;
            if (packed && layout == null) {
                return null;
            }
            if (bits == 1) {
                outPx = layout.plane01(px, inFrame, frameSize);
                for (int p = 0; p < frameSize; p++) {
                    if (outPx[p] != 0) outPx[p] = (byte) 255;
                }
            } else {
                int bps = Math.max(1, bits / 8);
                int off = inFrame * frameSize * bps;
                int len = frameSize * bps;
                outPx = new byte[len];
                int copy = Math.max(0, Math.min(len, px.length - off));
                if (off >= 0 && copy > 0) {
                    System.arraycopy(px, off, outPx, 0, copy);
                }
            }
        }

        double[] ipp = ippOverride != null ? ippOverride : perFrameIpp(ds, stored);
        double[] iop = iopOverride != null ? iopOverride : sharedIop(ds);
        double[] psp = sharedPixelSpacing(ds);

        Attributes out = new Attributes();
        out.setString(Tag.SOPClassUID, VR.UI, UID.SecondaryCaptureImageStorage);
        // ★ フレームごとに<b>決まった</b> UID にする（毎回ランダムだと、読み直すたびに別インスタンスに
        // 見え、ROI の復元やキャッシュが噛み合わない）。親 SOP ＋ フレーム番号で作り、64 文字を超える
        // 場合だけ従来どおり生成する。
        String parentSop = ds.getString(Tag.SOPInstanceUID);
        String derived = (parentSop == null || parentSop.isBlank()) ? null : parentSop + "." + (frame + 1);
        out.setString(Tag.SOPInstanceUID, VR.UI,
                (derived != null && derived.length() <= 64) ? derived : UIDUtils.createUID());
        out.setString(Tag.StudyInstanceUID, VR.UI, ds.getString(Tag.StudyInstanceUID));
        out.setString(Tag.SeriesInstanceUID, VR.UI, ds.getString(Tag.SeriesInstanceUID));
        out.setString(Tag.Modality, VR.CS, ds.getString(Tag.Modality, "OT"));
        // 焼き込みの有無は元のまま写す（送る前の確認が読む。無いものは足さない）
        out.addSelected(ds, new int[] { Tag.BurnedInAnnotation });
        out.setInt(Tag.Rows, VR.US, rows);
        out.setInt(Tag.Columns, VR.US, cols);
        out.setInt(Tag.SamplesPerPixel, VR.US, 1);
        out.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        out.setInt(Tag.BitsAllocated, VR.US, outBits);
        out.setInt(Tag.BitsStored, VR.US, outBits);
        out.setInt(Tag.HighBit, VR.US, outBits - 1);
        out.setInt(Tag.PixelRepresentation, VR.US, binary ? 0 : ds.getInt(Tag.PixelRepresentation, 0));
        out.setInt(Tag.InstanceNumber, VR.IS, stored + 1);
        if (ipp != null) out.setDouble(Tag.ImagePositionPatient, VR.DS, ipp);
        if (iop != null && iop.length == 6) out.setDouble(Tag.ImageOrientationPatient, VR.DS, iop);
        if (psp != null && psp.length >= 2) out.setDouble(Tag.PixelSpacing, VR.DS, psp);
        if (sliceThickness != null && sliceThickness > 0) {
            out.setDouble(Tag.SliceThickness, VR.DS, sliceThickness);
            out.setDouble(Tag.SpacingBetweenSlices, VR.DS, sliceThickness);
        }
        String forUid = ds.getString(Tag.FrameOfReferenceUID);
        if (forUid != null && !forUid.isBlank()) {
            out.setString(Tag.FrameOfReferenceUID, VR.UI, forUid);
        }
        if (binary) {
            out.setDouble(Tag.WindowCenter, VR.DS, 127.0);
            out.setDouble(Tag.WindowWidth, VR.DS, 255.0);
        } else {
            // 値の変換と窓が機能グループにしか無い画像（Enhanced）は、切り出し先の根へ写す。
            // MPR などは切り出した 1 枚だけを読むので、写さないと格納値のままになる。
            Attributes rescale = FunctionalGroupValues.rescale(ds, frame);
            Double rs = readNumeric(rescale, Tag.RescaleSlope);
            Double ri = readNumeric(rescale, Tag.RescaleIntercept);
            if (rs != null) out.setDouble(Tag.RescaleSlope, VR.DS, rs);
            if (ri != null) out.setDouble(Tag.RescaleIntercept, VR.DS, ri);
            if (rescale != ds) {
                out.addSelected(rescale, new int[] {Tag.RescaleType});
            }
            Attributes voi = FunctionalGroupValues.voi(ds, frame);
            if (voi != ds) {
                out.addSelected(voi, new int[] {Tag.WindowCenter, Tag.WindowWidth, Tag.VOILUTFunction});
            }
        }
        out.setBytes(Tag.PixelData, outBits > 8 ? VR.OW : VR.OB, outPx);

        try {
            ByteArrayOutputStream bos = new ByteArrayOutputStream(outPx.length + 4096);
            Attributes fmi = out.createFileMetaInformation(UID.ExplicitVRLittleEndian);
            try (org.dcm4che3.io.DicomOutputStream dos =
                         new org.dcm4che3.io.DicomOutputStream(bos, UID.ExplicitVRLittleEndian)) {
                dos.writeDataset(fmi, out);
            }
            return bos.toByteArray();
        } catch (java.io.IOException e) {
            return null;
        }
    }

    private static Double readNumeric(Attributes ds, int tag) {
        if (!ds.contains(tag)) {
            return null;
        }
        String s = ds.getString(tag);
        if (s == null) {
            return null;
        }
        s = s.trim();
        if (s.isEmpty()) {
            return null;
        }
        try {
            return Double.parseDouble(s);
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
