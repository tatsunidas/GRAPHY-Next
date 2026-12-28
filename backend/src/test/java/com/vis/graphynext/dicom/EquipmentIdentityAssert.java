/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** 書き出した DICOM が、このアプリの名乗りを根に持つことを確かめる。 */
public final class EquipmentIdentityAssert {

    private EquipmentIdentityAssert() {
    }

    public static void assertOwn(Attributes a) {
        assertEquals(EquipmentIdentity.MANUFACTURER, a.getString(Tag.Manufacturer));
        assertEquals(EquipmentIdentity.MODEL, a.getString(Tag.ManufacturerModelName));
        assertEquals(EquipmentIdentity.softwareVersion(), a.getString(Tag.SoftwareVersions));
    }
}
