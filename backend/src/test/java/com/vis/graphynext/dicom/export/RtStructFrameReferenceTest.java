/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 複数フレームの画像を指す輪郭のフレーム番号の往復。 */
class RtStructFrameReferenceTest {

    @TempDir
    Path dir;

    private final DicomStorageService storage = mock(DicomStorageService.class);
    private final AtomicReference<Attributes> written = new AtomicReference<>();

    private Attributes export(RtStructExportRequest.Contour... contours) throws IOException {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.EnhancedCTImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, "9.1");
        a.setString(Tag.StudyInstanceUID, VR.UI, "1.2");
        a.setString(Tag.SeriesInstanceUID, VR.UI, "1.3");
        Path f = dir.resolve("src.dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        when(storage.resolveFiles("1.2", List.of("1.3"))).thenReturn(List.of(f));
        doAnswer(call -> {
            try (DicomInputStream in = new DicomInputStream(((Path) call.getArgument(0)).toFile())) {
                written.set(in.readDataset());
            }
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        new RtStructExportService(storage, null).export(new RtStructExportRequest("1.2", "1.3", "1.4", "L",
                List.of(new RtStructExportRequest.Roi(1, "A", null, "ORGAN", List.of(contours)))));
        return written.get();
    }

    private static RtStructExportRequest.Contour contour(String sop, Integer frame, double z) {
        return new RtStructExportRequest.Contour(sop, new double[] {0, 0, z, 1, 0, z, 1, 1, z},
                "CLOSED_PLANAR", null, frame);
    }

    private static Sequence listed(Attributes ds) {
        return ds.getNestedDataset(Tag.ReferencedFrameOfReferenceSequence)
                .getNestedDataset(Tag.RTReferencedStudySequence)
                .getNestedDataset(Tag.RTReferencedSeriesSequence)
                .getSequence(Tag.ContourImageSequence);
    }

    @Test
    void frameNumbersSurviveTheRoundTrip() throws IOException {
        Attributes ds = export(contour("9.1", 3, 0), contour("9.1", 1, 4), contour("9.1", 3, 0));

        assertArrayEquals(new int[] {1, 3}, listed(ds).get(0).getInts(Tag.ReferencedFrameNumber));
        List<RtStructRoiDto.Contour> back = new RtStructReadService(null, null).parse(ds).get(0).contours();
        assertEquals(List.of(List.of(3), List.of(1), List.of(3)),
                back.stream().map(RtStructRoiDto.Contour::referencedFrameNumbers).toList());
        assertTrue(new ObjectMapper().writeValueAsString(back.get(0)).contains("\"referencedFrameNumbers\":[3]"));
    }

    @Test
    void singleFrameImagesHaveNoFrameNumber() throws IOException {
        Attributes ds = export(contour("9.1", null, 0));

        assertFalse(listed(ds).get(0).contains(Tag.ReferencedFrameNumber));
        RtStructRoiDto.Contour back = new RtStructReadService(null, null).parse(ds).get(0).contours().get(0);
        assertNull(back.referencedFrameNumbers());
        assertFalse(new ObjectMapper().writeValueAsString(back).contains("referencedFrameNumbers"));
    }

    @Test
    void imageWithAnUnnumberedContourIsListedAsAWhole() throws IOException {
        Attributes ds = export(contour("9.1", 2, 0), contour("9.1", null, 2));

        assertFalse(listed(ds).get(0).contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void frameNumberStartsAtOne() {
        assertThrows(IllegalArgumentException.class, () -> export(contour("9.1", 0, 0)));
    }
}
