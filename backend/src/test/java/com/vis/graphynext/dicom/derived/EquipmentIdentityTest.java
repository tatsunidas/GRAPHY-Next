/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.vis.graphynext.dicom.EquipmentIdentity;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 機器の名乗り: 全書き手が同じ 3 属性を書き、元の装置の名乗りを引き継がない。 */
class EquipmentIdentityTest {

    private static Attributes sourceFromOtherVendor() {
        Attributes src = new Attributes();
        src.setString(Tag.Modality, VR.CS, "CT");
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        src.setString(Tag.Manufacturer, VR.LO, "SIEMENS");
        src.setString(Tag.ManufacturerModelName, VR.LO, "SOMATOM Force");
        src.setString(Tag.DeviceSerialNumber, VR.LO, "SN-12345");
        src.setString(Tag.SoftwareVersions, VR.LO, "VB10");
        return src;
    }

    private static void assertOwn(Attributes a) {
        assertEquals("Visionary Imaging Services, Inc.", a.getString(Tag.Manufacturer));
        assertEquals("GRAPHY-Next", a.getString(Tag.ManufacturerModelName));
        assertEquals(EquipmentIdentity.softwareVersion(), a.getString(Tag.SoftwareVersions));
        assertFalse(a.getString(Tag.SoftwareVersions).isBlank());
    }

    @Test
    void apply_は元の名乗りを置き換え_装置の製造番号は消す() {
        Attributes a = sourceFromOtherVendor();
        EquipmentIdentity.apply(a);
        assertOwn(a);
        assertFalse(a.contains(Tag.DeviceSerialNumber), "元の装置の製造番号を残さない");
    }

    @Test
    void Enhanced_な_IOD_だけ製造番号に機器を特定しない固定値を書く() {
        Attributes a = sourceFromOtherVendor();
        EquipmentIdentity.apply(a, true);
        assertOwn(a);
        assertEquals("GRAPHY-NEXT", a.getString(Tag.DeviceSerialNumber));
        assertNotEquals("SN-12345", a.getString(Tag.DeviceSerialNumber));
    }

    @Test
    void 自社判定は過去の綴りも拾い_他社は拾わない() {
        for (String own : List.of("GRAPHY-Next", "Visionary Imaging Services", "Visionary Imaging Services, Inc.",
                "GRAPHY-Next plugin", "  graphy-next ", "VISIONARY IMAGING SERVICES")) {
            assertTrue(EquipmentIdentity.isOwnManufacturer(own), own);
        }
        for (String other : new String[] {"SIEMENS", "GE MEDICAL SYSTEMS", "", null, "Visionary"}) {
            assertFalse(EquipmentIdentity.isOwnManufacturer(other), String.valueOf(other));
        }
    }

    @Test
    void 派生画像は元の装置の名乗りを引き継がず_Parametric_Map_も同じ名乗り() {
        DerivedSeriesRequest r = new DerivedSeriesRequest("1.2.3", "1.2.4", "map", null, 2, 2,
                new double[] {1.0, 1.0}, 1.0, 1.0, null, null, null, null, null, null, null, null, null, null,
                null, null, null, List.of(new DerivedSeriesRequest.Frame(1, null, "")));
        Attributes img = new DerivedSeriesService(null, null)
                .buildInstance(sourceFromOtherVendor(), r, "1.2.9", 1001, "CT", r.frames().get(0), new byte[8]);
        assertOwn(img);
        assertFalse(img.contains(Tag.DeviceSerialNumber));
    }
}
