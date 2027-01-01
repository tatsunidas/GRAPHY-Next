/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 参照元が複数フレームの画像の SEG は、面ごとの ReferencedFrameNumber を書き、読むと返る。
 * 参照元が 1 フレームの画像なら、番号を渡されても書かない。
 */
class SegFrameReferenceTest {

    @TempDir
    Path dir;

    private static final String SOURCE = "1.2.3.4.1";

    /** 参照元（{@code sourceFrames} フレーム）を置いて書き出し、書き出した SEG を読み戻す。 */
    private SegImportResult roundTrip(int sourceFrames, SegExportRequest req) throws IOException {
        Attributes src = new Attributes();
        src.setString(Tag.SOPClassUID, VR.UI, UID.EnhancedCTImageStorage);
        src.setString(Tag.SOPInstanceUID, VR.UI, SOURCE);
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        if (sourceFrames > 1) {
            src.setInt(Tag.NumberOfFrames, VR.IS, sourceFrames);
        }
        Path source = SegTestData.write(dir, src);
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(source));
        Path stored = dir.resolve("out.dcm");
        doAnswer(inv -> {
            Files.copy((Path) inv.getArgument(0), stored);
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> web = mock(ObjectProvider.class);
        new SegExportService(storage, web).export(req);
        return SegTestData.service(stored).read("1.2.3", "1.2.3.5");
    }

    private static final String PLANE = Base64.getEncoder().encodeToString(new byte[]{1, 0, 0, 0, 0, 0});

    private static SegExportRequest segments(Integer... numbers) {
        List<SegExportRequest.Frame> frames = java.util.Arrays.stream(numbers)
                .map(n -> new SegExportRequest.Frame(SOURCE, new double[]{0, 0, 0}, PLANE, n)).toList();
        return new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, new double[]{1, 0, 0, 0, 1, 0},
                new double[]{1, 1}, 1, null, "m", List.of(new SegExportRequest.Segment(1, "a", null, null, frames)), null);
    }

    private static List<List<Integer>> numbersOf(SegImportResult r) {
        return r.segments().get(0).frames().stream().map(SegImportResult.Frame::referencedFrameNumbers).toList();
    }

    @Test
    void multiFrameSource_writesAndReadsTheFrameNumberOfEachPlane() throws IOException {
        assertEquals(List.of(List.of(3), List.of(1)), numbersOf(roundTrip(3, segments(3, 1))));
    }

    @Test
    void singleFrameSource_doesNotWriteANumber() throws IOException {
        assertNull(roundTrip(1, segments(1)).segments().get(0).frames().get(0).referencedFrameNumbers());
    }

    @Test
    void requestWithoutNumbers_isAsBefore() throws IOException {
        assertNull(roundTrip(3, segments((Integer) null)).segments().get(0).frames().get(0).referencedFrameNumbers());
    }

    @Test
    void labelPlanesCarryTheFrameNumber() throws IOException {
        SegExportRequest.LabelPlanes lp = new SegExportRequest.LabelPlanes(1,
                List.of(new SegExportRequest.Label(1, "a", null, null)),
                List.of(new SegExportRequest.Plane(SOURCE, new double[]{0, 0, 0}, PLANE, 2)));
        SegExportRequest req = new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, new double[]{1, 0, 0, 0, 1, 0},
                new double[]{1, 1}, 1, null, "m", List.of(), null, lp);
        assertEquals(List.of(List.of(2)), numbersOf(roundTrip(2, req)));
    }
}
