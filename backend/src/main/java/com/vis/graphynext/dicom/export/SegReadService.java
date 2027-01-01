/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.SegFrameDeflate;
import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.SegLabelMap;
import com.vis.graphynext.dicom.SegPixelLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomInputStream;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * DICOM SEG（BINARY/8bit FRACTIONAL と、Label Map の 8/16bit）読込。PerFrameFunctionalGroupsSequence を解析して
 * セグメント毎のフレーム（0/1 マスク平面）を DTO 化する（書込 {@link SegExportService} と対称。
 * `fw/mask-driven-pipelines-gap-analysis.md` 対応課題#2）。standalone/web 両対応
 * （{@link SegExportService} と同じ分岐方式。web モードでは {@link DicomStorageService} のローカル索引が
 * 空のため、これが無いと実在の SEG があっても常に空扱いになるバグになる。実機で発見・修正）。
 */
@Service
public class SegReadService {

    /** そのまま読める転送構文。ほかの圧縮は、フレーム単位の Deflate（{@link SegFrameDeflate}）だけを伸長して読む。 */
    private static final Set<String> NATIVE_TS = Set.of(
            UID.ImplicitVRLittleEndian, UID.ExplicitVRLittleEndian, UID.DeflatedExplicitVRLittleEndian);

    private final DicomStorageService storage;
    /** web モードのときだけ存在（WADO-RS 読込用）。standalone では null。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    public SegReadService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this.storage = storage;
        this.webProvider = webProvider;
    }

    /** 指定 SEG シリーズのセグメント/フレーム群を読む。SEG でなければ null。 */
    public SegImportResult read(String studyUid, String seriesUid) throws IOException {
        return read(studyUid, seriesUid, (Set<Integer>) null);
    }

    /**
     * 指定したセグメント番号のマスクだけを読む。全身モデルの SEG（80 セグメント超）は全部を 1 本の
     * JSON にすると 1 GB に近づき、ブラウザの文字列の上限を超えるので、呼び出し側が分けて取れるようにする。
     * {@code only} が null なら全部。Base64 に組み立てる前に絞る。
     */
    public SegImportResult read(String studyUid, String seriesUid, Set<Integer> only) throws IOException {
        return read(studyUid, seriesUid, only, null);
    }

    /**
     * {@code sopUid} の SEG を読む。null はシリーズに SEG が 1 件のときだけ使える（2 件以上を黙って
     * 1 件にしたり、混ぜたりしない）。
     */
    public SegImportResult read(String studyUid, String seriesUid, Set<Integer> only, String sopUid)
            throws IOException {
        List<Entry> entries = entries(studyUid, seriesUid, sopUid);
        if (sopUid == null && entries.size() > 1) {
            throw new IllegalArgumentException("シリーズに SEG が " + entries.size() + " 件あります。instance を指定してください");
        }
        return entries.isEmpty() ? null : parse(entries.get(0), false, only);
    }

    /** シリーズ内の SEG の一覧（作成日時の順）。画素は読まない。 */
    public List<SegInstance> instances(String studyUid, String seriesUid) throws IOException {
        List<SegInstance> out = new ArrayList<>();
        for (Entry e : entries(studyUid, seriesUid)) {
            Attributes ds = e.header();
            Sequence segs = ds.getSequence(Tag.SegmentSequence);
            boolean created = ds.getString(Tag.InstanceCreationDate) != null;
            out.add(new SegInstance(
                    ds.getString(Tag.SOPInstanceUID),
                    firstNonBlank(ds.getString(Tag.SeriesDescription), ds.getString(Tag.ContentLabel), "SEG"),
                    ds.getString(created ? Tag.InstanceCreationDate : Tag.ContentDate),
                    ds.getString(created ? Tag.InstanceCreationTime : Tag.ContentTime),
                    segs == null ? 0 : segmentCount(ds)));
        }
        out.sort(java.util.Comparator.comparing((SegInstance i) -> Objects.toString(i.date(), "")
                + Objects.toString(i.time(), "")));
        return out;
    }

    /** シリーズ内の SEG を 1 件ずつ読んだ見出し（マスク平面は空）。1 件でも読めなければ例外。 */
    public List<SegImportResult> readEachSegments(String studyUid, String seriesUid) throws IOException {
        List<SegImportResult> out = new ArrayList<>();
        for (Entry e : entries(studyUid, seriesUid)) {
            out.add(parse(e, true, null));
        }
        return out;
    }

    /**
     * セグメントの見出しだけを読む（マスク平面は返さない）。
     *
     * <p>「どのセグメントを使うか選ばせたい」だけの画面のためのもの。マスク本体は
     * 1 セグメント 512×512 × スライス数の Base64 になり、4 セグメントの SEG では数十 MB になる。
     * 名前を出すためだけにそれを運ぶのは重すぎるので、平面を組み立てずに返す。
     *
     * <p>シリーズに SEG が複数あれば、シリーズ表示のチャンネル（{@link SegFrameExpander#layout}）と同じく
     * セグメント番号ごとにまとめる。
     */
    public SegImportResult readSegments(String studyUid, String seriesUid) throws IOException {
        return merge(readEachSegments(studyUid, seriesUid));
    }

    /** {@code sopUid} の SEG の見出し。null は {@link #readSegments(String, String)}。 */
    public SegImportResult readSegments(String studyUid, String seriesUid, String sopUid) throws IOException {
        if (sopUid == null) {
            return readSegments(studyUid, seriesUid);
        }
        List<Entry> entries = entries(studyUid, seriesUid, sopUid);
        return entries.isEmpty() ? null : parse(entries.get(0), true, null);
    }

    private static SegImportResult merge(List<SegImportResult> all) {
        if (all.size() <= 1) {
            return all.isEmpty() ? null : all.get(0);
        }
        Map<Integer, SegImportResult.Segment> byNumber = new java.util.TreeMap<>();
        for (SegImportResult r : all) {
            for (SegImportResult.Segment s : r.segments()) {
                byNumber.merge(s.number(), s, (a, b) -> new SegImportResult.Segment(a.number(),
                        a.label().equals(b.label()) ? a.label() : a.label() + " / " + b.label(),
                        a.color(), a.description(), a.frames(), a.frameCount() + b.frameCount()));
            }
        }
        return new SegImportResult(all.get(0).rows(), all.get(0).columns(), List.copyOf(byNumber.values()),
                all.get(0).frameOfReferenceUid());
    }

    private static String firstNonBlank(String... values) {
        for (String v : values) {
            if (v != null && !v.isBlank()) return v.trim();
        }
        return "";
    }

    /** 一覧に出す区域の数。Label Map の背景は数えない。 */
    private static int segmentCount(Attributes ds) {
        if (SegLabelMap.is(ds)) {
            try {
                return SegLabelMap.segmentNumbers(ds).length;
            } catch (IllegalArgumentException e) {
                // 読めない理由は、読み込むときに出す
            }
        }
        return ds.getSequence(Tag.SegmentSequence).size();
    }

    /** SEG 1 件。{@code header} は画素の前まで。{@code loader} は画素まで読む。 */
    private record Entry(Attributes header, Loader loader) {
    }

    @FunctionalInterface
    private interface Loader {
        Attributes load() throws IOException;
    }

    private List<Entry> entries(String studyUid, String seriesUid) throws IOException {
        return entries(studyUid, seriesUid, null);
    }

    /**
     * シリーズ内の SEG（{@code onlySop} があればその 1 件）。web モードは WADO-RS で Part-10 本体を取得して、
     * standalone と同じ解析に合流する。
     */
    private List<Entry> entries(String studyUid, String seriesUid, String onlySop) throws IOException {
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        List<Entry> out = new ArrayList<>();
        if (web != null) {
            List<Attributes> instances = web.searchInstances(studyUid, seriesUid, Map.of());
            for (Attributes inst : instances) {
                String sopUid = inst.getString(Tag.SOPInstanceUID);
                if (sopUid == null || sopUid.isBlank() || onlySop != null && !onlySop.equals(sopUid)) {
                    continue;
                }
                byte[] dicom = web.retrieveInstance(studyUid, seriesUid, sopUid);
                if (dicom == null) {
                    continue;
                }
                Attributes header;
                try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(dicom))) {
                    header = in.readDataset(-1, Tag.PixelData);
                }
                if (SegFrameExpander.isSegDataset(header)) {
                    // 読むのが 1 件なら取得した本体を使う。複数なら読むときに取り直す（件数ぶんの画素を同時に持たない）
                    byte[] kept = onlySop != null || instances.size() == 1 ? dicom : null;
                    out.add(new Entry(header, () -> {
                        byte[] again = kept != null ? kept : web.retrieveInstance(studyUid, seriesUid, sopUid);
                        if (again == null) {
                            throw new IOException("SEG を取得できません: " + sopUid);
                        }
                        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(again))) {
                            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
                            return readNative(in);
                        }
                    }));
                }
            }
            return out;
        }
        for (Path f : storage.resolveFiles(studyUid, List.of(seriesUid))) {
            Attributes header;
            try (DicomInputStream in = new DicomInputStream(f.toFile())) {
                header = in.readDataset(-1, Tag.PixelData);
            }
            if (SegFrameExpander.isSegDataset(header)
                    && (onlySop == null || onlySop.equals(header.getString(Tag.SOPInstanceUID)))) {
                out.add(new Entry(header, () -> {
                    try (DicomInputStream in = new DicomInputStream(f.toFile())) {
                        in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
                        return readNative(in);
                    }
                }));
            }
        }
        return out;
    }

    private static Attributes readNative(DicomInputStream in) throws IOException {
        Attributes ds = in.readDataset(-1, -1);
        String ts = in.getTransferSyntax();
        if (SegFrameDeflate.is(ts)) {
            try {
                SegFrameDeflate.inflate(ds);
            } catch (IllegalArgumentException e) {
                throw new SegRejectedException(SegRejectedException.DEFLATE, e.getMessage());
            }
        } else if (ts != null && !NATIVE_TS.contains(ts)) {
            throw new SegRejectedException(SegRejectedException.COMPRESSED,
                    "圧縮転送構文の SEG は未対応です (ts=" + ts + ")");
        }
        return ds;
    }

    private SegImportResult parse(Entry entry, boolean metadataOnly, Set<Integer> only) throws IOException {
        Attributes ds = entry.loader().load();
        int rows = ds.getInt(Tag.Rows, 0);
        int cols = ds.getInt(Tag.Columns, 0);
        int nf = ds.getInt(Tag.NumberOfFrames, 1);
        int bits = ds.getInt(Tag.BitsAllocated, 1);
        if (rows <= 0 || cols <= 0) {
            throw new IllegalArgumentException("SEG に Rows/Columns がありません");
        }
        boolean labelMap = SegLabelMap.is(ds);
        if (labelMap ? !SegLabelMap.supportedBits(ds) : bits != 1 && bits != 8) {
            throw new SegRejectedException(SegRejectedException.BITS, "BitsAllocated=" + bits + " の SEG は未対応です（"
                    + (labelMap ? "Label Map は 8 or 16" : "1 or 8") + " のみ）");
        }
        byte[] px = ds.getBytes(Tag.PixelData);
        if (px == null) {
            throw new IllegalArgumentException("SEG に PixelData がありません");
        }
        int frameSize = rows * cols;
        int[] labels = null;
        SegPixelLayout layout = null;
        if (labelMap) {
            try {
                labels = SegLabelMap.segmentNumbers(ds);
            } catch (IllegalArgumentException e) {
                throw new SegRejectedException(SegRejectedException.LABEL_VALUE, e.getMessage());
            }
            long need = (long) frameSize * nf * (bits / 8);
            if (px.length != need && px.length != need + (need & 1)) {
                throw new SegRejectedException(need + (need & 1), px.length);
            }
        } else {
            layout = SegPixelLayout.detect(px, frameSize, nf, bits);
            if (layout == null) {
                long expected = SegPixelLayout.expectedBytes(frameSize, nf, bits);
                throw new SegRejectedException(expected, px.length);
            }
        }
        String sharedSop = singleSharedSource(ds);
        double[] sharedIpp = sharedPosition(ds);

        // SegmentSequence → 番号ごとのラベル/色/説明。
        Map<Integer, String> names = new HashMap<>();
        Map<Integer, int[]> colors = new HashMap<>();
        Map<Integer, String> descriptions = new HashMap<>();
        Sequence segSeq = ds.getSequence(Tag.SegmentSequence);
        if (segSeq != null) {
            for (Attributes it : segSeq) {
                int num = it.getInt(Tag.SegmentNumber, -1);
                names.put(num, it.getString(Tag.SegmentLabel));
                descriptions.put(num, it.getString(Tag.SegmentDescription));
                int[] cielab = it.getInts(Tag.RecommendedDisplayCIELabValue);
                if (cielab != null && cielab.length >= 3) {
                    colors.put(num, cieLabToRgb(cielab[0], cielab[1], cielab[2]));
                }
            }
        }

        if (labelMap && "PALETTE COLOR".equals(ds.getString(Tag.PhotometricInterpretation))) {
            for (int n : labels) {
                int[] rgb = paletteRgb(ds, n);
                if (rgb != null) colors.put(n, rgb);
            }
        }

        Sequence pf = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence);
        Map<Integer, List<SegImportResult.Frame>> framesBySeg = new LinkedHashMap<>();
        Map<Integer, Integer> frameCounts = new HashMap<>();
        // Label Map の見出しは、宣言された区域をそのまま並べる（シリーズ表示のチャンネルと番号の順をそろえる）
        if (metadataOnly && labelMap) {
            for (int n : labels) {
                if (only == null || only.contains(n)) framesBySeg.put(n, new ArrayList<>());
            }
        }
        for (int i = 0; i < nf; i++) {
            Attributes fr = (pf != null && i < pf.size()) ? pf.get(i) : null;
            // このフレームが持つ面。今の形式は 1 区域、Label Map は画素にある区域ごと
            Map<Integer, byte[]> planes = labelMap
                    ? labelPlanes(ds, px, i, labels, only)
                    : binaryPlane(ds, px, i, frameSize, layout, only);
            if (planes.isEmpty()) continue; // 前景ゼロのフレームは出さない（export と対称）
            String refSop = null;
            List<Integer> refFrames = null;
            if (fr != null) {
                Attributes deriv = fr.getNestedDataset(Tag.DerivationImageSequence);
                if (deriv != null) {
                    Attributes src = deriv.getNestedDataset(Tag.SourceImageSequence);
                    if (src != null) {
                        refSop = src.getString(Tag.ReferencedSOPInstanceUID);
                        int[] numbers = src.getInts(Tag.ReferencedFrameNumber);
                        if (numbers != null && numbers.length > 0) {
                            refFrames = java.util.Arrays.stream(numbers).boxed().toList();
                        }
                    }
                }
            }
            boolean shared = refSop == null && sharedSop != null;
            if (shared) refSop = sharedSop;
            double[] ipp = SegFrameExpander.perFrameIpp(ds, i);
            if (ipp == null) ipp = sharedIpp;
            for (var plane : planes.entrySet()) {
                List<SegImportResult.Frame> frames =
                        framesBySeg.computeIfAbsent(plane.getKey(), k -> new ArrayList<>());
                frameCounts.merge(plane.getKey(), 1, Integer::sum);
                if (metadataOnly) {
                    continue; // セグメントが存在することだけ分かればよい（平面は運ばない）
                }
                frames.add(new SegImportResult.Frame(refSop, ipp,
                        Base64.getEncoder().encodeToString(plane.getValue()), shared, refFrames,
                        frameDoubles(ds, fr, Tag.PlaneOrientationSequence, Tag.ImageOrientationPatient, 6),
                        frameDoubles(ds, fr, Tag.PixelMeasuresSequence, Tag.PixelSpacing, 2),
                        SegFrameExpander.temporalPositionIndex(ds, i)));
            }
        }

        List<SegImportResult.Segment> segments = new ArrayList<>();
        for (var e : framesBySeg.entrySet()) {
            int num = e.getKey();
            segments.add(new SegImportResult.Segment(
                    num, names.getOrDefault(num, "Segment " + num), colors.get(num),
                    descriptions.get(num), e.getValue(), frameCounts.getOrDefault(num, 0)));
        }
        // セグメント番号の昇順。SeriesLayout の C はこの順の rank なので（SegFrameExpander）、
        // 「i 番目のセグメント = チャンネル i」で読み替えられる状態にして返す。
        segments.sort(java.util.Comparator.comparingInt(SegImportResult.Segment::number));
        return new SegImportResult(rows, cols, segments, ds.getString(Tag.FrameOfReferenceUID));
    }

    private static Map<Integer, byte[]> binaryPlane(Attributes ds, byte[] px, int frame, int frameSize,
            SegPixelLayout layout, Set<Integer> only) {
        int segNum = SegFrameExpander.referencedSegmentNumber(ds, frame);
        if (only != null && !only.contains(segNum)) return Map.of(); // 指定外のセグメントは平面も作らない
        byte[] plane = layout.plane01(px, frame, frameSize);
        for (byte b : plane) {
            if (b != 0) return Map.of(segNum, plane);
        }
        return Map.of();
    }

    /** Label Map の 1 フレームを、区域番号ごとの 0/1 の平面に分ける（番号の昇順）。 */
    private static Map<Integer, byte[]> labelPlanes(Attributes ds, byte[] px, int frame, int[] numbers,
            Set<Integer> only) {
        int frameSize = ds.getInt(Tag.Rows, 0) * ds.getInt(Tag.Columns, 0);
        int[] values;
        try {
            values = SegLabelMap.values(ds, px, frame * frameSize * (ds.getInt(Tag.BitsAllocated, 8) / 8), numbers);
        } catch (SegLabelMap.UndeclaredValue e) {
            throw new SegRejectedException(SegRejectedException.LABEL_VALUE, e.getMessage());
        }
        Map<Integer, byte[]> out = new java.util.TreeMap<>();
        int last = 0;
        byte[] plane = null;
        for (int p = 0; p < frameSize; p++) {
            int v = values[p];
            if (v == 0) continue;
            if (v != last) {
                last = v;
                plane = only != null && !only.contains(v) ? null : out.computeIfAbsent(v, k -> new byte[frameSize]);
            }
            if (plane != null) plane[p] = 1;
        }
        return out;
    }

    /** パレットの {@code value} の色（0..255）。表が無ければ null。 */
    private static int[] paletteRgb(Attributes ds, int value) throws IOException {
        int[] rgb = new int[3];
        int[][] tags = {
            {Tag.RedPaletteColorLookupTableDescriptor, Tag.RedPaletteColorLookupTableData},
            {Tag.GreenPaletteColorLookupTableDescriptor, Tag.GreenPaletteColorLookupTableData},
            {Tag.BluePaletteColorLookupTableDescriptor, Tag.BluePaletteColorLookupTableData}};
        for (int c = 0; c < 3; c++) {
            int[] d = ds.getInts(tags[c][0]);
            byte[] data = ds.getBytes(tags[c][1]);
            if (d == null || d.length < 3 || data == null || data.length == 0) return null;
            int entries = (d[0] & 0xffff) == 0 ? 65536 : d[0] & 0xffff;
            int i = Math.max(0, Math.min(entries - 1, value - (d[1] & 0xffff)));
            if (d[2] == 8 && data.length < 2 * entries) {
                if (i >= data.length) return null;
                rgb[c] = data[i] & 0xff;
            } else {
                if (2 * i + 1 >= data.length) return null;
                int word = (data[2 * i] & 0xff) | (data[2 * i + 1] & 0xff) << 8;
                rgb[c] = d[2] == 8 ? word & 0xff : word >> 8;
            }
        }
        return rgb;
    }

    /** 機能グループの数値。フレームごと → 共有の順に見て、どちらにも無ければ null。 */
    private static double[] frameDoubles(Attributes ds, Attributes frame, int sequence, int tag, int size) {
        for (Attributes group : new Attributes[] {frame, ds.getNestedDataset(Tag.SharedFunctionalGroupsSequence)}) {
            Attributes item = group == null ? null : group.getNestedDataset(sequence);
            double[] v = item == null ? null : item.getDoubles(tag);
            if (v != null && v.length >= size) return v;
        }
        return null;
    }

    /**
     * 共有の欄の参照元。全項目を通して 1 件に決まるときだけ返す（複数あると、どのフレームがどれかは
     * 決まっていない）。
     */
    private static String singleSharedSource(Attributes ds) {
        Attributes shared = ds.getNestedDataset(Tag.SharedFunctionalGroupsSequence);
        Sequence derivations = shared == null ? null : shared.getSequence(Tag.DerivationImageSequence);
        if (derivations == null) return null;
        Set<String> sops = new java.util.HashSet<>();
        for (Attributes d : derivations) {
            Sequence sources = d.getSequence(Tag.SourceImageSequence);
            if (sources == null) continue;
            for (Attributes src : sources) sops.add(src.getString(Tag.ReferencedSOPInstanceUID));
        }
        return sops.size() == 1 ? sops.iterator().next() : null;
    }

    /** 共有の欄の位置（全フレームが同じ面の SEG）。無ければ null。 */
    private static double[] sharedPosition(Attributes ds) {
        Attributes shared = ds.getNestedDataset(Tag.SharedFunctionalGroupsSequence);
        Attributes pp = shared == null ? null : shared.getNestedDataset(Tag.PlanePositionSequence);
        double[] v = pp == null ? null : pp.getDoubles(Tag.ImagePositionPatient);
        return v != null && v.length >= 3 ? v : null;
    }

    /** DICOM RecommendedDisplayCIELabValue（各 0..65535, [L*,a*,b*]）→ sRGB(0..255)。
     * {@link SegExportService#rgbToCieLab} の逆変換。 */
    static int[] cieLabToRgb(int li, int ai, int bi) {
        double lStar = li * 100.0 / 65535.0;
        double aStar = ai * 255.0 / 65535.0 - 128.0;
        double bStar = bi * 255.0 / 65535.0 - 128.0;
        double fy = (lStar + 16.0) / 116.0;
        double fx = fy + aStar / 500.0;
        double fz = fy - bStar / 200.0;
        double x = 0.95047 * finv(fx);
        double y = 1.0 * finv(fy);
        double z = 1.08883 * finv(fz);
        double r = x * 3.2406 + y * -1.5372 + z * -0.4986;
        double g = x * -0.9689 + y * 1.8758 + z * 0.0415;
        double b = x * 0.0557 + y * -0.2040 + z * 1.0570;
        return new int[] { clamp255(linearToSrgb(r)), clamp255(linearToSrgb(g)), clamp255(linearToSrgb(b)) };
    }

    private static double finv(double t) {
        double t3 = t * t * t;
        return t3 > 0.008856 ? t3 : (t - 16.0 / 116.0) / 7.787;
    }

    private static int linearToSrgb(double c) {
        double v = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1.0 / 2.4) - 0.055;
        return (int) Math.round(v * 255.0);
    }

    private static int clamp255(int v) {
        return v < 0 ? 0 : (v > 255 ? 255 : v);
    }
}
