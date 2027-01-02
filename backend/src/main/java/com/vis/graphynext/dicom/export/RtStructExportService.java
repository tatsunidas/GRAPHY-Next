/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.EquipmentIdentity;
import com.vis.graphynext.dicom.store.DicomStorageService;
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
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * 2D ベクタ ROI → DICOM RT Structure Set 書き出し。閉輪郭（CLOSED_PLANAR, 患者座標 mm）を
 * StructureSetROI / ROIContour / RTROIObservations にして保管庫へ ingest する
 * （`fw/dicom-seg-rtstruct-design.md` S2）。
 */
@Service
public class RtStructExportService {

    private static final Logger log = LoggerFactory.getLogger(RtStructExportService.class);

    /** Detached Study Management SOP Class（RTReferencedStudy 用）。 */
    private static final String STUDY_COMPONENT_MGMT = "1.2.840.10008.3.1.2.3.1";

    private final DicomStorageService storage;
    /** web モードのときだけ存在（STOW-RS 書き戻し用）。standalone では null。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    public RtStructExportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this.storage = storage;
        this.webProvider = webProvider;
    }

    public record Result(String seriesInstanceUid, String sopInstanceUid) {
    }

    public Result export(RtStructExportRequest req) throws IOException {
        validate(req);
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        // 患者・検査の属性は要求のシリーズから引き継ぐ。SOP Class はシリーズごと（CT と MR が混ざりうる）。
        Attributes tmpl = template(web, req.studyInstanceUid(), req.seriesInstanceUid());

        // 参照するシリーズ → そのシリーズのスライス SOP（ContourImage 用）。要求のシリーズを先頭にする。
        Map<String, Set<String>> refSops = new LinkedHashMap<>();
        refSops.put(req.seriesInstanceUid(), new LinkedHashSet<>());
        for (RtStructExportRequest.Roi roi : req.rois()) {
            for (RtStructExportRequest.Contour c : roi.contours()) {
                if (c.sopInstanceUid() != null && !c.sopInstanceUid().isBlank()) {
                    refSops.computeIfAbsent(seriesOf(req, c), k -> new LinkedHashSet<>()).add(c.sopInstanceUid());
                }
            }
        }
        if (refSops.size() > 1 && refSops.get(req.seriesInstanceUid()).isEmpty()) {
            refSops.remove(req.seriesInstanceUid());
        }
        // 参照シリーズの項目に書くフレーム番号（SOP ごと）。番号の無い輪郭が 1 つでもある画像には書かない。
        Map<String, Set<Integer>> framesOf = new HashMap<>();
        Set<String> wholeImages = new HashSet<>();
        for (RtStructExportRequest.Roi roi : req.rois()) {
            for (RtStructExportRequest.Contour c : roi.contours()) {
                if (c.referencedFrameNumber() == null) {
                    wholeImages.add(c.sopInstanceUid());
                } else {
                    framesOf.computeIfAbsent(c.sopInstanceUid(), k -> new TreeSet<>()).add(c.referencedFrameNumber());
                }
            }
        }
        framesOf.keySet().removeAll(wholeImages);
        Map<String, String> classOf = new HashMap<>();
        for (String series : refSops.keySet()) {
            classOf.put(series, series.equals(req.seriesInstanceUid()) ? tmpl.getString(Tag.SOPClassUID)
                    : template(web, req.studyInstanceUid(), series).getString(Tag.SOPClassUID));
        }
        String forUid = req.frameOfReferenceUID();

        String newSeriesUid = UIDUtils.createUID();
        String newSopUid = UIDUtils.createUID();

        Attributes a = new Attributes();
        for (int tag : new int[] { Tag.PatientID, Tag.PatientName, Tag.PatientBirthDate, Tag.PatientSex,
                Tag.StudyInstanceUID, Tag.StudyDate, Tag.StudyTime, Tag.StudyID, Tag.AccessionNumber,
                Tag.ReferringPhysicianName, Tag.StudyDescription }) {
            copyTag(tmpl, a, tag);
        }
        a.setString(Tag.SOPClassUID, VR.UI, UID.RTStructureSetStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, newSopUid);
        a.setString(Tag.Modality, VR.CS, "RTSTRUCT");
        EquipmentIdentity.apply(a);
        a.setString(Tag.SeriesInstanceUID, VR.UI, newSeriesUid);
        a.setInt(Tag.SeriesNumber, VR.IS, tmpl.getInt(Tag.SeriesNumber, 0) + 5100);
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        String label = req.structureSetLabel() != null && !req.structureSetLabel().isBlank()
                ? req.structureSetLabel() : "ROI";
        a.setString(Tag.StructureSetLabel, VR.SH, label);
        a.setString(Tag.StructureSetName, VR.LO, label);
        a.setString(Tag.SeriesDescription, VR.LO, "RTSTRUCT: " + label);
        copyTag(tmpl, a, Tag.StudyDate);
        copyTag(tmpl, a, Tag.StudyTime);

        // ReferencedFrameOfReferenceSequence → RTReferencedStudy → RTReferencedSeries → ContourImageSequence。
        Sequence rfor = a.newSequence(Tag.ReferencedFrameOfReferenceSequence, 1);
        Attributes rforItem = new Attributes();
        rforItem.setString(Tag.FrameOfReferenceUID, VR.UI, forUid);
        Attributes rtRefStudyItem = new Attributes();
        rtRefStudyItem.setString(Tag.ReferencedSOPClassUID, VR.UI, STUDY_COMPONENT_MGMT);
        rtRefStudyItem.setString(Tag.ReferencedSOPInstanceUID, VR.UI, req.studyInstanceUid());
        Sequence rtRefSeries = rtRefStudyItem.newSequence(Tag.RTReferencedSeriesSequence, refSops.size());
        refSops.forEach((series, sops) -> {
            Attributes item = new Attributes();
            item.setString(Tag.SeriesInstanceUID, VR.UI, series);
            Sequence ciSeq = item.newSequence(Tag.ContourImageSequence, sops.size());
            for (String sop : sops) {
                Attributes ref = imageRef(classOf.get(series), sop);
                Set<Integer> frames = framesOf.get(sop);
                if (frames != null) {
                    ref.setInt(Tag.ReferencedFrameNumber, VR.IS, frames.stream().mapToInt(Integer::intValue).toArray());
                }
                ciSeq.add(ref);
            }
            rtRefSeries.add(item);
        });
        rforItem.newSequence(Tag.RTReferencedStudySequence, 1).add(rtRefStudyItem);
        rfor.add(rforItem);

        // StructureSetROISequence。
        Sequence ssRoi = a.newSequence(Tag.StructureSetROISequence, req.rois().size());
        for (RtStructExportRequest.Roi roi : req.rois()) {
            Attributes item = new Attributes();
            item.setInt(Tag.ROINumber, VR.IS, roi.number());
            item.setString(Tag.ReferencedFrameOfReferenceUID, VR.UI, forUid);
            item.setString(Tag.ROIName, VR.LO, roi.name() != null ? roi.name() : "ROI " + roi.number());
            item.setString(Tag.ROIGenerationAlgorithm, VR.CS, "MANUAL");
            ssRoi.add(item);
        }

        // ROIContourSequence。
        Sequence roiContour = a.newSequence(Tag.ROIContourSequence, req.rois().size());
        for (RtStructExportRequest.Roi roi : req.rois()) {
            Attributes item = new Attributes();
            if (roi.color() != null && roi.color().length >= 3) {
                item.setInt(Tag.ROIDisplayColor, VR.IS, roi.color()[0], roi.color()[1], roi.color()[2]);
            }
            item.setInt(Tag.ReferencedROINumber, VR.IS, roi.number());
            Sequence cont = item.newSequence(Tag.ContourSequence, roi.contours().size());
            for (RtStructExportRequest.Contour c : roi.contours()) {
                Attributes ci = new Attributes();
                if (c.sopInstanceUid() != null && !c.sopInstanceUid().isBlank()) {
                    Attributes ref = imageRef(classOf.get(seriesOf(req, c)), c.sopInstanceUid());
                    if (c.referencedFrameNumber() != null) {
                        ref.setInt(Tag.ReferencedFrameNumber, VR.IS, c.referencedFrameNumber());
                    }
                    ci.newSequence(Tag.ContourImageSequence, 1).add(ref);
                }
                ci.setString(Tag.ContourGeometricType, VR.CS, geometricTypeOf(c));
                ci.setInt(Tag.NumberOfContourPoints, VR.IS, c.points().length / 3);
                ci.setDouble(Tag.ContourData, VR.DS, c.points());
                cont.add(ci);
            }
            roiContour.add(item);
        }

        // RTROIObservationsSequence。
        Sequence obs = a.newSequence(Tag.RTROIObservationsSequence, req.rois().size());
        int obsNum = 0;
        for (RtStructExportRequest.Roi roi : req.rois()) {
            obsNum++;
            Attributes item = new Attributes();
            item.setInt(Tag.ObservationNumber, VR.IS, obsNum);
            item.setInt(Tag.ReferencedROINumber, VR.IS, roi.number());
            item.setString(Tag.RTROIInterpretedType, VR.CS, roi.type() != null ? roi.type() : "");
            item.setString(Tag.ROIInterpreter, VR.PN, "");
            obs.add(item);
        }

        if (web != null) {
            web.storeDatasets(List.of(a)); // STOW-RS で PACS へ保存
        } else {
            ingest(a);
        }
        log.info("RTSTRUCT exported: series={} sop={} rois={} from {}",
                newSeriesUid, newSopUid, req.rois().size(), req.seriesInstanceUid());
        return new Result(newSeriesUid, newSopUid);
    }

    // --- helpers ---

    private static String seriesOf(RtStructExportRequest req, RtStructExportRequest.Contour c) {
        return c.seriesInstanceUid() == null || c.seriesInstanceUid().isBlank()
                ? req.seriesInstanceUid() : c.seriesInstanceUid();
    }

    /** 参照シリーズの属性: standalone はローカル、web は WADO-RS /metadata の先頭インスタンス。 */
    private Attributes template(WebDicomDataService web, String studyUid, String seriesUid) throws IOException {
        if (web != null) {
            List<Attributes> metas = web.seriesMetadata(studyUid, seriesUid);
            if (metas.isEmpty()) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (web, study="
                        + studyUid + ", series=" + seriesUid + ")");
            }
            return metas.get(0);
        }
        List<Path> files = storage.resolveFiles(studyUid, List.of(seriesUid));
        if (files.isEmpty()) {
            throw new IllegalArgumentException("参照シリーズが見つかりません (study=" + studyUid
                    + ", series=" + seriesUid + ")");
        }
        return readHeader(files.get(0));
    }

    void validate(RtStructExportRequest req) {
        if (req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()
                || req.seriesInstanceUid() == null || req.seriesInstanceUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid / seriesInstanceUid は必須です");
        }
        if (req.frameOfReferenceUID() == null || req.frameOfReferenceUID().isBlank()) {
            throw new IllegalArgumentException("frameOfReferenceUID は必須です（RTSTRUCT の幾何参照）");
        }
        if (req.rois() == null || req.rois().isEmpty()) {
            throw new IllegalArgumentException("rois が空です");
        }
        for (RtStructExportRequest.Roi roi : req.rois()) {
            if (roi.contours() == null || roi.contours().isEmpty()) {
                throw new IllegalArgumentException("ROI " + roi.number() + " に輪郭がありません");
            }
            for (RtStructExportRequest.Contour c : roi.contours()) {
                String gt = geometricTypeOf(c);
                int min = switch (gt) {
                    case "CLOSED_PLANAR" -> 3;
                    case "OPEN_PLANAR" -> 2;
                    case "POINT" -> 1;
                    default -> throw new IllegalArgumentException(
                            "未対応の ContourGeometricType です: " + gt + " (roi=" + roi.number() + ")");
                };
                if (c.referencedFrameNumber() != null && c.referencedFrameNumber() < 1) {
                    throw new IllegalArgumentException("フレーム番号は 1 以上です (roi=" + roi.number() + ")");
                }
                int n = c.points() == null ? 0 : c.points().length;
                if (n % 3 != 0 || n / 3 < min || ("POINT".equals(gt) && n / 3 != 1)) {
                    throw new IllegalArgumentException("輪郭点列は 3 の倍数で、" + gt + " は "
                            + ("POINT".equals(gt) ? "ちょうど 1 点" : min + " 点以上") + "が必要です (roi=" + roi.number() + ")");
                }
            }
        }
    }

    static String geometricTypeOf(RtStructExportRequest.Contour c) {
        return c.geometricType() == null || c.geometricType().isBlank() ? "CLOSED_PLANAR" : c.geometricType();
    }

    private Attributes imageRef(String sopClassUid, String sopInstanceUid) {
        Attributes item = new Attributes();
        if (sopClassUid != null) item.setString(Tag.ReferencedSOPClassUID, VR.UI, sopClassUid);
        item.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sopInstanceUid);
        return item;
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
        Path tmp = Files.createTempFile("rtss-", ".dcm");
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
