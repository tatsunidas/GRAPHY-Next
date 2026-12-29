/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.util.UIDUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Set;

/**
 * 任意の格子のボリュームを派生シリーズにする。DICOM の組み立ては {@link DerivedSeriesService} を使い、
 * ここは格子の検査と、患者・検査の引き継ぎ元（参照シリーズ、無ければ新しい検査）を決める。
 *
 * <p>何か 1 つでも通らなければ 1 枚も書かない（全スライスを組み立ててから保存する）。
 */
@Service
public class VolumeSeriesService {

    private static final Logger log = LoggerFactory.getLogger(VolumeSeriesService.class);
    private static final Set<String> MODALITIES = Set.of("CT", "MR", "PT", "NM", "OT");
    private static final double DIRECTION_TOLERANCE = 1e-4;
    private static final double POSITION_TOLERANCE_MM = 1e-3;

    private final DerivedSeriesService derived;
    private final DicomStorageService storage;
    private final ObjectProvider<WebDicomDataService> webProvider;

    public VolumeSeriesService(DerivedSeriesService derived, DicomStorageService storage,
                               ObjectProvider<WebDicomDataService> webProvider) {
        this.derived = derived;
        this.storage = storage;
        this.webProvider = webProvider;
    }

    public record Result(String studyInstanceUid, String seriesInstanceUid, List<String> sopInstanceUids) {}

    public Result create(VolumeSeriesRequest req) throws IOException {
        validate(req);
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        DerivedSeriesRequest in = req.series();
        Attributes source = null;
        if (!blank(in.seriesInstanceUid())) {
            if (web != null) {
                List<Attributes> metas = web.seriesMetadata(in.studyInstanceUid(), in.seriesInstanceUid());
                source = metas.isEmpty() ? null : metas.get(0);
            } else {
                List<Path> files = storage.resolveFiles(in.studyInstanceUid(), List.of(in.seriesInstanceUid()));
                source = files.isEmpty() ? null : derived.readHeader(files.get(0));
            }
            if (source == null) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (study=" + in.studyInstanceUid()
                        + ", series=" + in.seriesInstanceUid() + ")");
            }
        }
        int seriesNumber = in.seriesNumber() != null ? in.seriesNumber()
                : source == null ? 1
                : DerivedSeriesService.nextFreeSeriesNumber(source.getInt(Tag.SeriesNumber, 0) + 1000,
                        derived.existingSeriesNumbers(in.studyInstanceUid(), web));
        Built built = build(source, req, seriesNumber);
        if (web != null) {
            web.storeDatasets(built.instances());
        } else {
            for (Attributes a : built.instances()) {
                derived.ingest(a);
            }
        }
        log.info("volume series created: {} ({} instances) reference={}", built.seriesInstanceUid(),
                built.instances().size(), source == null ? "none" : in.seriesInstanceUid());
        return new Result(built.studyInstanceUid(), built.seriesInstanceUid(),
                built.instances().stream().map(a -> a.getString(Tag.SOPInstanceUID)).toList());
    }

    record Built(String studyInstanceUid, String seriesInstanceUid, List<Attributes> instances) {}

    /** 参照シリーズの 1 枚（無ければ null）と要求から、全スライスのデータセットを作る。保存はしない。 */
    Built build(Attributes source, VolumeSeriesRequest req, int seriesNumber) {
        validate(req);
        DerivedSeriesRequest in = req.series();
        boolean parametric = in.parametricMap() != null;
        String sourceModality = source == null ? null : source.getString(Tag.Modality, "OT");
        String modality = parametric ? "OT" : blank(req.modality()) ? sourceModality : req.modality();

        Attributes tmpl;
        if (source == null) {
            tmpl = newStudyTemplate(in.seriesDescription(), modality);
        } else {
            tmpl = new Attributes(source);
            if (!parametric && !modality.equalsIgnoreCase(sourceModality)) {
                tmpl.setString(Tag.SOPClassUID, VR.UI, sopClassOf(modality));
            }
            if (req.sameFrameOfReference() && blank(tmpl.getString(Tag.FrameOfReferenceUID))) {
                throw new IllegalArgumentException("参照シリーズに FrameOfReferenceUID が無いため、同じ座標系にできません");
            }
            // 定量の属性は参照に在るものだけを認める（単位の指定で Units が埋まる前に見る）
            List<String> missing = ModalityAttributeInheritance.missingRequired(tmpl, modality);
            if (!missing.isEmpty()) {
                throw new IllegalArgumentException("派生シリーズを作成できません: " + modality
                        + " の定量に必要な属性が参照シリーズにありません（" + String.join(", ", missing) + "）");
            }
        }

        boolean sameFrame = source != null && req.sameFrameOfReference();
        String study = tmpl.getString(Tag.StudyInstanceUID);
        String frameOfReference = sameFrame ? tmpl.getString(Tag.FrameOfReferenceUID) : UIDUtils.createUID();
        DerivedSeriesRequest inner = new DerivedSeriesRequest(study,
                source == null ? "new" : in.seriesInstanceUid(), in.seriesDescription(), seriesNumber,
                in.rows(), in.columns(), in.pixelSpacing(), in.sliceThickness(), in.spacingBetweenSlices(),
                in.imageOrientationPatient(), frameOfReference, in.derivationDescription(), in.rescaleSlope(),
                in.rescaleIntercept(), in.rescaleType(), in.pixelPaddingValue(), in.diffusionBValue(),
                in.windowCenter(), in.windowWidth(), in.imageType(), in.producer(), describedByCaller(in.parametricMap()), in.frames());
        derived.validate(inner);

        String seriesUid = UIDUtils.createUID();
        List<Attributes> out = new ArrayList<>(in.frames().size());
        for (DerivedSeriesRequest.Frame f : in.frames()) {
            byte[] px = Base64.getDecoder().decode(f.pixels());
            Attributes a = parametric
                    ? derived.buildParametricMapInstance(tmpl, inner, seriesUid, seriesNumber, f, px)
                    : derived.buildInstance(tmpl, inner, seriesUid, seriesNumber, modality, f, px);
            if (!sameFrame) {
                // 別の座標系なので、参照の画像を「この画素の元」とは書かない
                a.remove(Tag.SourceImageSequence);
                a.remove(Tag.PositionReferenceIndicator);
            }
            if (source == null) {
                if (UID.SecondaryCaptureImageStorage.equals(a.getString(Tag.SOPClassUID))) {
                    a.setString(Tag.ConversionType, VR.CS, "SYN");
                }
                copyNewStudy(tmpl, a);
            }
            out.add(a);
        }
        return new Built(study, seriesUid, out);
    }

    /** 元の無いデータ（数値ファントムなど）の患者・検査。実在の患者には結び付けない。 */
    private static Attributes newStudyTemplate(String description, String modality) {
        LocalDateTime now = LocalDateTime.now();
        String date = now.format(DateTimeFormatter.BASIC_ISO_DATE);
        String time = now.format(DateTimeFormatter.ofPattern("HHmmss"));
        Attributes t = new Attributes();
        t.setString(Tag.SOPClassUID, VR.UI, sopClassOf(modality));
        t.setString(Tag.PatientID, VR.LO, "PHANTOM");
        t.setString(Tag.PatientName, VR.PN, "PHANTOM");
        t.setNull(Tag.PatientBirthDate, VR.DA);
        t.setNull(Tag.PatientSex, VR.CS);
        t.setString(Tag.StudyInstanceUID, VR.UI, UIDUtils.createUID());
        t.setString(Tag.StudyDate, VR.DA, date);
        t.setString(Tag.StudyTime, VR.TM, time);
        t.setString(Tag.StudyID, VR.SH, "PHANTOM");
        t.setNull(Tag.AccessionNumber, VR.SH);
        t.setNull(Tag.ReferringPhysicianName, VR.PN);
        t.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 192");
        t.setString(Tag.StudyDescription, VR.LO, description);
        t.setString(Tag.ContentDate, VR.DA, date);
        t.setString(Tag.ContentTime, VR.TM, time);
        return t;
    }

    private static void copyNewStudy(Attributes tmpl, Attributes a) {
        a.setString(Tag.SeriesDate, VR.DA, tmpl.getString(Tag.StudyDate));
        a.setString(Tag.SeriesTime, VR.TM, tmpl.getString(Tag.StudyTime));
    }

    private static String sopClassOf(String modality) {
        return switch (modality) {
            case "CT" -> UID.CTImageStorage;
            case "MR" -> UID.MRImageStorage;
            case "PT" -> UID.PositronEmissionTomographyImageStorage;
            case "NM" -> UID.NuclearMedicineImageStorage;
            default -> UID.SecondaryCaptureImageStorage;
        };
    }

    static void validate(VolumeSeriesRequest req) {
        DerivedSeriesRequest s = req == null ? null : req.series();
        require(s != null, "series がありません");
        require(s.producer() != null && !blank(s.producer().id()), "producer がありません");
        require(!blank(s.seriesDescription()), "seriesDescription は必須です");
        require(blank(s.studyInstanceUid()) == blank(s.seriesInstanceUid()),
                "studyInstanceUid と seriesInstanceUid は両方指定するか、両方省略してください");
        require(blank(req.modality()) || MODALITIES.contains(req.modality()), "未対応の modality です: " + req.modality());
        if (blank(s.seriesInstanceUid())) {
            require(!req.sameFrameOfReference(), "参照が無いのに sameFrameOfReference は指定できません");
            if (s.parametricMap() == null) {
                require(!blank(req.modality()), "参照が無いときは modality が必要です");
                require(!"PT".equals(req.modality()), "PT は定量に必要な属性を持つ参照シリーズが必要です");
            }
        }
        require(s.rows() > 0 && s.columns() > 0, "rows / columns が不正です");
        require(s.pixelSpacing() != null && s.pixelSpacing().length == 2 && positive(s.pixelSpacing()[0])
                && positive(s.pixelSpacing()[1]), "pixelSpacing は正の 2 要素です");
        require(positive(s.sliceThickness()) && positive(s.spacingBetweenSlices()), "スライスの厚さと間隔は正の値です");

        double[] iop = s.imageOrientationPatient();
        require(iop != null && iop.length == 6 && finite(iop), "imageOrientationPatient は有限の 6 要素です");
        double[] r = {iop[0], iop[1], iop[2]};
        double[] c = {iop[3], iop[4], iop[5]};
        require(Math.abs(dot(r, r) - 1) <= DIRECTION_TOLERANCE && Math.abs(dot(c, c) - 1) <= DIRECTION_TOLERANCE
                && Math.abs(dot(r, c)) <= DIRECTION_TOLERANCE, "imageOrientationPatient が直交する単位ベクトルではありません");
        double[] n = {r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]};

        require(s.frames() != null && !s.frames().isEmpty(), "frames が空です");
        require(s.rescaleSlope() == null || (Double.isFinite(s.rescaleSlope()) && s.rescaleSlope() != 0),
                "rescaleSlope が不正です");
        require(s.rescaleIntercept() == null || Double.isFinite(s.rescaleIntercept()), "rescaleIntercept が不正です");
        long bytes = (long) s.rows() * s.columns() * (s.parametricMap() != null ? 4 : 2);
        double step = 0;
        double[] previous = null;
        for (int i = 0; i < s.frames().size(); i++) {
            DerivedSeriesRequest.Frame f = s.frames().get(i);
            require(f != null && f.instanceNumber() == i + 1, "instanceNumber は 1 からの連番です");
            double[] ipp = f.imagePositionPatient();
            require(ipp != null && ipp.length == 3 && finite(ipp), "imagePositionPatient がありません (instance=" + (i + 1) + ")");
            require(f.pixels() != null && Base64.getDecoder().decode(f.pixels()).length == bytes,
                    "画素の大きさが格子と一致しません (instance=" + (i + 1) + ")");
            if (previous != null) {
                double d = dot(new double[] {ipp[0] - previous[0], ipp[1] - previous[1], ipp[2] - previous[2]}, n);
                if (i == 1) {
                    step = d;
                }
                require(Math.abs(Math.abs(d) - s.spacingBetweenSlices()) <= POSITION_TOLERANCE_MM
                        && Math.abs(d - step) <= POSITION_TOLERANCE_MM,
                        "スライスの位置が間隔と一致しません (instance=" + (i + 1) + ")");
            }
            previous = ipp;
        }
    }

    private static void require(boolean ok, String message) {
        if (!ok) {
            throw new IllegalArgumentException(message);
        }
    }

    private static boolean blank(String s) {
        return s == null || s.isBlank();
    }

    private static boolean positive(double v) {
        return Double.isFinite(v) && v > 0;
    }

    private static boolean finite(double[] v) {
        for (double x : v) {
            if (!Double.isFinite(x)) {
                return false;
            }
        }
        return true;
    }

    private static double dot(double[] a, double[] b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    }
    private static DerivedSeriesRequest.ParametricMap describedByCaller(DerivedSeriesRequest.ParametricMap pm) {
        return pm == null ? null
                : new DerivedSeriesRequest.ParametricMap(pm.label(), pm.explanation(), pm.unitCode(), pm.unitMeaning(), true);
    }
}
