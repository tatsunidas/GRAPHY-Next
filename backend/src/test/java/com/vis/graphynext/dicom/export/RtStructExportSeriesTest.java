/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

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

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** RTSTRUCT の参照シリーズの束ね方と、機器の識別。 */
class RtStructExportSeriesTest {

    @TempDir
    Path dir;

    private final DicomStorageService storage = mock(DicomStorageService.class);
    private final AtomicReference<Attributes> written = new AtomicReference<>();

    private void series(String uid, String sopClass) throws IOException {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, sopClass);
        a.setString(Tag.SOPInstanceUID, VR.UI, uid + ".0");
        a.setString(Tag.StudyInstanceUID, VR.UI, "1.2");
        a.setString(Tag.SeriesInstanceUID, VR.UI, uid);
        Path f = dir.resolve(uid + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
        when(storage.resolveFiles("1.2", List.of(uid))).thenReturn(List.of(f));
    }

    private Attributes export(RtStructExportRequest.Contour... contours) throws IOException {
        doAnswer(call -> {
            try (DicomInputStream in = new DicomInputStream(((Path) call.getArgument(0)).toFile())) {
                written.set(in.readDataset());
            }
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        List<RtStructExportRequest.Roi> rois = new java.util.ArrayList<>();
        for (RtStructExportRequest.Contour c : contours) {
            rois.add(new RtStructExportRequest.Roi(rois.size() + 1, "R" + rois.size(), null, "ORGAN", List.of(c)));
        }
        new RtStructExportService(storage, null)
                .export(new RtStructExportRequest("1.2", "1.3.1", "1.4", "L", rois));
        return written.get();
    }

    private static RtStructExportRequest.Contour contour(String sop, String series) {
        return new RtStructExportRequest.Contour(sop, new double[] {0, 0, 0, 1, 0, 0, 1, 1, 0}, "CLOSED_PLANAR", series);
    }

    private static Sequence referencedSeries(Attributes ds) {
        return ds.getNestedDataset(Tag.ReferencedFrameOfReferenceSequence)
                .getNestedDataset(Tag.RTReferencedStudySequence)
                .getSequence(Tag.RTReferencedSeriesSequence);
    }

    private static List<String> images(Attributes seriesItem) {
        return seriesItem.getSequence(Tag.ContourImageSequence).stream()
                .map(i -> i.getString(Tag.ReferencedSOPClassUID) + " " + i.getString(Tag.ReferencedSOPInstanceUID))
                .toList();
    }

    @Test
    void eachSeriesListsOnlyItsOwnImagesWithItsOwnSopClass() throws IOException {
        series("1.3.1", UID.CTImageStorage);
        series("1.3.2", UID.MRImageStorage);
        Attributes ds = export(contour("9.1", "1.3.1"), contour("9.7", "1.3.2"), contour("9.2", null));

        Sequence s = referencedSeries(ds);
        assertEquals(2, s.size());
        assertEquals("1.3.1", s.get(0).getString(Tag.SeriesInstanceUID));
        assertEquals(List.of(UID.CTImageStorage + " 9.1", UID.CTImageStorage + " 9.2"), images(s.get(0)));
        assertEquals("1.3.2", s.get(1).getString(Tag.SeriesInstanceUID));
        assertEquals(List.of(UID.MRImageStorage + " 9.7"), images(s.get(1)));
        // 輪郭ごとの参照も、その画像の SOP Class。
        Attributes mr = ds.getSequence(Tag.ROIContourSequence).get(1).getNestedDataset(Tag.ContourSequence)
                .getNestedDataset(Tag.ContourImageSequence);
        assertEquals(UID.MRImageStorage, mr.getString(Tag.ReferencedSOPClassUID));
        assertEquals("9.7", mr.getString(Tag.ReferencedSOPInstanceUID));
    }

    @Test
    void singleSeriesKeepsOneItemAndNamesTheEquipment() throws IOException {
        series("1.3.1", UID.CTImageStorage);
        Attributes ds = export(contour("9.1", null), contour("9.2", "1.3.1"));

        assertEquals(1, referencedSeries(ds).size());
        assertEquals(2, images(referencedSeries(ds).get(0)).size());
        assertFalse(ds.getString(Tag.Manufacturer, "").isBlank());
        assertFalse(ds.getString(Tag.ManufacturerModelName, "").isBlank());
    }
}
