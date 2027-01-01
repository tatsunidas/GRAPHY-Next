/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 媒体の layouts.json に、本体だけが作れる Label Map の面の割当を載せない（今の形式は載せる）。 */
class ExportLabelMapLayoutTest {

    @TempDir
    Path dir;

    private void series(DicomStorageService storage, String uid, String sopClass) throws Exception {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, sopClass);
        a.setString(Tag.SOPInstanceUID, VR.UI, uid + ".1");
        Path file = dir.resolve(uid + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(file.toFile())) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        when(storage.resolveInstanceFile(uid + ".1")).thenReturn(file);
        when(storage.seriesLayout("1.2", uid)).thenReturn(new SeriesLayout(1, 1, 1, "Seg", null,
                List.of(new SeriesLayout.Cell(0, 0, 0, uid + ".1", 0)), null, 1, 1, 4, 4, null, null, null, null));
    }

    @Test
    void labelMapSegIsLeftToTheViewerHeaders() throws Exception {
        DicomStorageService storage = mock(DicomStorageService.class);
        series(storage, "1.2.66.4", UID.SegmentationStorage);
        series(storage, "1.2.66.7", UID.LabelMapSegmentationStorage);
        Map<String, byte[]> files = new HashMap<>();
        ExportService.Sink sink = new ExportService.Sink() {
            @Override
            public void put(String name, java.io.InputStream in) throws java.io.IOException {
                files.put(name, in.readAllBytes());
            }

            @Override
            public void close() {
            }
        };
        new ExportService(null, null, null, storage)
                .writeLayouts(sink, List.of(new String[] {"1.2", "1.2.66.4"}, new String[] {"1.2", "1.2.66.7"}));
        String layouts = new String(files.get("VIEWER/layouts.json"), StandardCharsets.UTF_8);
        assertTrue(layouts.contains("\"1.2.66.4\""), layouts);
        assertFalse(layouts.contains("\"1.2.66.7\""), layouts);
    }
}
