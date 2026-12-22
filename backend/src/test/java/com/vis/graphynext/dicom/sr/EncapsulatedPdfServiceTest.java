package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.anonymize.AnonymizeConfig;
import com.vis.graphynext.anonymize.DicomAnonymizerEngine;
import com.vis.graphynext.dicom.CharsetFixtures;
import com.vis.graphynext.dicom.CharsetFixtures.Source;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.HashMap;

import static com.vis.graphynext.dicom.CharsetFixtures.NEW_TEXT;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class EncapsulatedPdfServiceTest {

    private static final byte[] PDF = "%PDF-1.4 report of Yamada\n%%EOF".getBytes(StandardCharsets.UTF_8);

    static java.util.List<Source> sources() {
        return CharsetFixtures.sources();
    }

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setString(Tag.PatientID, VR.LO, "ID-1");
        t.setString(Tag.PatientBirthDate, VR.DA, "19600102");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        t.setString(Tag.StudyDate, VR.DA, "20260315");
        t.setString(Tag.AccessionNumber, VR.SH, "ACC9");
        t.setString(Tag.SeriesInstanceUID, VR.UI, "1.2.3.4.5");
        return t;
    }

    private static Attributes build(Attributes tmpl) {
        EncapsulatedPdfRequest req = new EncapsulatedPdfRequest("1.2.3.4", NEW_TEXT, NEW_TEXT, "unused",
                new MeasurementReportRequest.Producer("p1", "Plugin One", "1.0"));
        return new EncapsulatedPdfService(null, null).build(tmpl, req, PDF, LocalDateTime.of(2026, 12, 10, 9, 30));
    }

    @ParameterizedTest
    @MethodSource("sources")
    void 患者と検査は元から引き継ぎ書き出しても文字が残る(Source s) {
        Attributes out = CharsetFixtures.roundTrip(build(CharsetFixtures.asSource(template(), s)));
        assertEquals(s.patientName(), out.getString(Tag.PatientName));
        assertEquals("ID-1", out.getString(Tag.PatientID));
        assertEquals("19600102", out.getString(Tag.PatientBirthDate));
        assertEquals("20260315", out.getString(Tag.StudyDate));
        assertEquals("ACC9", out.getString(Tag.AccessionNumber));
        assertEquals("1.2.3.4", out.getString(Tag.StudyInstanceUID));
        assertEquals(NEW_TEXT, out.getString(Tag.DocumentTitle));
        assertEquals("[Plugin] " + NEW_TEXT, out.getString(Tag.SeriesDescription));
        assertEquals(UID.EncapsulatedPDFStorage, out.getString(Tag.SOPClassUID));
        assertEquals("DOC", out.getString(Tag.Modality));
        assertEquals("YES", out.getString(Tag.BurnedInAnnotation));
        assertEquals("20261210", out.getString(Tag.ContentDate));
        assertEquals(PDF.length, out.getInt(Tag.EncapsulatedDocumentLength, 0));
    }

    @Test
    void PDFでないものは受け付けない() {
        assertArrayEquals(PDF, EncapsulatedPdfService.decode(Base64.getEncoder().encodeToString(PDF)));
        assertThrows(IllegalArgumentException.class,
                () -> EncapsulatedPdfService.decode(Base64.getEncoder().encodeToString("<html>".getBytes(StandardCharsets.UTF_8))));
        assertThrows(IllegalArgumentException.class, () -> EncapsulatedPdfService.decode(""));
    }

    @Test
    void 匿名化すると中の文書は残らない() throws IOException {
        Attributes doc = CharsetFixtures.roundTrip(build(template()));
        assertEquals(true, doc.getBytes(Tag.EncapsulatedDocument).length >= PDF.length);
        new DicomAnonymizerEngine().deidentify(doc, new AnonymizeConfig(),
                new DicomAnonymizerEngine.PatientMapping("X", "X"), new HashMap<>());
        byte[] left = doc.getBytes(Tag.EncapsulatedDocument);
        assertEquals(0, left == null ? 0 : left.length);
    }
}
