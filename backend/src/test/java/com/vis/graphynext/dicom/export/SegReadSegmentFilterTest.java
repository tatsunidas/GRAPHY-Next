/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.nio.file.Path;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 全身モデルの SEG は 80 セグメントを超え、全部を 1 本の JSON にするとブラウザの文字列の上限を超える
 * （2026-12-18、実肺 CT の全身 SEG で 979 MB）。セグメント番号で絞って読めること、見出しに frameCount が入ることを守る。
 */
class SegReadSegmentFilterTest {

    @TempDir
    Path dir;

    private static final String STUDY = "1.2.3";
    private static final String SERIES = "1.2.3.88";

    /** 4×4・セグメント 3 つ（番号 5・9・12）。5 は 2 フレーム、9 は 1 フレーム、12 は 3 フレーム、すべて前景 1 画素。 */
    private Path writeSeg() throws Exception {
        int[] segOfFrame = {5, 5, 9, 12, 12, 12};
        int nf = segOfFrame.length;
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, SegFrameExpander.SOP_CLASS_SEG);
        ds.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.88.1");
        ds.setString(Tag.StudyInstanceUID, VR.UI, STUDY);
        ds.setString(Tag.SeriesInstanceUID, VR.UI, SERIES);
        ds.setString(Tag.Modality, VR.CS, "SEG");
        ds.setInt(Tag.Rows, VR.US, 4);
        ds.setInt(Tag.Columns, VR.US, 4);
        ds.setInt(Tag.NumberOfFrames, VR.IS, nf);
        ds.setInt(Tag.BitsAllocated, VR.US, 8);
        ds.setInt(Tag.BitsStored, VR.US, 8);
        ds.setInt(Tag.HighBit, VR.US, 7);
        ds.setInt(Tag.PixelRepresentation, VR.US, 0);
        ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
        ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        Sequence ss = ds.newSequence(Tag.SegmentSequence, 3);
        for (int n : new int[] {5, 9, 12}) {
            Attributes seg = new Attributes();
            seg.setInt(Tag.SegmentNumber, VR.US, n);
            seg.setString(Tag.SegmentLabel, VR.LO, "organ_" + n);
            ss.add(seg);
        }
        Sequence pf = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, nf);
        for (int i = 0; i < nf; i++) {
            Attributes fr = new Attributes();
            Attributes segId = new Attributes();
            segId.setInt(Tag.ReferencedSegmentNumber, VR.US, segOfFrame[i]);
            fr.newSequence(Tag.SegmentIdentificationSequence, 1).add(segId);
            Attributes pp = new Attributes();
            pp.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, i * 2.0);
            fr.newSequence(Tag.PlanePositionSequence, 1).add(pp);
            Attributes src = new Attributes();
            src.setString(Tag.ReferencedSOPClassUID, VR.UI, UID.CTImageStorage);
            src.setString(Tag.ReferencedSOPInstanceUID, VR.UI, "1.2.3.9." + i);
            Attributes deriv = new Attributes();
            deriv.newSequence(Tag.SourceImageSequence, 1).add(src);
            fr.newSequence(Tag.DerivationImageSequence, 1).add(deriv);
            pf.add(fr);
        }
        byte[] px = new byte[16 * nf];
        for (int i = 0; i < nf; i++) px[16 * i + 5] = 1;
        ds.setBytes(Tag.PixelData, VR.OB, px);
        Path f = dir.resolve("multi.dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
        }
        return f;
    }

    private SegReadService service(Path f) throws Exception {
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(f));
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> noWeb = mock(ObjectProvider.class);
        return new SegReadService(storage, noWeb);
    }

    @Test
    void all_whenNoFilter() throws Exception {
        SegImportResult r = service(writeSeg()).read(STUDY, SERIES);
        assertEquals(List.of(5, 9, 12), r.segments().stream().map(SegImportResult.Segment::number).toList());
        assertEquals(List.of(2, 1, 3), r.segments().stream().map(s -> s.frames().size()).toList());
    }

    @Test
    void onlyTheRequestedSegments_andNothingElseIsBuilt() throws Exception {
        SegImportResult r = service(writeSeg()).read(STUDY, SERIES, Set.of(9, 12));
        assertEquals(List.of(9, 12), r.segments().stream().map(SegImportResult.Segment::number).toList());
        assertEquals(List.of(1, 3), r.segments().stream().map(s -> s.frames().size()).toList());
        assertEquals("organ_9", r.segments().get(0).label());
        assertTrue(r.segments().stream().noneMatch(s -> s.number() == 5));
    }

    @Test
    void unknownNumber_givesAnEmptyList() throws Exception {
        assertTrue(service(writeSeg()).read(STUDY, SERIES, Set.of(77)).segments().isEmpty());
    }

    @Test
    void headersCarryTheFrameCount_withoutPlanes() throws Exception {
        SegImportResult r = service(writeSeg()).readSegments(STUDY, SERIES);
        assertEquals(List.of(2, 1, 3), r.segments().stream().map(SegImportResult.Segment::frameCount).toList());
        assertTrue(r.segments().stream().allMatch(s -> s.frames().isEmpty()), "見出しだけを読むときは平面を運ばない");
    }
}
