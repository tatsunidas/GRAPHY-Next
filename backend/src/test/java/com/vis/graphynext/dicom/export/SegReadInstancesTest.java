/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import static com.vis.graphynext.dicom.export.SegTestData.*;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** 1 つのシリーズに SEG が複数あるとき。 */
class SegReadInstancesTest {

    @TempDir
    Path dir;

    private static Attributes named(String label, String date, byte[] px) {
        Attributes ds = seg("1.2.3", "1.2.3.5", 1, px, null);
        ds.setString(Tag.SeriesDescription, VR.LO, label);
        ds.setString(Tag.InstanceCreationDate, VR.DA, date);
        ds.getSequence(Tag.SegmentSequence).get(0).setString(Tag.SegmentLabel, VR.LO, label);
        return ds;
    }

    @Test
    void everyInstanceIsListedAndReadOnItsOwn() throws Exception {
        Attributes newer = named("second", "20261231", contiguous(plane(1)));
        Attributes older = named("first", "20261230", contiguous(plane(0)));
        SegReadService s = service(write(dir, newer), write(dir, older));

        List<SegInstance> list = s.instances("1.2.3", "1.2.3.5");
        assertEquals(List.of("first", "second"), list.stream().map(SegInstance::name).toList());
        assertEquals(1, list.get(0).segmentCount());

        for (SegInstance i : list) {
            SegImportResult r = s.read("1.2.3", "1.2.3.5", null, i.sopInstanceUid());
            assertEquals(i.name(), r.segments().get(0).label());
        }
        assertNull(s.read("1.2.3", "1.2.3.5", null, "1.2.3.999"));
        // どれを読むか指定せずに、黙って 1 件にはしない
        assertThrows(IllegalArgumentException.class, () -> s.read("1.2.3", "1.2.3.5"));
        // 見出しはシリーズ表示のチャンネルと同じく、番号ごとにまとめる
        SegImportResult merged = s.readSegments("1.2.3", "1.2.3.5");
        assertEquals(1, merged.segments().size());
        assertEquals(2, merged.segments().get(0).frameCount());
        assertEquals(2, s.readEachSegments("1.2.3", "1.2.3.5").size());
    }

    @Test
    void oneBrokenInstanceDoesNotHideTheOther() throws Exception {
        Attributes good = named("good", "20261230", contiguous(plane(0)));
        Attributes bad = named("bad", "20261231", Arrays.copyOf(contiguous(plane(1)), 100));
        SegReadService s = service(write(dir, good), write(dir, bad));

        List<SegInstance> list = s.instances("1.2.3", "1.2.3.5");
        assertEquals(2, list.size());
        assertNotNull(s.read("1.2.3", "1.2.3.5", null, list.get(0).sopInstanceUid()));
        assertThrows(SegRejectedException.class,
                () -> s.read("1.2.3", "1.2.3.5", null, list.get(1).sopInstanceUid()));
    }

    /** web モード: 指定した 1 件だけを 1 回取り寄せる。 */
    @Test
    void webModeRetrievesOnlyTheRequestedInstanceOnce() throws Exception {
        Attributes a = named("a", "20261230", contiguous(plane(0)));
        Attributes b = named("b", "20261231", contiguous(plane(1)));
        byte[] bytes = java.nio.file.Files.readAllBytes(write(dir, b));
        String sop = b.getString(Tag.SOPInstanceUID);
        var web = org.mockito.Mockito.mock(com.vis.graphynext.dicom.web.WebDicomDataService.class);
        org.mockito.Mockito.when(web.searchInstances("1.2.3", "1.2.3.5", java.util.Map.of())).thenReturn(List.of(a, b));
        org.mockito.Mockito.when(web.retrieveInstance("1.2.3", "1.2.3.5", sop)).thenReturn(bytes);
        @SuppressWarnings("unchecked")
        org.springframework.beans.factory.ObjectProvider<com.vis.graphynext.dicom.web.WebDicomDataService> provider =
                org.mockito.Mockito.mock(org.springframework.beans.factory.ObjectProvider.class);
        org.mockito.Mockito.when(provider.getIfAvailable()).thenReturn(web);
        var storage = org.mockito.Mockito.mock(com.vis.graphynext.dicom.store.DicomStorageService.class);

        SegImportResult r = new SegReadService(storage, provider).read("1.2.3", "1.2.3.5", null, sop);
        assertEquals("b", r.segments().get(0).label());
        org.mockito.Mockito.verify(web).retrieveInstance("1.2.3", "1.2.3.5", sop);
        org.mockito.Mockito.verify(web, org.mockito.Mockito.never())
                .retrieveInstance("1.2.3", "1.2.3.5", a.getString(Tag.SOPInstanceUID));
    }
}
