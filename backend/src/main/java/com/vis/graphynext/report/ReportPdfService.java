/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import com.vis.graphynext.dicom.sr.EncapsulatedPdfRequest;
import com.vis.graphynext.dicom.sr.EncapsulatedPdfService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * 確定したレポートの DICOM PDF（Encapsulated PDF）。PDF そのものは画面側で作り、ここは DICOM にして保管する。
 * 患者・検査・題名は画面の指定を使わず、レポートの記録と、SR と同じ代表インスタンスから取る。
 */
@Service
public class ReportPdfService {

    /** 同じ検査のレポートの SR（9001）・KO（9002）の次。 */
    static final int SERIES_NUMBER = 9003;

    private final ReportService reports;
    private final EncapsulatedPdfService pdfs;

    public ReportPdfService(ReportService reports, EncapsulatedPdfService pdfs) {
        this.reports = reports;
        this.pdfs = pdfs;
    }

    /** 紙面の患者・検査の欄。値が無い項目は空文字。 */
    public record PdfInfo(String patientId, String patientName, String patientBirthDate, String patientSex,
                          String studyDate, String studyDescription, String accessionNumber,
                          String referringPhysician, String aiDraftNote) {
    }

    @Transactional(readOnly = true)
    public PdfInfo info(String id) throws IOException {
        Report r = finalized(id);
        Attributes t = reports.resolveIdentityTemplate(r.getStudyInstanceUid());
        String referring = r.getReferringPhysician() != null && !r.getReferringPhysician().isBlank()
                ? r.getReferringPhysician()
                : t.getString(Tag.ReferringPhysicianName, "");
        return new PdfInfo(t.getString(Tag.PatientID, ""), t.getString(Tag.PatientName, ""),
                t.getString(Tag.PatientBirthDate, ""), t.getString(Tag.PatientSex, ""),
                t.getString(Tag.StudyDate, ""), t.getString(Tag.StudyDescription, ""),
                t.getString(Tag.AccessionNumber, ""), referring,
                Objects.toString(r.aiDraftNote(), ""));
    }

    @Transactional
    public ReportDto save(String id, String pdfBase64) throws IOException {
        Report r = finalized(id);
        byte[] pdf;
        try {
            pdf = EncapsulatedPdfService.decode(pdfBase64);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
        Attributes tmpl = reports.resolveIdentityTemplate(r.getStudyInstanceUid());
        String title = r.getTitle() == null || r.getTitle().isBlank() ? "Report" : r.getTitle().trim();
        Attributes doc = pdfs.build(tmpl,
                new EncapsulatedPdfRequest(r.getStudyInstanceUid(), "Report PDF: " + title, title, pdfBase64, null),
                pdf, LocalDateTime.now());
        doc.setInt(Tag.SeriesNumber, VR.IS, SERIES_NUMBER);
        addSources(doc, r);
        reports.store(List.of(doc));
        // updatedAt は紙面の確定日時に使うので動かさない
        r.setPdfSopInstanceUid(doc.getString(Tag.SOPInstanceUID));
        return reports.toDto(r);
    }

    /** どのレポートから作ったかを追えるように、元の SR とキー画像を参照する。 */
    private void addSources(Attributes doc, Report r) throws IOException {
        Map<String, String> sources = new LinkedHashMap<>();
        if (r.getSrSopInstanceUid() != null) {
            sources.put(r.getSrSopInstanceUid(), UID.ComprehensiveSRStorage);
        }
        Map<String, String> keyClasses = reports.resolveKeyImageSopClassUids(r);
        for (KeyImageRef k : r.getKeyImages()) {
            String cls = keyClasses.get(k.getSopInstanceUid());
            if (cls != null) {
                sources.put(k.getSopInstanceUid(), cls);
            }
        }
        if (sources.isEmpty()) {
            return;
        }
        Sequence seq = doc.newSequence(Tag.SourceInstanceSequence, sources.size());
        sources.forEach((sop, cls) -> {
            Attributes item = new Attributes();
            item.setString(Tag.ReferencedSOPClassUID, VR.UI, cls);
            item.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
            seq.add(item);
        });
    }

    private Report finalized(String id) {
        Report r = reports.findOr404(id);
        if (r.getStatus() == ReportStatus.DRAFT) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "確定していないレポートは PDF にできません");
        }
        return r;
    }
}
