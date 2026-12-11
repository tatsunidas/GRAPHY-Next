/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 中に文書（PDF など）を持つインスタンスは、匿名化の出力に含めない。 */
class AnonymizeDocumentExclusionTest {

    private static final String STUDY = "1.2.826.0.1.3680043.10.1339.1";
    private static final String NAME = "SECRETNAME^TARO";

    private static DicomInstance write(Path dir, String sop, boolean document) throws IOException {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, document ? UID.EncapsulatedPDFStorage : UID.SecondaryCaptureImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, sop);
        a.setString(Tag.StudyInstanceUID, VR.UI, STUDY);
        a.setString(Tag.SeriesInstanceUID, VR.UI, STUDY + "." + (document ? 2 : 1));
        a.setString(Tag.PatientID, VR.LO, "P1");
        a.setString(Tag.PatientName, VR.PN, NAME);
        if (document) {
            a.setString(Tag.DocumentTitle, VR.ST, "Report of " + NAME);
            a.setBytes(Tag.EncapsulatedDocument, VR.OB,
                    ("%PDF-1.4 " + NAME).getBytes(StandardCharsets.US_ASCII));
        }
        Path f = dir.resolve(sop + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        DicomInstance inst = new DicomInstance(sop);
        inst.setUri(f.toUri().toString());
        inst.setStudyInstanceUid(STUDY);
        inst.setSeriesInstanceUid(a.getString(Tag.SeriesInstanceUID));
        inst.setPatientId("P1");
        return inst;
    }

    @SuppressWarnings("unchecked")
    private static AnonymizeService serviceWith(List<DicomInstance> instances) {
        DicomInstanceRepository repo = Mockito.mock(DicomInstanceRepository.class);
        Mockito.when(repo.findByStudyInstanceUid(STUDY)).thenReturn(instances);
        ObjectProvider<com.vis.graphynext.dicom.web.WebDicomDataService> web = Mockito.mock(ObjectProvider.class);
        return new AnonymizeService(repo, new AnonymizeMaskStore(), web, new PixelCodec(new DicomProperties()),
                new com.vis.graphynext.dicom.store.StorageLayout(Path.of("target", "no-storage-root")));
    }

    private static List<byte[]> unzip(byte[] zip) throws IOException {
        List<byte[]> out = new ArrayList<>();
        try (ZipInputStream in = new ZipInputStream(new ByteArrayInputStream(zip))) {
            while (in.getNextEntry() != null) {
                out.add(in.readAllBytes());
            }
        }
        return out;
    }

    @Test
    void zip_leavesDocumentsOut_andCountsThem(@TempDir Path dir) throws Exception {
        AnonymizeService s = serviceWith(List.of(write(dir, "1.1", false), write(dir, "1.2", true)));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();

        AnonymizeService.Result r = s.anonymizeToZip(List.of(STUDY), new AnonymizeConfig(), false, bytes);

        assertEquals(1, r.instances());
        assertEquals(1, r.skippedDocuments());
        assertTrue(r.errors().isEmpty(), r.errors().toString());
        List<byte[]> files = unzip(bytes.toByteArray());
        assertEquals(1, files.size());
        assertFalse(new String(files.get(0), StandardCharsets.ISO_8859_1).contains("SECRETNAME"));
    }

    @Test
    void folder_leavesDocumentsOut(@TempDir Path dir, @TempDir Path dest) throws Exception {
        AnonymizeService s = serviceWith(List.of(write(dir, "2.1", true), write(dir, "2.2", false)));

        AnonymizeService.Result r = s.anonymizeToFolder(List.of(STUDY), new AnonymizeConfig(), false, dest.toString());

        assertEquals(1, r.instances());
        assertEquals(1, r.skippedDocuments());
        try (Stream<Path> w = Files.walk(dest)) {
            assertEquals(1, w.filter(Files::isRegularFile).count());
        }
    }

    @Test
    void retainingTheDocumentTag_keepsTheDocument(@TempDir Path dir) throws Exception {
        AnonymizeService s = serviceWith(List.of(write(dir, "3.1", true)));
        AnonymizeConfig cfg = new AnonymizeConfig();
        cfg.getManualRetainTags().add(Tag.EncapsulatedDocument);
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();

        AnonymizeService.Result r = s.anonymizeToZip(List.of(STUDY), cfg, false, bytes);

        assertEquals(1, r.instances());
        assertEquals(0, r.skippedDocuments());
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(unzip(bytes.toByteArray()).get(0)))) {
            assertTrue(in.readDataset().getBytes(Tag.EncapsulatedDocument).length > 0);
        }
    }
}
