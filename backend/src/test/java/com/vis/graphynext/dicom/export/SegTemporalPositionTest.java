/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 時相のある SEG: Temporal Position Index と時相の次元を書き、読むと番号が戻り、表示の並びは時相を T にする。 */
class SegTemporalPositionTest {

    @TempDir
    Path dir;

    /** 2 枚 × 時相 {@code times}（null は時相なし）。塗りは時相ごとに違う画素。 */
    private Path export(Integer... times) throws Exception {
        Attributes src = new Attributes();
        src.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        src.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.9");
        src.setString(Tag.PatientID, VR.LO, "P");
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        Path header = dir.resolve("src.dcm");
        try (DicomOutputStream out = new DicomOutputStream(header.toFile())) {
            out.writeDataset(src.createFileMetaInformation(UID.ExplicitVRLittleEndian), src);
        }
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(header));
        Path stored = dir.resolve("seg.dcm");
        doAnswer(inv -> {
            Files.copy((Path) inv.getArgument(0), stored, StandardCopyOption.REPLACE_EXISTING);
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> web = mock(ObjectProvider.class);
        List<SegExportRequest.Frame> frames = new ArrayList<>();
        for (int k = 0; k < times.length; k++) {
            for (int z = 0; z < 2; z++) {
                byte[] plane = new byte[6];
                plane[k] = 1;
                frames.add(new SegExportRequest.Frame("1.2.3.4." + k + "." + z, new double[] {0, 0, z},
                        Base64.getEncoder().encodeToString(plane), null, times[k]));
            }
        }
        SegExportRequest req = new SegExportRequest("1.2.3", "1.2.3.4", 2, 3, new double[] {1, 0, 0, 0, 1, 0},
                new double[] {1, 1}, 1, null, "m",
                List.of(new SegExportRequest.Segment(1, "a", null, null, frames)), null, null, 1);
        new SegExportService(storage, web).export(req);
        return stored;
    }

    private static Attributes load(Path p) throws Exception {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            return in.readDataset();
        }
    }

    @Test
    void writesAndReadsTemporalPositionIndex() throws Exception {
        Path stored = export(1, 2, 3);
        Attributes seg = load(stored);
        Sequence dims = seg.getSequence(Tag.DimensionIndexSequence);
        assertEquals(3, dims.size());
        assertEquals(Tag.TemporalPositionIndex, dims.get(1).getInt(Tag.DimensionIndexPointer, 0));
        assertEquals(Tag.FrameContentSequence, dims.get(1).getInt(Tag.FunctionalGroupPointer, 0));
        Attributes last = seg.getSequence(Tag.PerFrameFunctionalGroupsSequence).get(5)
                .getNestedDataset(Tag.FrameContentSequence);
        assertEquals(3, last.getInt(Tag.TemporalPositionIndex, 0));
        // 空間の索引は時相ごとに 1 から
        assertArrayEquals(new int[] {1, 3, 2}, last.getInts(Tag.DimensionIndexValues));

        var read = SegTestData.service(stored).read("1.2.3", "1.2.3.5").segments().get(0).frames();
        assertEquals(List.of(1, 1, 2, 2, 3, 3), read.stream().map(SegImportResult.Frame::temporalPositionIndex).toList());

        SeriesLayout layout = SegFrameExpander.layout(List.of(seg));
        assertEquals(2, layout.nZ());
        assertEquals(3, layout.nT());
        assertEquals(6, layout.cells().stream().map(c -> c.z() + ":" + c.t()).distinct().count());
        assertEquals(4, layout.cells().stream().filter(c -> c.z() == 0 && c.t() == 2).findFirst().orElseThrow().frame());
    }

    @Test
    void keepsTheFormerShapeWithoutTime() throws Exception {
        Path stored = export((Integer) null);
        Attributes seg = load(stored);
        assertEquals(2, seg.getSequence(Tag.DimensionIndexSequence).size());
        Attributes fc = seg.getSequence(Tag.PerFrameFunctionalGroupsSequence).get(1)
                .getNestedDataset(Tag.FrameContentSequence);
        assertFalse(fc.contains(Tag.TemporalPositionIndex));
        assertArrayEquals(new int[] {1, 2}, fc.getInts(Tag.DimensionIndexValues));
        var read = SegTestData.service(stored).read("1.2.3", "1.2.3.5").segments().get(0).frames();
        assertNull(read.get(0).temporalPositionIndex());
        assertEquals(1, SegFrameExpander.layout(List.of(seg)).nT());
    }

    @Test
    void refusesTimeOnOnlySomeFrames() {
        assertThrows(IllegalArgumentException.class, () -> export(1, null));
    }
}
