/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.AiAlgorithm;
import com.vis.graphynext.dicom.EquipmentIdentity;
import com.vis.graphynext.dicom.SegFrameDeflate;
import com.vis.graphynext.dicom.SegLabelMap;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.tracking.TrackingUidService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.dcm4che3.io.DicomOutputStream;
import org.dcm4che3.util.UIDUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * マスク（labelmap）→ DICOM SEG（BINARY か Label Map。画素はフレーム単位の Deflate で縮められる）書き出し。GRAPHY の SegWriter を移植（dcm4che 直 Attributes）。
 * 参照シリーズのヘッダから患者/検査を継承し、Shared/PerFrame FunctionalGroups と LSB-first ビットパック
 * PixelData を組み、保管庫へ ingest する。読込（`DicomStorageService.segLayoutIfApplicable`）と対称。
 */
@Service
public class SegExportService {

    private static final Logger log = LoggerFactory.getLogger(SegExportService.class);

    /** プラグイン出力の SeriesDescription 接頭辞（派生シリーズ・SR・RTDOSE と揃える）。 */
    static final String PLUGIN_PREFIX = "[Plugin] ";

    private final DicomStorageService storage;
    /** web モードのときだけ存在（STOW-RS 書き戻し用）。standalone では null。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    /** 追跡 UID の記録。null（単体テストなど）のときは、追跡 UID を省略したセグメントに追跡 ID・UID を書かない。 */
    private final TrackingUidService tracking;

    public SegExportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this(storage, webProvider, null);
    }

    @Autowired
    public SegExportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider,
                            TrackingUidService tracking) {
        this.storage = storage;
        this.webProvider = webProvider;
        this.tracking = tracking;
    }

    public record Result(String seriesInstanceUid, String sopInstanceUid) {
    }

    public Result export(SegExportRequest req) throws IOException {
        validate(req);
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        // 参照シリーズ属性テンプレート: standalone はローカル、web は WADO-RS /metadata の先頭インスタンス。
        Attributes tmpl;
        // 参照フレーム番号を書くのは、参照元が複数フレームの画像のときだけ（番号を受け取ったときだけ調べる）。
        boolean numbered = hasFrameNumbers(req);
        Set<String> multiFrameSops = new java.util.HashSet<>();
        if (web != null) {
            List<Attributes> metas = web.seriesMetadata(req.studyInstanceUid(), req.seriesInstanceUid());
            if (metas.isEmpty()) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (web, study="
                        + req.studyInstanceUid() + ", series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = metas.get(0);
            if (numbered) {
                metas.forEach(m -> addIfMultiFrame(multiFrameSops, m));
            }
        } else {
            List<Path> srcFiles = storage.resolveFiles(req.studyInstanceUid(), List.of(req.seriesInstanceUid()));
            if (srcFiles.isEmpty()) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (study=" + req.studyInstanceUid()
                        + ", series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = readHeader(srcFiles.get(0));
            if (numbered) {
                for (Path f : srcFiles) {
                    addIfMultiFrame(multiFrameSops, readHeader(f));
                }
            }
        }

        final int rows = req.rows();
        final int cols = req.columns();
        final int frameSize = rows * cols;

        // ラベルの平面（H64）なら、ラベルごとのセグメントとフレームに展開する（平面はデコードして 1 回だけ持つ）
        LabelExpansion labels = req.labelPlanes() != null ? expandLabelPlanes(req.labelPlanes(), frameSize) : null;
        // PerFrame の順序でフレームを平坦化（bit-pack と同順）。
        final List<SegExportRequest.Segment> segs = labels != null ? labels.segments() : req.segments();
        int totalFrames = 0;
        for (SegExportRequest.Segment s : segs) {
            totalFrames += s.frames() != null ? s.frames().size() : 0;
        }
        if (totalFrames == 0) {
            throw new IllegalArgumentException("非空フレームがありません");
        }

        String newSeriesUid = UIDUtils.createUID();
        String newSopUid = UIDUtils.createUID();
        String dimOrgUid = UIDUtils.createUID();

        Attributes a = new Attributes();
        // 患者・検査を参照シリーズから継承。
        for (int tag : new int[] { Tag.PatientID, Tag.PatientName, Tag.PatientBirthDate, Tag.PatientSex,
                Tag.StudyInstanceUID, Tag.StudyDate, Tag.StudyTime, Tag.StudyID, Tag.AccessionNumber,
                Tag.ReferringPhysicianName, Tag.StudyDescription }) {
            copyTag(tmpl, a, tag);
        }
        // copyTag は参照側の文字集合で読んだ文字列を渡すので、書き出しは UTF-8 に固定する
        // （未指定だと日本語のセグメント名・患者名が "?" になる）。
        a.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 192");
        // SEG 本体属性。
        final boolean labelMap = SegExportRequest.FORMAT_LABELMAP.equals(req.format());
        final boolean deflate = Boolean.TRUE.equals(req.deflate());
        a.setString(Tag.SOPClassUID, VR.UI, labelMap ? UID.LabelMapSegmentationStorage : UID.SegmentationStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, newSopUid);
        a.setString(Tag.Modality, VR.CS, "SEG");
        EquipmentIdentity.apply(a, true);
        a.setString(Tag.SeriesInstanceUID, VR.UI, newSeriesUid);
        a.setInt(Tag.SeriesNumber, VR.IS, tmpl.getInt(Tag.SeriesNumber, 0) + 5000);
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        a.setString(Tag.SeriesDescription, VR.LO, seriesDescription(req));
        a.setString(Tag.ImageType, VR.CS, "DERIVED", "PRIMARY");
        a.setString(Tag.SegmentationType, VR.CS, labelMap ? "LABELMAP" : "BINARY");
        a.setString(Tag.ContentLabel, VR.CS, "SEG");
        a.setString(Tag.ContentDescription, VR.LO, "GRAPHY-Next Segmentation");
        a.setString(Tag.ContentCreatorName, VR.PN, "GRAPHY-Next");
        copyTag(tmpl, a, Tag.ContentDate);
        copyTag(tmpl, a, Tag.ContentTime);
        // 同じシリーズから作った版を、取り込みの一覧で見分けられるようにする（上の 2 つは元画像の値）。
        a.setDate(Tag.InstanceCreationDateAndTime, new java.util.Date());
        // プラグイン出力は機械可読な出所も残す（一覧の接頭辞と二重に明示する）。
        SegExportRequest.Producer producer = req.producer();
        if (producer != null) {
            Attributes eq = new Attributes(4);
            eq.setString(Tag.Manufacturer, VR.LO, "GRAPHY-Next plugin");
            eq.setString(Tag.ManufacturerModelName, VR.LO,
                    producer.name() != null && !producer.name().isBlank() ? producer.name() : producer.id());
            eq.setString(Tag.SoftwareVersions, VR.LO, producer.version() != null ? producer.version() : "");
            eq.setString(Tag.ContributionDescription, VR.ST,
                    "Segmentation produced by plugin " + producer.id());
            a.newSequence(Tag.ContributingEquipmentSequence, 1).add(eq);
        }
        if (req.frameOfReferenceUID() != null && !req.frameOfReferenceUID().isBlank()) {
            a.setString(Tag.FrameOfReferenceUID, VR.UI, req.frameOfReferenceUID());
        }
        // 画素属性（BINARY = 1bit。Label Map は区域の番号が入る 8 か 16bit）。
        final int bits = !labelMap ? 1 : segs.stream().mapToInt(SegExportRequest.Segment::number).max().orElse(0) > 255 ? 16 : 8;
        a.setInt(Tag.SamplesPerPixel, VR.US, 1);
        a.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        a.setInt(Tag.Rows, VR.US, rows);
        a.setInt(Tag.Columns, VR.US, cols);
        a.setInt(Tag.BitsAllocated, VR.US, bits);
        a.setInt(Tag.BitsStored, VR.US, bits);
        a.setInt(Tag.HighBit, VR.US, bits - 1);
        if (labelMap) {
            a.setInt(Tag.PixelPaddingValue, VR.US, 0); // 番号 0 を背景とする
            a.setString(Tag.SegmentsOverlap, VR.CS, "NO");
        }
        a.setInt(Tag.PixelRepresentation, VR.US, 0);
        a.setString(Tag.LossyImageCompression, VR.CS, "00");

        // 時相の番号を持つ書き出しは、次元に時相を足す（segment#, 時相, IPP）。全フレームにそろっていなければ断る。
        long timed = segs.stream().flatMap(s -> s.frames().stream())
                .filter(f -> f.temporalPositionIndex() != null).count();
        if (timed != 0 && (timed != totalFrames || segs.stream().flatMap(s -> s.frames().stream())
                .anyMatch(f -> f.temporalPositionIndex() < 1))) {
            throw new IllegalArgumentException("temporalPositionIndex は全フレームに 1 以上の値で指定してください");
        }

        // DimensionOrganization / DimensionIndex（segment#, IPP）。
        Sequence dimOrg = a.newSequence(Tag.DimensionOrganizationSequence, 1);
        Attributes dimOrgItem = new Attributes();
        dimOrgItem.setString(Tag.DimensionOrganizationUID, VR.UI, dimOrgUid);
        dimOrg.add(dimOrgItem);
        Sequence dimIdx = a.newSequence(Tag.DimensionIndexSequence, 3);
        if (!labelMap) {
            dimIdx.add(dimIndexItem(dimOrgUid, Tag.ReferencedSegmentNumber, Tag.SegmentIdentificationSequence));
        }
        if (timed > 0) {
            dimIdx.add(dimIndexItem(dimOrgUid, Tag.TemporalPositionIndex, Tag.FrameContentSequence));
        }
        dimIdx.add(dimIndexItem(dimOrgUid, Tag.ImagePositionPatient, Tag.PlanePositionSequence));

        // SegmentSequence。
        Sequence segSeq = a.newSequence(Tag.SegmentSequence, segs.size() + 1);
        if (labelMap) {
            segSeq.add(backgroundItem());
        }
        for (SegExportRequest.Segment s : segs) {
            segSeq.add(segmentItem(s, req));
        }

        // 向きと PixelMeasures は、全フレームで同じものだけを共有の欄に書く（共有の欄は「全フレームの値」を意味する）。
        FrameGeometries geometries = FrameGeometries.of(req, segs);
        Sequence shared = a.newSequence(Tag.SharedFunctionalGroupsSequence, 1);
        Attributes sharedItem = new Attributes();
        if (geometries.sameOrientation()) {
            putOrientation(sharedItem, geometries.first());
        }
        if (geometries.sameMeasures()) {
            putMeasures(sharedItem, geometries.first(), req.spacingBetweenSlices());
        }
        shared.add(sharedItem);

        // PerFrameFunctionalGroupsSequence ＋ PixelData。
        String srcClassUid = tmpl.getString(Tag.SOPClassUID);
        Set<String> refSops = new LinkedHashSet<>();
        final int frameCount;
        if (labelMap) {
            frameCount = writeLabelMap(a, req, segs, labels, geometries, frameSize, bits, srcClassUid, multiFrameSops,
                    refSops);
        } else {
            writeBinary(a, req, segs, labels, geometries, totalFrames, frameSize, srcClassUid, multiFrameSops, refSops);
            frameCount = totalFrames;
        }
        a.setInt(Tag.NumberOfFrames, VR.IS, frameCount);
        if (deflate) {
            SegFrameDeflate.deflate(a);
        }

        // ReferencedSeriesSequence（参照元シリーズと全参照インスタンス）。
        if (!refSops.isEmpty()) {
            Sequence refSeries = a.newSequence(Tag.ReferencedSeriesSequence, 1);
            Attributes rsItem = new Attributes();
            rsItem.setString(Tag.SeriesInstanceUID, VR.UI, req.seriesInstanceUid());
            Sequence refInst = rsItem.newSequence(Tag.ReferencedInstanceSequence, refSops.size());
            for (String sop : refSops) {
                Attributes ri = new Attributes();
                if (srcClassUid != null) ri.setString(Tag.ReferencedSOPClassUID, VR.UI, srcClassUid);
                ri.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
                refInst.add(ri);
            }
            refSeries.add(rsItem);
        }

        String transferSyntax = deflate ? UID.DeflatedImageFrameCompression : UID.ExplicitVRLittleEndian;
        if (web != null) {
            if (deflate) {
                web.storeDatasets(List.of(a), transferSyntax);
            } else {
                web.storeDatasets(List.of(a)); // STOW-RS で PACS へ保存
            }
        } else {
            ingest(a, transferSyntax);
        }
        log.info("DICOM SEG exported: series={} sop={} frames={} segments={} from {}",
                newSeriesUid, newSopUid, frameCount, segs.size(), req.seriesInstanceUid());
        return new Result(newSeriesUid, newSopUid);
    }

    // --- helpers ---

    private static boolean hasFrameNumbers(SegExportRequest req) {
        if (req.labelPlanes() != null) {
            return req.labelPlanes().planes() != null
                    && req.labelPlanes().planes().stream().anyMatch(p -> p.frameNumber() != null);
        }
        return req.segments().stream()
                .anyMatch(s -> s.frames() != null && s.frames().stream().anyMatch(f -> f.frameNumber() != null));
    }

    private static void addIfMultiFrame(Set<String> sops, Attributes header) {
        if (header.getInt(Tag.NumberOfFrames, 1) > 1) {
            sops.add(header.getString(Tag.SOPInstanceUID));
        }
    }

    private void validate(SegExportRequest req) {
        if (req.format() != null && !SegExportRequest.FORMAT_BINARY.equals(req.format())
                && !SegExportRequest.FORMAT_LABELMAP.equals(req.format())) {
            throw new IllegalArgumentException("format は BINARY か LABELMAP です (got=" + req.format() + ")");
        }
        if (req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()
                || req.seriesInstanceUid() == null || req.seriesInstanceUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid / seriesInstanceUid は必須です");
        }
        if (req.rows() <= 0 || req.columns() <= 0) {
            throw new IllegalArgumentException("rows / columns が不正です");
        }
        if (req.imageOrientationPatient() == null || req.imageOrientationPatient().length != 6) {
            throw new IllegalArgumentException("imageOrientationPatient は 6 要素が必要です");
        }
        checkPixelSpacing(req.pixelSpacing());
        if (req.labelPlanes() == null && (req.segments() == null || req.segments().isEmpty())) {
            throw new IllegalArgumentException("segments が空です");
        }
        if (req.labelPlanes() != null && req.segments() != null && !req.segments().isEmpty()) {
            throw new IllegalArgumentException("segments と labelPlanes はどちらか一方だけ渡してください");
        }
        if (req.segments() != null) {
            for (SegExportRequest.Segment s : req.segments()) {
                checkTracking(s.trackingId(), s.trackingUid(), "セグメント " + s.number());
                for (SegExportRequest.Frame fr : s.frames() != null ? s.frames() : List.<SegExportRequest.Frame>of()) {
                    SegExportRequest.Geometry g = fr.geometry();
                    if (g == null) {
                        continue;
                    }
                    if (g.imageOrientationPatient() == null || g.imageOrientationPatient().length != 6) {
                        throw new IllegalArgumentException("imageOrientationPatient は 6 要素が必要です");
                    }
                    checkPixelSpacing(g.pixelSpacing());
                }
            }
        }
        if (req.labelPlanes() != null && req.labelPlanes().labels() != null) {
            for (SegExportRequest.Label l : req.labelPlanes().labels()) {
                checkTracking(l.trackingId(), l.trackingUid(), "ラベル " + l.value());
            }
        }
    }

    /** 画素間隔が分からないまま 0 や仮の値を書くと、面積や体積が誤る。 */
    private static void checkPixelSpacing(double[] ps) {
        if (ps == null || ps.length != 2) {
            throw new IllegalArgumentException("pixelSpacing は 2 要素 [row,col] が必要です");
        }
        if (!(ps[0] > 0 && ps[1] > 0 && Double.isFinite(ps[0]) && Double.isFinite(ps[1]))) {
            throw new IllegalArgumentException("画素間隔（PixelSpacing）の無い画像からは SEG を作れません");
        }
    }

    /**
     * フレームごとの幾何と、それが全フレームで同じかどうか。
     * 許す差は DS 文字列の丸めの分（向き 1e-4 は 512 画素 × 1 mm の端で約 0.05 mm）。
     */
    private record FrameGeometries(SegExportRequest.Geometry first, SegExportRequest.Geometry fallback,
                                   boolean sameOrientation, boolean sameMeasures) {

        static FrameGeometries of(SegExportRequest req, List<SegExportRequest.Segment> segs) {
            SegExportRequest.Geometry fallback = new SegExportRequest.Geometry(req.imageOrientationPatient(),
                    req.pixelSpacing(), req.sliceThickness());
            SegExportRequest.Geometry first = null;
            boolean orientation = true;
            boolean measures = true;
            for (SegExportRequest.Segment s : segs) {
                for (SegExportRequest.Frame fr : s.frames()) {
                    SegExportRequest.Geometry g = fr.geometry() != null ? fr.geometry() : fallback;
                    if (first == null) {
                        first = g;
                        continue;
                    }
                    orientation &= same(g.imageOrientationPatient(), first.imageOrientationPatient(), 1e-4);
                    measures &= same(g.pixelSpacing(), first.pixelSpacing(), 1e-6)
                            && Math.abs(g.sliceThickness() - first.sliceThickness()) <= 1e-6;
                }
            }
            return new FrameGeometries(first != null ? first : fallback, fallback, orientation, measures);
        }

        private static boolean same(double[] a, double[] b, double tol) {
            for (int i = 0; i < a.length; i++) {
                if (Math.abs(a[i] - b[i]) > tol) {
                    return false;
                }
            }
            return true;
        }

        /** フレームごとの欄に書く分を足す。 */
        void addTo(Attributes item, SegExportRequest.Frame fr, double spacingBetweenSlices) {
            SegExportRequest.Geometry g = fr.geometry() != null ? fr.geometry() : fallback;
            if (!sameOrientation) {
                putOrientation(item, g);
            }
            if (!sameMeasures) {
                putMeasures(item, g, spacingBetweenSlices);
            }
        }
    }

    private static void putOrientation(Attributes group, SegExportRequest.Geometry g) {
        Attributes item = new Attributes();
        item.setDouble(Tag.ImageOrientationPatient, VR.DS, g.imageOrientationPatient());
        group.newSequence(Tag.PlaneOrientationSequence, 1).add(item);
    }

    private static void putMeasures(Attributes group, SegExportRequest.Geometry g, double spacingBetweenSlices) {
        Attributes item = new Attributes();
        // PixelSpacing は [row, col]。
        item.setDouble(Tag.PixelSpacing, VR.DS, g.pixelSpacing()[0], g.pixelSpacing()[1]);
        item.setDouble(Tag.SliceThickness, VR.DS, g.sliceThickness() > 0 ? g.sliceThickness() : 1.0);
        // SpacingBetweenSlices は隣接スライスの中心間距離（任意）。間隔が一様でなければ呼び出し側が 0 を渡し、書かない。
        if (spacingBetweenSlices > 0) {
            item.setDouble(Tag.SpacingBetweenSlices, VR.DS, spacingBetweenSlices);
        }
        group.newSequence(Tag.PixelMeasuresSequence, 1).add(item);
    }

    private static void checkTracking(String id, String uid, String where) {
        if (id != null && id.length() > 64) {
            throw new IllegalArgumentException("trackingId は 64 文字までです（" + where + "）");
        }
        if (uid != null && !uid.isBlank() && (id == null || id.isBlank())) {
            throw new IllegalArgumentException("trackingUid には trackingId が必要です（" + where + "）");
        }
    }

    /** ラベルの平面のフレーム 1 枚が、どの平面のどの値か。 */
    record LabelSource(byte[] plane, int value) {}

    /** ラベルの平面を展開したもの（セグメント・フレーム→平面の対応）。 */
    record LabelExpansion(List<SegExportRequest.Segment> segments,
                          java.util.IdentityHashMap<SegExportRequest.Frame, LabelSource> sources,
                          int bytesPerVoxel) {}

    /**
     * ラベルの平面（H64）を、ラベルごとのセグメントとフレームに展開する。前景の無いラベルはセグメントにしない
     * （受け側で「あるはずのラベルが空」に見え、切り忘れと区別できないため。H22 と同じ）。
     * セグメント番号は表の順に 1 から振り直す。
     */
    static LabelExpansion expandLabelPlanes(SegExportRequest.LabelPlanes lp, int frameSize) {
        int bpv = lp.bytesPerVoxel();
        if (bpv != 1 && bpv != 2) {
            throw new IllegalArgumentException("labelPlanes.bytesPerVoxel は 1 か 2 です (got=" + bpv + ")");
        }
        if (lp.labels() == null || lp.labels().isEmpty() || lp.planes() == null || lp.planes().isEmpty()) {
            throw new IllegalArgumentException("labelPlanes のラベルか平面が空です");
        }
        Map<Integer, Integer> index = new java.util.HashMap<>();
        for (int i = 0; i < lp.labels().size(); i++) {
            int v = lp.labels().get(i).value();
            if (v <= 0 || v >= (bpv == 1 ? 256 : 65536) || index.putIfAbsent(v, i) != null) {
                throw new IllegalArgumentException("labelPlanes のラベルの値が不正か重複しています (value=" + v + ")");
            }
        }
        List<byte[]> planes = new ArrayList<>(lp.planes().size());
        // ラベルごとに、前景のある平面の番号
        List<List<Integer>> present = new ArrayList<>();
        for (int i = 0; i < lp.labels().size(); i++) {
            present.add(new ArrayList<>());
        }
        for (int z = 0; z < lp.planes().size(); z++) {
            SegExportRequest.Plane pl = lp.planes().get(z);
            byte[] data = Base64.getDecoder().decode(pl.data() == null ? "" : pl.data());
            if (data.length != frameSize * bpv) {
                throw new IllegalArgumentException("labelPlanes の平面のバイト長が rows*cols*bytesPerVoxel と不一致 (got="
                        + data.length + ", expected=" + frameSize * bpv + ")");
            }
            planes.add(data);
            boolean[] seen = new boolean[lp.labels().size()];
            for (int idx = 0; idx < frameSize; idx++) {
                int v = bpv == 1 ? data[idx] & 0xff : (data[2 * idx] & 0xff) | ((data[2 * idx + 1] & 0xff) << 8);
                Integer li = v == 0 ? null : index.get(v);
                if (li != null && !seen[li]) {
                    seen[li] = true;
                    present.get(li).add(z);
                }
            }
        }
        List<SegExportRequest.Segment> segments = new ArrayList<>();
        java.util.IdentityHashMap<SegExportRequest.Frame, LabelSource> sources = new java.util.IdentityHashMap<>();
        for (int i = 0; i < lp.labels().size(); i++) {
            if (present.get(i).isEmpty()) {
                continue;
            }
            SegExportRequest.Label l = lp.labels().get(i);
            List<SegExportRequest.Frame> frames = new ArrayList<>();
            for (int z : present.get(i)) {
                SegExportRequest.Plane pl = lp.planes().get(z);
                SegExportRequest.Frame fr = new SegExportRequest.Frame(pl.sopInstanceUid(), pl.imagePositionPatient(), null,
                        pl.frameNumber());
                frames.add(fr);
                sources.put(fr, new LabelSource(planes.get(z), l.value()));
            }
            segments.add(new SegExportRequest.Segment(segments.size() + 1, l.label(), l.color(), l.description(), frames,
                    l.trackingId(), l.trackingUid()));
        }
        if (segments.isEmpty()) {
            throw new IllegalArgumentException("どのラベルにも前景がありません（空の SEG は作りません）");
        }
        return new LabelExpansion(segments, sources, bpv);
    }

    /** 今の形式。区域 × スライスの順に、1 画素 1 ビット（LSB から・フレームを区切らない）で詰める。 */
    private void writeBinary(Attributes a, SegExportRequest req, List<SegExportRequest.Segment> segs,
                             LabelExpansion labels, FrameGeometries geometries, int totalFrames, int frameSize,
                             String srcClassUid, Set<String> multiFrameSops, Set<String> refSops) {
        Sequence perFrame = a.newSequence(Tag.PerFrameFunctionalGroupsSequence, totalFrames);
        long totalBits = (long) totalFrames * frameSize;
        byte[] packed = new byte[(int) ((totalBits + 7) / 8)];
        long bitPos = 0;
        for (SegExportRequest.Segment s : segs) {
            // 空間の索引は時相ごとに 1 から数える
            Map<Integer, Integer> spatialByTime = new java.util.HashMap<>();
            for (SegExportRequest.Frame fr : s.frames()) {
                int spatialIdx = spatialByTime.merge(
                        fr.temporalPositionIndex() == null ? 0 : fr.temporalPositionIndex(), 1, Integer::sum);
                // mask が空文字＝前景ゼロの平面（dense のプレースホルダ）。転送量削減のため frontend は
                // 平面バイト列を省略してくる。packed は既定でゼロ初期化されているため、bitPos を
                // frameSize 分進めるだけでよい（`fw/dicom-seg-rtstruct-design.md` §3.1'）。
                boolean[] plane = foreground(fr, labels, frameSize);
                if (plane != null) {
                    for (int idx = 0; idx < frameSize; idx++) {
                        if (plane[idx]) {
                            long bit = bitPos + idx;
                            packed[(int) (bit >> 3)] |= (byte) (1 << (int) (bit & 7));
                        }
                    }
                }
                bitPos += frameSize;
                Attributes item = perFrameItem(fr, srcClassUid, multiFrameSops.contains(fr.sopInstanceUid()));
                geometries.addTo(item, fr, req.spacingBetweenSlices());
                setDimensionIndex(item, s.number(), fr.temporalPositionIndex(), spatialIdx);
                Attributes sid = new Attributes();
                sid.setInt(Tag.ReferencedSegmentNumber, VR.US, s.number());
                item.newSequence(Tag.SegmentIdentificationSequence, 1).add(sid);
                perFrame.add(item);
                if (fr.sopInstanceUid() != null && !fr.sopInstanceUid().isBlank()) {
                    refSops.add(fr.sopInstanceUid());
                }
            }
        }
        a.setBytes(Tag.PixelData, VR.OB, packed);
    }

    /** Label Map の 1 枚の面（参照元の画像 1 枚・時相 1 つ）。 */
    private record Slice(SegExportRequest.Frame frame, int[] values) {}

    /**
     * Label Map。面（参照元の画像・時相）ごとに 1 フレームにし、画素へ区域の番号を書く。重なる画素があれば、
     * 組ごとに数えてから例外にする（後から書いた区域で上書きしない）。
     *
     * @return フレーム数
     */
    private int writeLabelMap(Attributes a, SegExportRequest req, List<SegExportRequest.Segment> segs,
                              LabelExpansion labels, FrameGeometries geometries, int frameSize, int bits,
                              String srcClassUid,
                              Set<String> multiFrameSops, Set<String> refSops) {
        Map<String, Slice> slices = new java.util.LinkedHashMap<>();
        Map<List<Integer>, Long> overlaps = new java.util.LinkedHashMap<>();
        Set<Integer> numbers = new java.util.HashSet<>();
        for (SegExportRequest.Segment s : segs) {
            if (s.number() < 1 || s.number() > 65535 || !numbers.add(s.number())) {
                throw new IllegalArgumentException("Label Map のセグメント番号は 1〜65535 で重複できません (number="
                        + s.number() + ")");
            }
            for (SegExportRequest.Frame fr : s.frames()) {
                String key = fr.sopInstanceUid() + "/" + fr.frameNumber() + "/" + fr.temporalPositionIndex() + "/"
                        + java.util.Arrays.toString(fr.imagePositionPatient());
                Slice slice = slices.computeIfAbsent(key, k -> new Slice(fr, new int[frameSize]));
                boolean[] plane = foreground(fr, labels, frameSize);
                if (plane == null) {
                    continue;
                }
                for (int idx = 0; idx < frameSize; idx++) {
                    if (!plane[idx]) {
                        continue;
                    }
                    int other = slice.values()[idx];
                    if (other != 0 && other != s.number()) {
                        overlaps.merge(List.of(other, s.number()), 1L, Long::sum);
                    } else {
                        slice.values()[idx] = s.number();
                    }
                }
            }
        }
        if (!overlaps.isEmpty()) {
            var worst = overlaps.entrySet().stream().max(Map.Entry.comparingByValue()).orElseThrow();
            throw new SegOverlapException(labelOf(segs, worst.getKey().get(0)), labelOf(segs, worst.getKey().get(1)),
                    worst.getValue());
        }
        // 時相 → 法線方向の位置の順に並べる（次元の索引の順）
        double[] o = req.imageOrientationPatient();
        double[] n = {o[1] * o[5] - o[2] * o[4], o[2] * o[3] - o[0] * o[5], o[0] * o[4] - o[1] * o[3]};
        java.util.function.ToIntFunction<Slice> time =
                s -> s.frame().temporalPositionIndex() == null ? 0 : s.frame().temporalPositionIndex();
        java.util.function.ToDoubleFunction<Slice> position = s -> {
            double[] p = s.frame().imagePositionPatient();
            return p == null || p.length < 3 ? 0 : p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
        };
        List<Slice> ordered = new ArrayList<>(slices.values());
        ordered.sort(java.util.Comparator.comparingInt(time).thenComparingDouble(position));

        int bytes = bits / 8;
        long total = (long) ordered.size() * frameSize * bytes;
        if (total > Integer.MAX_VALUE - 8) {
            throw new IllegalArgumentException("Label Map の画素が大きすぎます");
        }
        byte[] px = new byte[(int) total];
        Sequence perFrame = a.newSequence(Tag.PerFrameFunctionalGroupsSequence, ordered.size());
        Map<Integer, Integer> spatialByTime = new java.util.HashMap<>();
        int off = 0;
        for (Slice slice : ordered) {
            for (int v : slice.values()) {
                px[off++] = (byte) v;
                if (bytes == 2) {
                    px[off++] = (byte) (v >> 8);
                }
            }
            SegExportRequest.Frame fr = slice.frame();
            Attributes item = perFrameItem(fr, srcClassUid, multiFrameSops.contains(fr.sopInstanceUid()));
            geometries.addTo(item, fr, req.spacingBetweenSlices());
            setDimensionIndex(item, null, fr.temporalPositionIndex(),
                    spatialByTime.merge(time.applyAsInt(slice), 1, Integer::sum));
            perFrame.add(item);
            if (fr.sopInstanceUid() != null && !fr.sopInstanceUid().isBlank()) {
                refSops.add(fr.sopInstanceUid());
            }
        }
        a.setBytes(Tag.PixelData, bits == 16 ? VR.OW : VR.OB, px);
        return ordered.size();
    }

    private static String labelOf(List<SegExportRequest.Segment> segs, int number) {
        for (SegExportRequest.Segment s : segs) {
            if (s.number() == number && s.label() != null) {
                return s.label();
            }
        }
        return "Segment " + number;
    }

    /** フレーム 1 枚の前景。前景の無い平面（空文字）は null。 */
    private static boolean[] foreground(SegExportRequest.Frame fr, LabelExpansion labels, int frameSize) {
        LabelSource src = labels != null ? labels.sources().get(fr) : null;
        boolean[] out = new boolean[frameSize];
        if (src != null) {
            byte[] plane = src.plane();
            int bpv = labels.bytesPerVoxel();
            for (int idx = 0; idx < frameSize; idx++) {
                int v = bpv == 1 ? plane[idx] & 0xff : (plane[2 * idx] & 0xff) | ((plane[2 * idx + 1] & 0xff) << 8);
                out[idx] = v == src.value();
            }
            return out;
        }
        if (fr.mask() == null || fr.mask().isEmpty()) {
            return null;
        }
        byte[] plane = Base64.getDecoder().decode(fr.mask());
        if (plane.length != frameSize) {
            throw new IllegalArgumentException("mask バイト長が rows*cols と不一致 (got=" + plane.length
                    + ", expected=" + frameSize + ")");
        }
        for (int idx = 0; idx < frameSize; idx++) {
            out[idx] = plane[idx] != 0;
        }
        return out;
    }

    /** Label Map の背景（番号 0）の区域。画素に現れる値は、背景も区域の表に書く。 */
    private Attributes backgroundItem() {
        Attributes item = new Attributes();
        item.setInt(Tag.SegmentNumber, VR.US, 0);
        item.setString(Tag.SegmentLabel, VR.LO, "Background");
        item.setString(Tag.SegmentAlgorithmType, VR.CS, "MANUAL");
        item.newSequence(Tag.SegmentedPropertyCategoryCodeSequence, 1)
                .add(codeItem(SegLabelMap.BACKGROUND_CODE, "DCM", "Background"));
        item.newSequence(Tag.SegmentedPropertyTypeCodeSequence, 1)
                .add(codeItem(SegLabelMap.BACKGROUND_CODE, "DCM", "Background"));
        return item;
    }

    private Attributes segmentItem(SegExportRequest.Segment s, SegExportRequest req) {
        Attributes item = new Attributes();
        item.setInt(Tag.SegmentNumber, VR.US, s.number());
        item.setString(Tag.SegmentLabel, VR.LO, s.label() != null ? s.label() : "Segment " + s.number());
        AiAlgorithm ai = s.algorithm() != null ? s.algorithm()
                : req.producer() == null ? null : req.producer().algorithm();
        item.setString(Tag.SegmentAlgorithmType, VR.CS, ai == null ? "MANUAL" : ai.type());
        if (ai != null) {
            item.setString(Tag.SegmentAlgorithmName, VR.LO, ai.name());
            item.newSequence(Tag.SegmentationAlgorithmIdentificationSequence, 1).add(ai.identificationItem());
        }
        if (s.description() != null && !s.description().isBlank()) {
            item.setString(Tag.SegmentDescription, VR.ST, s.description());
        }
        if (s.color() != null && s.color().length >= 3) {
            item.setInt(Tag.RecommendedDisplayCIELabValue, VR.US, rgbToCieLab(s.color()[0], s.color()[1], s.color()[2]));
        }
        // 追跡 ID・UID（SR の Tracking Identifier・Tracking Unique Identifier と同じ値）。片方だけは書かない（規格は両方そろえる）。
        if (s.trackingId() != null && !s.trackingId().isBlank()) {
            String uid = tracking != null
                    ? tracking.resolve(req.studyInstanceUid(), req.producer() != null ? req.producer().id() : null,
                            s.trackingId(), s.trackingUid())
                    : s.trackingUid();
            if (uid != null && !uid.isBlank()) {
                item.setString(Tag.TrackingID, VR.LO, s.trackingId());
                item.setString(Tag.TrackingUID, VR.UI, uid);
            }
        }
        // 汎用の SegmentedProperty コード（Tissue）。IOD の必須要素を満たす。
        item.newSequence(Tag.SegmentedPropertyCategoryCodeSequence, 1)
                .add(codeItem("T-D0050", "SRT", "Tissue"));
        item.newSequence(Tag.SegmentedPropertyTypeCodeSequence, 1)
                .add(codeItem("T-D0050", "SRT", "Tissue"));
        return item;
    }

    private Attributes perFrameItem(SegExportRequest.Frame fr, String srcClassUid, boolean multiFrameSource) {
        Attributes item = new Attributes();
        Sequence pp = item.newSequence(Tag.PlanePositionSequence, 1);
        Attributes ppItem = new Attributes();
        if (fr.imagePositionPatient() != null && fr.imagePositionPatient().length >= 3) {
            ppItem.setDouble(Tag.ImagePositionPatient, VR.DS,
                    fr.imagePositionPatient()[0], fr.imagePositionPatient()[1], fr.imagePositionPatient()[2]);
        }
        pp.add(ppItem);
        // DerivationImage → SourceImage（参照 source スライス）。任意だが読込との対称性のため付与。
        if (fr.sopInstanceUid() != null && !fr.sopInstanceUid().isBlank() && srcClassUid != null) {
            Sequence di = item.newSequence(Tag.DerivationImageSequence, 1);
            Attributes diItem = new Attributes();
            Sequence si = diItem.newSequence(Tag.SourceImageSequence, 1);
            Attributes siItem = new Attributes();
            siItem.setString(Tag.ReferencedSOPClassUID, VR.UI, srcClassUid);
            siItem.setString(Tag.ReferencedSOPInstanceUID, VR.UI, fr.sopInstanceUid());
            if (multiFrameSource && fr.frameNumber() != null && fr.frameNumber() > 0) {
                siItem.setInt(Tag.ReferencedFrameNumber, VR.IS, fr.frameNumber());
            }
            si.add(siItem);
            di.add(diItem);
        }
        return item;
    }

    /** 次元の索引は（区域の番号,）（時相,）空間の順。Label Map は区域の次元を持たない。 */
    private static void setDimensionIndex(Attributes perFrameItem, Integer segNumber, Integer time, int spatialIdx) {
        Attributes fc = new Attributes();
        int[] values = java.util.stream.Stream.of(segNumber, time, spatialIdx)
                .filter(java.util.Objects::nonNull).mapToInt(Integer::intValue).toArray();
        fc.setInt(Tag.DimensionIndexValues, VR.UL, values);
        if (time != null) {
            fc.setInt(Tag.TemporalPositionIndex, VR.UL, time);
        }
        perFrameItem.newSequence(Tag.FrameContentSequence, 1).add(fc);
    }

    private Attributes dimIndexItem(String dimOrgUid, int pointer, int functionalGroupPointer) {
        Attributes item = new Attributes();
        item.setString(Tag.DimensionOrganizationUID, VR.UI, dimOrgUid);
        item.setInt(Tag.DimensionIndexPointer, VR.AT, pointer);
        item.setInt(Tag.FunctionalGroupPointer, VR.AT, functionalGroupPointer);
        return item;
    }

    private Attributes codeItem(String codeValue, String scheme, String meaning) {
        Attributes item = new Attributes();
        item.setString(Tag.CodeValue, VR.SH, codeValue);
        item.setString(Tag.CodingSchemeDesignator, VR.SH, scheme);
        item.setString(Tag.CodeMeaning, VR.LO, meaning);
        return item;
    }

    /** sRGB(0..255) → DICOM RecommendedDisplayCIELabValue（各 0..65535, [L*,a*,b*]）。GRAPHY 移植。 */
    static int[] rgbToCieLab(int r8, int g8, int b8) {
        double r = srgbToLinear(r8 / 255.0);
        double g = srgbToLinear(g8 / 255.0);
        double b = srgbToLinear(b8 / 255.0);
        double x = r * 0.4124 + g * 0.3576 + b * 0.1805;
        double y = r * 0.2126 + g * 0.7152 + b * 0.0722;
        double z = r * 0.0193 + g * 0.1192 + b * 0.9505;
        double fx = labF(x / 0.95047);
        double fy = labF(y / 1.0);
        double fz = labF(z / 1.08883);
        double lStar = 116.0 * fy - 16.0;
        double aStar = 500.0 * (fx - fy);
        double bStar = 200.0 * (fy - fz);
        int li = clamp16((int) Math.round(lStar * 65535.0 / 100.0));
        int ai = clamp16((int) Math.round((aStar + 128.0) * 65535.0 / 255.0));
        int bi = clamp16((int) Math.round((bStar + 128.0) * 65535.0 / 255.0));
        return new int[] { li, ai, bi };
    }

    private static double srgbToLinear(double c) {
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    private static double labF(double t) {
        return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16.0 / 116.0);
    }

    private static int clamp16(int v) {
        return v < 0 ? 0 : (v > 65535 ? 65535 : v);
    }

    /** プラグイン由来なら接頭辞を付ける（派生シリーズ・SR・RTDOSE と揃える）。 */
    private static String seriesDescription(SegExportRequest req) {
        String desc = req.seriesDescription() != null && !req.seriesDescription().isBlank()
                ? req.seriesDescription() : "Segmentation";
        if (req.producer() == null) {
            return desc.length() <= 64 ? desc : desc.substring(0, 64);
        }
        String out = PLUGIN_PREFIX + desc;
        return out.length() <= 64 ? out : out.substring(0, 64);
    }

    private static void copyTag(Attributes from, Attributes to, int tag) {
        if (!from.contains(tag)) return;
        VR vr = from.getVR(tag);
        String[] v = from.getStrings(tag);
        if (v != null && v.length > 0) {
            to.setString(tag, vr, v);
        }
    }

    private Attributes readHeader(Path p) throws IOException {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            return in.readDataset();
        }
    }

    private void ingest(Attributes attrs, String transferSyntax) throws IOException {
        Path tmp = Files.createTempFile("seg-", ".dcm");
        boolean consumed = false;
        try {
            Attributes fmi = attrs.createFileMetaInformation(transferSyntax);
            try (DicomOutputStream dos = new DicomOutputStream(tmp.toFile())) {
                dos.writeDataset(fmi, attrs);
            }
            storage.ingest(tmp, true);
            consumed = true;
        } finally {
            if (!consumed) {
                Files.deleteIfExists(tmp);
            }
        }
    }
}
