/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** 確定したレポートの DICOM PDF。保管したファイルを読み戻して確かめる。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:reportpdf;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@ActiveProfiles("standalone")
class ReportPdfServiceTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        registry.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ReportService reports;
    @Autowired
    ReportPdfService pdfs;
    @Autowired
    DicomStorageService storage;
    @Autowired
    DicomInstanceRepository repo;
    @Autowired
    StorageLayout layout;

    @Test
    void savesEncapsulatedPdfFromTheFinalizedReport_andRefusesDraft() throws Exception {
        Attributes ds = DicomPhantomFactory.scImage("PIDP1", "1.2.3.100", "1.2.3.101", "1.2.3.102");
        ds.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 192");
        ds.setString(Tag.PatientName, VR.PN, "山田^一郎");
        ds.setString(Tag.AccessionNumber, VR.SH, "ACC-9");
        storage.ingest(DicomPhantomFactory.writeFile(Files.createTempFile("phantom", ".dcm"), ds, UID.ExplicitVRLittleEndian));
        ReportDto draft = reports.create(new CreateReportRequest(
                "PIDP1", "1.2.3.100", "胸部CT 読影", ReportType.IMAGING_DIAGNOSTIC, null, "紹介^医", "## 所見\n\n異常なし。"));
        byte[] pdf = "%PDF-1.4 test".getBytes(StandardCharsets.US_ASCII);
        String b64 = Base64.getEncoder().encodeToString(pdf);

        assertThrows(ResponseStatusException.class, () -> pdfs.save(draft.id(), b64));
        assertThrows(ResponseStatusException.class, () -> pdfs.info(draft.id()));

        ReportDto fin = reports.finalizeReport(draft.id());
        ReportPdfService.PdfInfo info = pdfs.info(fin.id());
        assertEquals("PIDP1", info.patientId());
        assertEquals("山田^一郎", info.patientName());
        assertEquals("紹介^医", info.referringPhysician());

        ReportDto saved = pdfs.save(fin.id(), b64);
        assertEquals(fin.updatedAt().toEpochMilli(), reports.get(fin.id()).updatedAt().toEpochMilli());
        assertEquals(saved.pdfSopInstanceUid(), reports.get(fin.id()).pdfSopInstanceUid());

        Path file = layout.resolveForRead(repo.findById(saved.pdfSopInstanceUid()).orElseThrow());
        Attributes doc;
        try (DicomInputStream in = new DicomInputStream(file.toFile())) {
            doc = in.readDataset();
        }
        assertEquals(UID.EncapsulatedPDFStorage, doc.getString(Tag.SOPClassUID));
        assertEquals("1.2.3.100", doc.getString(Tag.StudyInstanceUID));
        assertEquals("山田^一郎", doc.getString(Tag.PatientName));
        assertEquals("ACC-9", doc.getString(Tag.AccessionNumber));
        assertEquals("胸部CT 読影", doc.getString(Tag.DocumentTitle));
        assertEquals("Report PDF: 胸部CT 読影", doc.getString(Tag.SeriesDescription));
        assertEquals(9003, doc.getInt(Tag.SeriesNumber, 0));
        assertEquals("YES", doc.getString(Tag.BurnedInAnnotation));
        assertEquals(pdf.length, doc.getInt(Tag.EncapsulatedDocumentLength, 0));
        assertArrayEquals(pdf, java.util.Arrays.copyOf(doc.getBytes(Tag.EncapsulatedDocument), pdf.length));
        Sequence sources = doc.getSequence(Tag.SourceInstanceSequence);
        assertEquals(1, sources.size());
        assertEquals(fin.srSopInstanceUid(), sources.get(0).getString(Tag.ReferencedSOPInstanceUID));
        assertEquals(UID.ComprehensiveSRStorage, sources.get(0).getString(Tag.ReferencedSOPClassUID));
    }
}
