/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** PET を元にしたプラグイン出力が別の量（線量など）なら、元の Units（BQML）を残さない。 */
class DerivedSeriesPetUnitsTest {

    private static final DerivedSeriesRequest.Producer PLUGIN =
            new DerivedSeriesRequest.Producer("dosimetry", "Dosimetry", "0.1.2");

    private static Attributes build(DerivedSeriesRequest.Producer producer, String rescaleType) {
        DerivedSeriesRequest r = new DerivedSeriesRequest("1.2.3", "1.2.4", "map", null, 2, 2,
                new double[] {1.0, 1.0}, 1.0, 1.0, null, null, null, null, null, rescaleType, null, null, null, null,
                null, producer, null, List.of(new DerivedSeriesRequest.Frame(1, null, "")));
        Attributes src = new Attributes();
        src.setString(Tag.Modality, VR.CS, "PT");
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        src.setString(Tag.Units, VR.CS, "BQML");
        src.setDouble(Tag.PatientWeight, VR.DS, 70);
        return new DerivedSeriesService(null, null).buildInstance(src, r, "1.2.9", 1001, "PT", r.frames().get(0), new byte[8]);
    }

    @Test
    void pluginOutputInAnotherUnit_isNotLabelledAsActivityConcentration() {
        Attributes a = build(PLUGIN, "Gy");
        assertEquals("NONE", a.getString(Tag.Units));
        assertEquals("Gy", a.getString(Tag.RescaleType));
    }

    @Test
    void sameQuantity_keepsTheSourceUnits() {
        assertEquals("BQML", build(PLUGIN, null).getString(Tag.Units));
        assertEquals("BQML", build(PLUGIN, "bqml").getString(Tag.Units));
        // 本体の機能（producer なし）は変えない
        assertEquals("BQML", build(null, "Gy").getString(Tag.Units));
    }
}
