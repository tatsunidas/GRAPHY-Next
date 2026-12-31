/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.AiAlgorithm;
import com.vis.graphynext.dicom.EquipmentIdentity;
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
 * マスク（labelmap）→ DICOM SEG（BINARY）書き出し。GRAPHY の SegWriter を移植（dcm4che 直 Attributes）。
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
        a.setString(Tag.SOPClassUID, VR.UI, UID.SegmentationStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, newSopUid);
        a.setString(Tag.Modality, VR.CS, "SEG");
        EquipmentIdentity.apply(a, true);
        a.setString(Tag.SeriesInstanceUID, VR.UI, newSeriesUid);
        a.setInt(Tag.SeriesNumber, VR.IS, tmpl.getInt(Tag.SeriesNumber, 0) + 5000);
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        a.setString(Tag.SeriesDescription, VR.LO, seriesDescription(req));
        a.setString(Tag.ImageType, VR.CS, "DERIVED", "PRIMARY");
        a.setString(Tag.SegmentationType, VR.CS, "BINARY");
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
        // 画素属性（BINARY = 1bit）。
        a.setInt(Tag.SamplesPerPixel, VR.US, 1);
        a.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        a.setInt(Tag.Rows, VR.US, rows);
        a.setInt(Tag.Columns, VR.US, cols);
        a.setInt(Tag.BitsAllocated, VR.US, 1);
        a.setInt(Tag.BitsStored, VR.US, 1);
        a.setInt(Tag.HighBit, VR.US, 0);
        a.setInt(Tag.PixelRepresentation, VR.US, 0);
        a.setString(Tag.LossyImageCompression, VR.CS, "00");
        a.setInt(Tag.NumberOfFrames, VR.IS, totalFrames);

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
        dimIdx.add(dimIndexItem(dimOrgUid, Tag.ReferencedSegmentNumber, Tag.SegmentIdentificationSequence));
        if (timed > 0) {
            dimIdx.add(dimIndexItem(dimOrgUid, Tag.TemporalPositionIndex, Tag.FrameContentSequence));
        }
        dimIdx.add(dimIndexItem(dimOrgUid, Tag.ImagePositionPatient, Tag.PlanePositionSequence));

        // SegmentSequence。
        Sequence segSeq = a.newSequence(Tag.SegmentSequence, segs.size());
        for (SegExportRequest.Segment s : segs) {
            segSeq.add(segmentItem(s, req));
        }

        // SharedFunctionalGroupsSequence（IOP・PixelMeasures）。
        Sequence shared = a.newSequence(Tag.SharedFunctionalGroupsSequence, 1);
        Attributes sharedItem = new Attributes();
        Sequence po = sharedItem.newSequence(Tag.PlaneOrientationSequence, 1);
        Attributes poItem = new Attributes();
        poItem.setDouble(Tag.ImageOrientationPatient, VR.DS, req.imageOrientationPatient());
        po.add(poItem);
        Sequence pm = sharedItem.newSequence(Tag.PixelMeasuresSequence, 1);
        Attributes pmItem = new Attributes();
        // PixelSpacing は [row, col]。req.pixelSpacing() を [row,col] で受ける。
        pmItem.setDouble(Tag.PixelSpacing, VR.DS, req.pixelSpacing()[0], req.pixelSpacing()[1]);
        double thick = req.sliceThickness() > 0 ? req.sliceThickness() : 1.0;
        pmItem.setDouble(Tag.SliceThickness, VR.DS, thick);
        // SpacingBetweenSlices は隣接スライスの中心間距離（任意）。間隔が一様でなければ呼び出し側が 0 を渡し、書かない。
        if (req.spacingBetweenSlices() > 0) {
            pmItem.setDouble(Tag.SpacingBetweenSlices, VR.DS, req.spacingBetweenSlices());
        }
        pm.add(pmItem);
        shared.add(sharedItem);

        // PerFrameFunctionalGroupsSequence ＋ PixelData（LSB-first bit-pack）。
        Sequence perFrame = a.newSequence(Tag.PerFrameFunctionalGroupsSequence, totalFrames);
        long totalBits = (long) totalFrames * frameSize;
        byte[] packed = new byte[(int) ((totalBits + 7) / 8)];
        String srcClassUid = tmpl.getString(Tag.SOPClassUID);
        Set<String> refSops = new LinkedHashSet<>();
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
                LabelSource src = labels != null ? labels.sources().get(fr) : null;
                if (src != null) {
                    byte[] plane = src.plane();
                    int bpv = labels.bytesPerVoxel();
                    for (int idx = 0; idx < frameSize; idx++, bitPos++) {
                        int v = bpv == 1 ? plane[idx] & 0xff : (plane[2 * idx] & 0xff) | ((plane[2 * idx + 1] & 0xff) << 8);
                        if (v == src.value()) {
                            packed[(int) (bitPos >> 3)] |= (byte) (1 << (int) (bitPos & 7));
                        }
                    }
                } else if (fr.mask() == null || fr.mask().isEmpty()) {
                    bitPos += frameSize;
                } else {
                    byte[] plane = Base64.getDecoder().decode(fr.mask());
                    if (plane.length != frameSize) {
                        throw new IllegalArgumentException("mask バイト長が rows*cols と不一致 (got=" + plane.length
                                + ", expected=" + frameSize + ")");
                    }
                    for (int idx = 0; idx < frameSize; idx++, bitPos++) {
                        if (plane[idx] != 0) {
                            packed[(int) (bitPos >> 3)] |= (byte) (1 << (int) (bitPos & 7));
                        }
                    }
                }
                perFrame.add(perFrameItem(s.number(), spatialIdx, fr, srcClassUid,
                        multiFrameSops.contains(fr.sopInstanceUid())));
                if (fr.sopInstanceUid() != null && !fr.sopInstanceUid().isBlank()) {
                    refSops.add(fr.sopInstanceUid());
                }
            }
        }
        a.setBytes(Tag.PixelData, VR.OB, packed);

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

        if (web != null) {
            web.storeDatasets(List.of(a)); // STOW-RS で PACS へ保存
        } else {
            ingest(a);
        }
        log.info("DICOM SEG exported: series={} sop={} frames={} segments={} from {}",
                newSeriesUid, newSopUid, totalFrames, segs.size(), req.seriesInstanceUid());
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
        if (req.pixelSpacing() == null || req.pixelSpacing().length != 2) {
            throw new IllegalArgumentException("pixelSpacing は 2 要素 [row,col] が必要です");
        }
        if (req.labelPlanes() == null && (req.segments() == null || req.segments().isEmpty())) {
            throw new IllegalArgumentException("segments が空です");
        }
        if (req.labelPlanes() != null && req.segments() != null && !req.segments().isEmpty()) {
            throw new IllegalArgumentException("segments と labelPlanes はどちらか一方だけ渡してください");
        }
        if (req.segments() != null) {
            for (SegExportRequest.Segment s : req.segments()) {
                checkTracking(s.trackingId(), s.trackingUid(), "セグメント " + s.number());
            }
        }
        if (req.labelPlanes() != null && req.labelPlanes().labels() != null) {
            for (SegExportRequest.Label l : req.labelPlanes().labels()) {
                checkTracking(l.trackingId(), l.trackingUid(), "ラベル " + l.value());
            }
        }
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

    private Attributes perFrameItem(int segNumber, int spatialIdx, SegExportRequest.Frame fr, String srcClassUid,
                                    boolean multiFrameSource) {
        Attributes item = new Attributes();
        Sequence fc = item.newSequence(Tag.FrameContentSequence, 1);
        Attributes fcItem = new Attributes();
        if (fr.temporalPositionIndex() == null) {
            fcItem.setInt(Tag.DimensionIndexValues, VR.UL, segNumber, spatialIdx);
        } else {
            fcItem.setInt(Tag.DimensionIndexValues, VR.UL, segNumber, fr.temporalPositionIndex(), spatialIdx);
            fcItem.setInt(Tag.TemporalPositionIndex, VR.UL, fr.temporalPositionIndex());
        }
        fc.add(fcItem);
        Sequence pp = item.newSequence(Tag.PlanePositionSequence, 1);
        Attributes ppItem = new Attributes();
        if (fr.imagePositionPatient() != null && fr.imagePositionPatient().length >= 3) {
            ppItem.setDouble(Tag.ImagePositionPatient, VR.DS,
                    fr.imagePositionPatient()[0], fr.imagePositionPatient()[1], fr.imagePositionPatient()[2]);
        }
        pp.add(ppItem);
        Sequence sid = item.newSequence(Tag.SegmentIdentificationSequence, 1);
        Attributes sidItem = new Attributes();
        sidItem.setInt(Tag.ReferencedSegmentNumber, VR.US, segNumber);
        sid.add(sidItem);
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

    private void ingest(Attributes attrs) throws IOException {
        Path tmp = Files.createTempFile("seg-", ".dcm");
        boolean consumed = false;
        try {
            Attributes fmi = attrs.createFileMetaInformation(UID.ExplicitVRLittleEndian);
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
