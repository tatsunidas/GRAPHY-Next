/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.Map;

import static com.vis.graphynext.dicom.EquipmentIdentityAssert.assertOwn;

/** 自由記述 SR とキー画像の文書（KO）の根に、このアプリの名乗りを書く。 */
class SrAndKoEquipmentTest {

    private static Attributes template() {
        Attributes a = new Attributes();
        a.setString(Tag.PatientID, VR.LO, "P001");
        a.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        a.setString(Tag.Manufacturer, VR.LO, "Other Vendor");
        return a;
    }

    private static Report report() {
        Report r = new Report("r1");
        r.setStudyInstanceUid("1.2.3");
        r.setTitle("t");
        r.setBodyMarkdown("body");
        r.setCreatedAt(Instant.EPOCH);
        r.setUpdatedAt(Instant.EPOCH);
        return r;
    }

    @Test
    void freeTextSr() {
        assertOwn(new SrWriter().build(template(), report(), Map.of()).dataset());
    }

    @Test
    void keyObjectDocument() {
        Report r = report();
        KeyImageRef k = new KeyImageRef("k1", "1.2.3.4", "1.2.3.5", null, null, null, 0);
        r.getKeyImages().add(k);
        assertOwn(new KeyObjectWriter().build(template(), r, Map.of("1.2.3.4", "1.2.840.10008.5.1.4.1.1.2")).dataset());
    }
}
