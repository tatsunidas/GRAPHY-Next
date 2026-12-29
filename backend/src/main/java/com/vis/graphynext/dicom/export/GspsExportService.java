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
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 2D の ROI・注釈を DICOM GSPS（Grayscale Softcopy Presentation State・11.1）にして保存する。
 *
 * <p>XA 専用の {@code XaPresentationStateWriter}（11.5・1 画像だけ参照・図形は全画像に掛かる）とは別の実装。
 * こちらは<b>画像ごと</b>に Graphic Annotation を持ち、各項目が {@code ReferencedImageSequence} で
 * その画像（多フレームならフレーム）を名指しする。図形は POINT と POLYLINE だけ。
 */
@Service
public class GspsExportService {

    private static final Logger log = LoggerFactory.getLogger(GspsExportService.class);

    /** 参照元の SeriesNumber に足す値（RTSTRUCT の +5100 と重ならない）。 */
    static final int SERIES_NUMBER_OFFSET = 5200;
    private static final String LAYER = "GRAPHY";
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("yyyyMMdd");
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HHmmss");

    private final DicomStorageService storage;
    /** web モードのときだけ存在（STOW-RS 書き戻し用）。standalone では null。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    public GspsExportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this.storage = storage;
        this.webProvider = webProvider;
    }

    public record Result(String seriesInstanceUid, String sopInstanceUid) {
    }

    public Result export(GspsExportRequest req) throws IOException {
        validate(req);
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        Attributes tmpl;
        if (web != null) {
            List<Attributes> metas = web.seriesMetadata(req.studyInstanceUid(), req.seriesInstanceUid());
            if (metas.isEmpty()) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (web, study="
                        + req.studyInstanceUid() + ", series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = metas.get(0);
        } else {
            List<Path> srcFiles = storage.resolveFiles(req.studyInstanceUid(), List.of(req.seriesInstanceUid()));
            if (srcFiles.isEmpty()) {
                throw new IllegalArgumentException("参照シリーズが見つかりません (study=" + req.studyInstanceUid()
                        + ", series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = readHeader(srcFiles.get(0));
        }
        Attributes a = build(tmpl, req);
        if (web != null) {
            web.storeDatasets(List.of(a)); // STOW-RS で PACS へ保存
        } else {
            ingest(a);
        }
        log.info("GSPS exported: series={} sop={} graphics={} texts={} from {}",
                a.getString(Tag.SeriesInstanceUID), a.getString(Tag.SOPInstanceUID),
                req.graphics() == null ? 0 : req.graphics().size(),
                req.texts() == null ? 0 : req.texts().size(), req.seriesInstanceUid());
        return new Result(a.getString(Tag.SeriesInstanceUID), a.getString(Tag.SOPInstanceUID));
    }

    /** 雛形（参照シリーズの 1 枚のヘッダ）とリクエストから GSPS のデータセットを作る。保存はしない。 */
    static Attributes build(Attributes tmpl, GspsExportRequest req) {
        String srcClassUid = tmpl.getString(Tag.SOPClassUID);
        LocalDateTime now = LocalDateTime.now();

        Attributes a = new Attributes();
        for (int tag : new int[] { Tag.PatientID, Tag.PatientName, Tag.PatientBirthDate, Tag.PatientSex,
                Tag.StudyInstanceUID, Tag.StudyDate, Tag.StudyTime, Tag.StudyID, Tag.AccessionNumber,
                Tag.ReferringPhysicianName, Tag.StudyDescription }) {
            copyTag(tmpl, a, tag);
        }
        a.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 192");
        a.setString(Tag.SOPClassUID, VR.UI, UID.GrayscaleSoftcopyPresentationStateStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, UIDUtils.createUID());
        a.setString(Tag.Modality, VR.CS, "PR");
        a.setString(Tag.SeriesInstanceUID, VR.UI, UIDUtils.createUID());
        a.setInt(Tag.SeriesNumber, VR.IS, tmpl.getInt(Tag.SeriesNumber, 0) + SERIES_NUMBER_OFFSET);
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        a.setString(Tag.SeriesDate, VR.DA, now.format(DATE));
        a.setString(Tag.SeriesTime, VR.TM, now.format(TIME));
        a.setString(Tag.SeriesDescription, VR.LO, seriesDescription(req));
        a.setString(Tag.ContentDate, VR.DA, now.format(DATE));
        a.setString(Tag.ContentTime, VR.TM, now.format(TIME));
        EquipmentIdentity.apply(a);
        addProducer(a, req);

        // Presentation State Identification
        a.setString(Tag.PresentationCreationDate, VR.DA, now.format(DATE));
        a.setString(Tag.PresentationCreationTime, VR.TM, now.format(TIME));
        a.setString(Tag.ContentLabel, VR.CS, toContentLabel(req.label()));
        a.setString(Tag.ContentDescription, VR.LO,
                req.producer() == null ? "GRAPHY-Next 2D annotations" : "Plugin annotations");
        a.setString(Tag.ContentCreatorName, VR.PN, "");

        // 画像（SOP＋フレーム）ごとに図形・文字をまとめる。出現順を保つ。
        Map<String, ImageAnn> byImage = new LinkedHashMap<>();
        Set<String> refSops = new LinkedHashSet<>();
        if (req.graphics() != null) {
            for (GspsExportRequest.Graphic g : req.graphics()) {
                byImage.computeIfAbsent(key(g.sopInstanceUid(), g.frameNumber()),
                        k -> new ImageAnn(g.sopInstanceUid(), g.frameNumber())).graphics.add(g);
                refSops.add(g.sopInstanceUid());
            }
        }
        if (req.texts() != null) {
            for (GspsExportRequest.Text t : req.texts()) {
                byImage.computeIfAbsent(key(t.sopInstanceUid(), t.frameNumber()),
                        k -> new ImageAnn(t.sopInstanceUid(), t.frameNumber())).texts.add(t);
                refSops.add(t.sopInstanceUid());
            }
        }

        // Presentation State Relationship: 注釈が乗る画像を、参照シリーズの下に並べる。
        Attributes refSeries = new Attributes();
        refSeries.setString(Tag.SeriesInstanceUID, VR.UI, req.seriesInstanceUid());
        Sequence refImgs = refSeries.newSequence(Tag.ReferencedImageSequence, refSops.size());
        for (ImageAnn ia : byImage.values()) {
            // 同じ SOP の別フレームは項目を分けて並べる（フレーム番号つき）。
            refImgs.add(imageRef(srcClassUid, ia.sop, ia.frame));
        }
        a.newSequence(Tag.ReferencedSeriesSequence, 1).add(refSeries);

        // Displayed Area Selection（必須）: 画像全体。
        int rows = tmpl.getInt(Tag.Rows, 0);
        int cols = tmpl.getInt(Tag.Columns, 0);
        if (rows <= 0 || cols <= 0) {
            // Displayed Area は必須（Type 1）。サイズを偽って書かない。
            throw new IllegalArgumentException("参照画像の大きさ（Rows/Columns）が取れないため、GSPS を作れません");
        }
        Attributes da = new Attributes();
        da.setInt(Tag.DisplayedAreaTopLeftHandCorner, VR.SL, 1, 1);
        da.setInt(Tag.DisplayedAreaBottomRightHandCorner, VR.SL, cols, rows);
        da.setString(Tag.PresentationSizeMode, VR.CS, "SCALE TO FIT");
        a.newSequence(Tag.DisplayedAreaSelectionSequence, 1).add(da);
        a.setString(Tag.PresentationLUTShape, VR.CS, "IDENTITY");

        // Graphic Layer
        Attributes layer = new Attributes();
        layer.setString(Tag.GraphicLayer, VR.CS, LAYER);
        layer.setInt(Tag.GraphicLayerOrder, VR.IS, 1);
        a.newSequence(Tag.GraphicLayerSequence, 1).add(layer);

        // Graphic Annotation: 画像ごとに 1 項目。
        Sequence anns = a.newSequence(Tag.GraphicAnnotationSequence, byImage.size());
        for (ImageAnn ia : byImage.values()) {
            Attributes ga = new Attributes();
            ga.newSequence(Tag.ReferencedImageSequence, 1).add(imageRef(srcClassUid, ia.sop, ia.frame));
            ga.setString(Tag.GraphicLayer, VR.CS, LAYER);
            if (!ia.graphics.isEmpty()) {
                Sequence gos = ga.newSequence(Tag.GraphicObjectSequence, ia.graphics.size());
                for (GspsExportRequest.Graphic g : ia.graphics) gos.add(graphicObject(g));
            }
            if (!ia.texts.isEmpty()) {
                Sequence tos = ga.newSequence(Tag.TextObjectSequence, ia.texts.size());
                for (GspsExportRequest.Text t : ia.texts) tos.add(textObject(t));
            }
            anns.add(ga);
        }
        return a;
    }

    // --- helpers ---

    /** プラグインの出力は、派生シリーズと同じ接頭辞を付ける。 */
    private static String seriesDescription(GspsExportRequest req) {
        String base = req.seriesDescription() == null || req.seriesDescription().isBlank()
                ? "GRAPHY-Next Annotations" : req.seriesDescription().trim();
        String s = req.producer() == null || base.startsWith("[Plugin] ") ? base : "[Plugin] " + base;
        return s.length() <= 64 ? s : s.substring(0, 64);
    }

    private static void addProducer(Attributes a, GspsExportRequest req) {
        var p = req.producer();
        if (p == null) {
            return;
        }
        Attributes eq = new Attributes(4);
        eq.setString(Tag.Manufacturer, VR.LO, "GRAPHY-Next plugin");
        eq.setString(Tag.ManufacturerModelName, VR.LO, p.name() != null && !p.name().isBlank() ? p.name() : p.id());
        eq.setString(Tag.SoftwareVersions, VR.LO, p.version() != null ? p.version() : "");
        eq.setString(Tag.ContributionDescription, VR.ST, "Presentation state produced by plugin " + p.id());
        a.newSequence(Tag.ContributingEquipmentSequence, 1).add(eq);
        if (p.algorithm() != null) {
            a.getSequence(Tag.ContributingEquipmentSequence).add(p.algorithm().equipmentItem());
        }
    }

    static void validate(GspsExportRequest req) {
        if (req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()
                || req.seriesInstanceUid() == null || req.seriesInstanceUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid / seriesInstanceUid は必須です");
        }
        int g = req.graphics() == null ? 0 : req.graphics().size();
        int t = req.texts() == null ? 0 : req.texts().size();
        if (g + t == 0) {
            throw new IllegalArgumentException("図形も文字もありません");
        }
        if (req.graphics() != null) {
            for (GspsExportRequest.Graphic x : req.graphics()) {
                requireSop(x.sopInstanceUid(), x.frameNumber());
                String type = x.type() == null ? "" : x.type();
                int n = x.points() == null ? 0 : x.points().length;
                if (n % 2 != 0) {
                    throw new IllegalArgumentException("図形の点列は x,y の組です（要素数が偶数であること）");
                }
                switch (type) {
                    case "POINT" -> {
                        if (n != 2) throw new IllegalArgumentException("POINT は 1 点だけです");
                    }
                    case "POLYLINE" -> {
                        if (n < 4) throw new IllegalArgumentException("POLYLINE は 2 点以上が必要です");
                    }
                    default -> throw new IllegalArgumentException("未対応の図形の種類です: " + type);
                }
                for (double v : x.points()) {
                    if (!Double.isFinite(v)) throw new IllegalArgumentException("座標に有限でない値があります");
                }
            }
        }
        if (req.texts() != null) {
            for (GspsExportRequest.Text x : req.texts()) {
                requireSop(x.sopInstanceUid(), x.frameNumber());
                if (x.text() == null || x.text().isBlank()) {
                    throw new IllegalArgumentException("文字が空です");
                }
                if (!Double.isFinite(x.anchorX()) || !Double.isFinite(x.anchorY())) {
                    throw new IllegalArgumentException("文字の位置に有限でない値があります");
                }
            }
        }
    }

    private static void requireSop(String sop, Integer frame) {
        if (sop == null || sop.isBlank()) {
            throw new IllegalArgumentException("参照画像（sopInstanceUid）がありません");
        }
        if (frame != null && frame < 1) {
            throw new IllegalArgumentException("フレーム番号は 1 以上です");
        }
    }

    private static final class ImageAnn {
        final String sop;
        final Integer frame;
        final java.util.ArrayList<GspsExportRequest.Graphic> graphics = new java.util.ArrayList<>();
        final java.util.ArrayList<GspsExportRequest.Text> texts = new java.util.ArrayList<>();

        ImageAnn(String sop, Integer frame) {
            this.sop = sop;
            this.frame = frame;
        }
    }

    private static String key(String sop, Integer frame) {
        return sop + "#" + (frame == null ? 0 : frame);
    }

    private static Attributes imageRef(String sopClassUid, String sop, Integer frame) {
        Attributes item = new Attributes();
        if (sopClassUid != null) item.setString(Tag.ReferencedSOPClassUID, VR.UI, sopClassUid);
        item.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
        if (frame != null) item.setInt(Tag.ReferencedFrameNumber, VR.IS, frame);
        return item;
    }

    private static Attributes graphicObject(GspsExportRequest.Graphic g) {
        int n = g.points().length / 2;
        float[] data = new float[g.points().length];
        for (int i = 0; i < data.length; i++) data[i] = (float) g.points()[i];
        Attributes o = new Attributes();
        o.setString(Tag.GraphicAnnotationUnits, VR.CS, "PIXEL");
        o.setInt(Tag.GraphicDimensions, VR.US, 2);
        o.setInt(Tag.NumberOfGraphicPoints, VR.US, n);
        o.setFloat(Tag.GraphicData, VR.FL, data);
        o.setString(Tag.GraphicType, VR.CS, "POINT".equals(g.type()) ? "POINT" : "POLYLINE");
        o.setString(Tag.GraphicFilled, VR.CS, "N");
        return o;
    }

    private static Attributes textObject(GspsExportRequest.Text t) {
        Attributes o = new Attributes();
        o.setString(Tag.UnformattedTextValue, VR.ST, t.text());
        o.setFloat(Tag.AnchorPoint, VR.FL, (float) t.anchorX(), (float) t.anchorY());
        o.setString(Tag.AnchorPointAnnotationUnits, VR.CS, "PIXEL");
        o.setString(Tag.AnchorPointVisibility, VR.CS, "N");
        return o;
    }

    /** ContentLabel は CS（大文字・英数と _ のみ・16 文字）。整形して必ず値を入れる（Type 1）。 */
    static String toContentLabel(String raw) {
        String base = raw == null || raw.isBlank() ? "GRAPHY_PR" : raw;
        String up = base.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9_]", "_");
        return up.length() > 16 ? up.substring(0, 16) : up;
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
        Path tmp = Files.createTempFile("gsps-", ".dcm");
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
