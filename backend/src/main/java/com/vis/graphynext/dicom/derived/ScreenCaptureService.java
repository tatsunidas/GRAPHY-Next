/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.vis.graphynext.dicom.EquipmentIdentity;
import com.vis.graphynext.dicom.Utf8Output;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.util.UIDUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Date;
import java.util.Iterator;
import java.util.List;

/**
 * 画面に表示している画像を Secondary Capture（RGB 8 bit）として、元と同じ検査の新しいシリーズに保存する。
 *
 * <p>画素は見た目そのもの（W/L・LUT・注釈を焼き込んだ後）なので、元の窓・Rescale・患者座標の幾何は写さない。
 */
@Service
public class ScreenCaptureService {

    private static final Logger log = LoggerFactory.getLogger(ScreenCaptureService.class);

    static final String DEFAULT_SERIES_DESCRIPTION = "GRAPHY SC";

    private static final byte[] PNG_SIGNATURE = {(byte) 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
    /** Rows / Columns（US）に書ける最大値。 */
    private static final int MAX_SIDE = 0xFFFF;

    /** 元から写す患者・検査の属性。表示条件と装置の属性は写さない。 */
    private static final int[] INHERITED = {
            Tag.SpecificCharacterSet,
            Tag.PatientID, Tag.PatientName, Tag.PatientBirthDate, Tag.PatientSex, Tag.PatientAge,
            Tag.StudyInstanceUID, Tag.StudyDate, Tag.StudyTime, Tag.StudyID,
            Tag.AccessionNumber, Tag.StudyDescription, Tag.ReferringPhysicianName,
    };

    /** 生成結果。 */
    public record Result(String seriesInstanceUid, String sopInstanceUid, int seriesNumber) {}

    private final DerivedSeriesService derived;
    private final com.vis.graphynext.dicom.store.DicomStorageService storage;
    private final ObjectProvider<WebDicomDataService> webProvider;
    private final String appVersion;
    /** 展開後の画像に使ってよいバイト数（JVM の上限メモリから決める）。 */
    private final long maxDecodedBytes;

    @Autowired
    public ScreenCaptureService(DerivedSeriesService derived,
                                com.vis.graphynext.dicom.store.DicomStorageService storage,
                                ObjectProvider<WebDicomDataService> webProvider,
                                @Value("${graphy.version:dev}") String appVersion) {
        this(derived, storage, webProvider, appVersion, Runtime.getRuntime().maxMemory() / 4);
    }

    ScreenCaptureService(DerivedSeriesService derived,
                         com.vis.graphynext.dicom.store.DicomStorageService storage,
                         ObjectProvider<WebDicomDataService> webProvider,
                         String appVersion, long maxDecodedBytes) {
        this.derived = derived;
        this.storage = storage;
        this.webProvider = webProvider;
        this.appVersion = appVersion;
        this.maxDecodedBytes = maxDecodedBytes;
    }

    public Result create(ScreenCaptureRequest req, byte[] png) throws IOException {
        validate(req);
        BufferedImage image = decodePng(png);

        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        Attributes tmpl;
        if (web != null) {
            List<Attributes> metas = web.seriesMetadata(req.studyInstanceUid(), req.seriesInstanceUid());
            if (metas.isEmpty()) {
                throw new IllegalArgumentException("元シリーズが見つかりません (web, series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = metas.get(0);
        } else {
            List<Path> files = storage.resolveFiles(req.studyInstanceUid(), List.of(req.seriesInstanceUid()));
            if (files.isEmpty()) {
                throw new IllegalArgumentException("元シリーズが見つかりません (series=" + req.seriesInstanceUid() + ")");
            }
            tmpl = derived.readHeader(files.get(0));
        }

        int seriesNumber = DerivedSeriesService.nextFreeSeriesNumber(tmpl.getInt(Tag.SeriesNumber, 0) + 1000,
                derived.existingSeriesNumbers(req.studyInstanceUid(), web));
        Attributes a = build(tmpl, req, image, UIDUtils.createUID(), seriesNumber, new Date());
        if (web != null) {
            web.storeDatasets(List.of(a));
        } else {
            derived.ingest(a);
        }
        log.info("secondary capture created: series {} from {} [{}]", a.getString(Tag.SeriesInstanceUID),
                req.seriesInstanceUid(), web != null ? "STOW-RS" : "local");
        return new Result(a.getString(Tag.SeriesInstanceUID), a.getString(Tag.SOPInstanceUID), seriesNumber);
    }

    private static void validate(ScreenCaptureRequest req) {
        if (isBlank(req.studyInstanceUid()) || isBlank(req.seriesInstanceUid())) {
            throw new IllegalArgumentException("studyInstanceUid / seriesInstanceUid は必須です");
        }
        double[] s = req.pixelSpacing();
        if (s != null && (s.length != 2 || !(s[0] > 0 && s[1] > 0 && Double.isFinite(s[0]) && Double.isFinite(s[1])))) {
            throw new IllegalArgumentException("pixelSpacing は正の 2 値にしてください");
        }
    }

    /** PNG だけを受ける。大きさはヘッダで確かめてから展開する。 */
    BufferedImage decodePng(byte[] png) {
        if (png == null || png.length < PNG_SIGNATURE.length
                || !Arrays.equals(png, 0, PNG_SIGNATURE.length, PNG_SIGNATURE, 0, PNG_SIGNATURE.length)) {
            throw new IllegalArgumentException("画像は PNG で送ってください");
        }
        try (ImageInputStream in = ImageIO.createImageInputStream(new ByteArrayInputStream(png))) {
            Iterator<ImageReader> readers = ImageIO.getImageReaders(in);
            if (!readers.hasNext()) {
                throw new IllegalArgumentException("PNG が読めません");
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(in);
                int w = reader.getWidth(0);
                int h = reader.getHeight(0);
                if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE || (long) w * h * 4 > maxDecodedBytes) {
                    throw new IllegalArgumentException("画像が大きすぎます (" + w + "x" + h + ")");
                }
                return reader.read(0);
            } finally {
                reader.dispose();
            }
        } catch (IOException | IndexOutOfBoundsException e) {
            throw new IllegalArgumentException("PNG が読めません: " + e.getMessage(), e);
        }
    }

    Attributes build(Attributes tmpl, ScreenCaptureRequest req, BufferedImage image,
                     String seriesUid, int seriesNumber, Date now) {
        Attributes a = new Attributes();
        for (int tag : INHERITED) {
            DerivedSeriesService.copyTag(tmpl, a, tag);
        }
        if (a.getString(Tag.StudyInstanceUID) == null) {
            a.setString(Tag.StudyInstanceUID, VR.UI, req.studyInstanceUid());
        }
        a.setString(Tag.Modality, VR.CS, tmpl.getString(Tag.Modality, "OT"));
        a.setString(Tag.SOPClassUID, VR.UI, UID.SecondaryCaptureImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, UIDUtils.createUID());
        a.setString(Tag.SeriesInstanceUID, VR.UI, seriesUid);
        a.setInt(Tag.SeriesNumber, VR.IS, seriesNumber);
        a.setString(Tag.SeriesDescription, VR.LO,
                limit(isBlank(req.seriesDescription()) ? DEFAULT_SERIES_DESCRIPTION : req.seriesDescription().trim(), 64));
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        a.setString(Tag.ImageType, VR.CS, "DERIVED", "SECONDARY");
        a.setString(Tag.DerivationDescription, VR.ST, limit(isBlank(req.derivationDescription())
                ? "Screen capture of the 2D view (GRAPHY-Next)" : req.derivationDescription().trim(), 1024));

        a.setString(Tag.ConversionType, VR.CS, "WSD");
        EquipmentIdentity.apply(a);
        a.setString(Tag.SecondaryCaptureDeviceManufacturer, VR.LO, EquipmentIdentity.MANUFACTURER);
        a.setString(Tag.SecondaryCaptureDeviceManufacturerModelName, VR.LO, EquipmentIdentity.MODEL);
        a.setString(Tag.SecondaryCaptureDeviceSoftwareVersions, VR.LO, limit(appVersion, 64));
        a.setDate(Tag.DateOfSecondaryCapture, VR.DA, now);
        a.setDate(Tag.TimeOfSecondaryCapture, VR.TM, now);
        a.setDate(Tag.ContentDate, VR.DA, now);
        a.setDate(Tag.ContentTime, VR.TM, now);

        // 患者を特定できる文字を焼き込んだら YES。そうでなければ元の画素の申告を引き継ぐ。
        if (req.containsPatientText()) {
            a.setString(Tag.BurnedInAnnotation, VR.CS, "YES");
        } else {
            DerivedSeriesService.copyTag(tmpl, a, Tag.BurnedInAnnotation);
        }
        if ("01".equals(tmpl.getString(Tag.LossyImageCompression))) {
            DerivedSeriesService.copyLossyImageCompression(tmpl, a);
        }
        if (!isBlank(req.sourceSopClassUid()) && !isBlank(req.sourceSopInstanceUid())) {
            Attributes ref = new Attributes(3);
            ref.setString(Tag.ReferencedSOPClassUID, VR.UI, req.sourceSopClassUid());
            ref.setString(Tag.ReferencedSOPInstanceUID, VR.UI, req.sourceSopInstanceUid());
            if (req.sourceFrameNumber() != null) {
                ref.setInt(Tag.ReferencedFrameNumber, VR.IS, req.sourceFrameNumber());
            }
            a.newSequence(Tag.SourceImageSequence, 1).add(ref);
        }
        if (req.pixelSpacing() != null) {
            a.setDouble(Tag.PixelSpacing, VR.DS, req.pixelSpacing());
        }

        int w = image.getWidth();
        int h = image.getHeight();
        byte[] px = new byte[Math.multiplyExact(Math.multiplyExact(w, h), 3) + ((w * h * 3) & 1)];
        int[] row = new int[w];
        int i = 0;
        for (int y = 0; y < h; y++) {
            image.getRGB(0, y, w, 1, row, 0, w);
            for (int argb : row) {
                int alpha = argb >>> 24; // 透明な所は黒の上に重ねた色にする
                px[i++] = (byte) (((argb >> 16 & 0xff) * alpha + 127) / 255);
                px[i++] = (byte) (((argb >> 8 & 0xff) * alpha + 127) / 255);
                px[i++] = (byte) (((argb & 0xff) * alpha + 127) / 255);
            }
        }
        a.setInt(Tag.Rows, VR.US, h);
        a.setInt(Tag.Columns, VR.US, w);
        a.setInt(Tag.SamplesPerPixel, VR.US, 3);
        a.setString(Tag.PhotometricInterpretation, VR.CS, "RGB");
        a.setInt(Tag.PlanarConfiguration, VR.US, 0);
        a.setInt(Tag.BitsAllocated, VR.US, 8);
        a.setInt(Tag.BitsStored, VR.US, 8);
        a.setInt(Tag.HighBit, VR.US, 7);
        a.setInt(Tag.PixelRepresentation, VR.US, 0);
        a.setBytes(Tag.PixelData, VR.OB, px);
        Utf8Output.apply(a); // 元からの写しがすべて終わった後で呼ぶ
        return a;
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    private static String limit(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max);
    }
}
