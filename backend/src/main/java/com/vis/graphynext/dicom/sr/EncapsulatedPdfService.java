/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.EquipmentIdentity;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import com.vis.graphynext.nondicom.NonDicomConverter;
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
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;

/**
 * PDF の文書を Encapsulated PDF Storage として保存する。
 *
 * <p>雛形の取り方と保存先（standalone は保管庫、web は STOW-RS）は SR（{@link MeasurementReportService}）と同じ。
 */
@Service
public class EncapsulatedPdfService {

    private static final Logger log = LoggerFactory.getLogger(EncapsulatedPdfService.class);

    /** PDF の大きさの上限。 */
    static final int MAX_BYTES = 32 * 1024 * 1024;

    private static final DateTimeFormatter DA = DateTimeFormatter.ofPattern("yyyyMMdd");
    private static final DateTimeFormatter TM = DateTimeFormatter.ofPattern("HHmmss");

    private final MeasurementReportService reports;
    private final ObjectProvider<WebDicomDataService> webProvider;

    public EncapsulatedPdfService(MeasurementReportService reports, ObjectProvider<WebDicomDataService> webProvider) {
        this.reports = reports;
        this.webProvider = webProvider;
    }

    public MeasurementReportService.Result create(EncapsulatedPdfRequest req) throws IOException {
        if (req == null || req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid は必須です");
        }
        byte[] pdf = decode(req.pdfBase64());

        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        Attributes tmpl = web != null
                ? MeasurementReportService.webTemplate(web, req.studyInstanceUid())
                : reports.localTemplate(req.studyInstanceUid());

        Attributes doc = build(tmpl, req, pdf, LocalDateTime.now());
        if (web != null) {
            web.storeDatasets(List.of(doc));
        } else {
            reports.ingest(doc);
        }
        log.info("Encapsulated PDF created: study={} series={} sop={} bytes={}",
                req.studyInstanceUid(), doc.getString(Tag.SeriesInstanceUID), doc.getString(Tag.SOPInstanceUID), pdf.length);
        return new MeasurementReportService.Result(doc.getString(Tag.SeriesInstanceUID), doc.getString(Tag.SOPInstanceUID));
    }

    public static byte[] decode(String base64) {
        if (base64 == null || base64.isBlank()) {
            throw new IllegalArgumentException("PDF がありません");
        }
        // 復号する前に大きさを見る（Base64 は元の約 4/3）
        if (base64.length() / 4 * 3 > MAX_BYTES + 3) {
            throw new IllegalArgumentException("PDF が大きすぎます");
        }
        byte[] pdf = Base64.getDecoder().decode(base64);
        if (pdf.length > MAX_BYTES) {
            throw new IllegalArgumentException("PDF が大きすぎます");
        }
        if (pdf.length < 5 || pdf[0] != '%' || pdf[1] != 'P' || pdf[2] != 'D' || pdf[3] != 'F' || pdf[4] != '-') {
            throw new IllegalArgumentException("PDF ではありません");
        }
        return pdf;
    }

    /** {@code tmpl} は同じスタディの代表インスタンスのヘッダ（患者・検査の出所）。 */
    public Attributes build(Attributes tmpl, EncapsulatedPdfRequest req, byte[] pdf, LocalDateTime now) {
        String studyUid = tmpl.getString(Tag.StudyInstanceUID, req.studyInstanceUid());
        NonDicomConverter.Ctx ctx = new NonDicomConverter.Ctx(
                tmpl.getString(Tag.PatientID), tmpl.getString(Tag.PatientName),
                tmpl.getString(Tag.PatientBirthDate), tmpl.getString(Tag.PatientSex),
                studyUid, tmpl.getString(Tag.StudyDate), tmpl.getString(Tag.StudyTime),
                tmpl.getString(Tag.StudyDescription), tmpl.getString(Tag.AccessionNumber),
                UIDUtils.createUID(), 9002, seriesDescription(req), "DOC", 1);
        String title = req.documentTitle() == null || req.documentTitle().isBlank() ? "Report" : req.documentTitle().trim();
        Attributes a = NonDicomConverter.encapsulatedPdf(ctx, title, pdf);
        a.setString(Tag.StudyID, VR.SH, tmpl.getString(Tag.StudyID, ""));
        a.setString(Tag.ReferringPhysicianName, VR.PN, tmpl.getString(Tag.ReferringPhysicianName, ""));
        a.setString(Tag.ContentDate, VR.DA, now.format(DA));
        a.setString(Tag.ContentTime, VR.TM, now.format(TM));
        a.setNull(Tag.AcquisitionDateTime, VR.DT);
        a.newSequence(Tag.ConceptNameCodeSequence, 0);
        // 文書の中に患者情報が書かれる
        a.setString(Tag.BurnedInAnnotation, VR.CS, "YES");
        a.setInt(Tag.EncapsulatedDocumentLength, VR.UL, pdf.length);
        EquipmentIdentity.apply(a);
        MeasurementReportRequest.Producer p = req.producer();
        if (p != null && p.id() != null) {
            Attributes eq = new Attributes();
            eq.setString(Tag.Manufacturer, VR.LO, "GRAPHY-Next plugin");
            eq.setString(Tag.ManufacturerModelName, VR.LO, p.name() != null ? p.name() : p.id());
            eq.setString(Tag.SoftwareVersions, VR.LO, p.version() != null ? p.version() : "");
            eq.setString(Tag.ContributionDescription, VR.ST, "Document produced by plugin " + p.id());
            a.newSequence(Tag.ContributingEquipmentSequence, 1).add(eq);
        }
        return a;
    }

    static String seriesDescription(EncapsulatedPdfRequest req) {
        String desc = req.seriesDescription() != null && !req.seriesDescription().isBlank()
                ? req.seriesDescription().trim()
                : "Report";
        if (req.producer() != null && !desc.startsWith(MeasurementReportService.PLUGIN_PREFIX)) {
            desc = MeasurementReportService.PLUGIN_PREFIX + desc;
        }
        return desc.length() <= 64 ? desc : desc.substring(0, 64);
    }
}
