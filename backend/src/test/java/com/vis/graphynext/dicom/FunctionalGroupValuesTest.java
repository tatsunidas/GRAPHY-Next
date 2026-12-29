/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;

/** 値の変換と窓を読む順と、切り出したフレーム・一覧情報への反映。 */
class FunctionalGroupValuesTest {

    private static Attributes item(int sequenceTag, int tag1, double v1, int tag2, double v2) {
        Attributes a = new Attributes();
        a.setDouble(tag1, VR.DS, v1);
        a.setDouble(tag2, VR.DS, v2);
        if (sequenceTag == Tag.PixelValueTransformationSequence) {
            a.setString(Tag.RescaleType, VR.LO, "HU");
        }
        return a;
    }

    private static void group(Attributes parent, double slope, double intercept, double center, double width) {
        parent.newSequence(Tag.PixelValueTransformationSequence, 1).add(item(Tag.PixelValueTransformationSequence,
                Tag.RescaleSlope, slope, Tag.RescaleIntercept, intercept));
        parent.newSequence(Tag.FrameVOILUTSequence, 1).add(item(Tag.FrameVOILUTSequence,
                Tag.WindowCenter, center, Tag.WindowWidth, width));
    }

    /** 2 フレーム。フレームごとの値（フレーム 2 は傾きが小数）。 */
    private static Attributes perFrame() {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, UID.EnhancedCTImageStorage);
        ds.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3");
        ds.setString(Tag.Modality, VR.CS, "CT");
        ds.setInt(Tag.Rows, VR.US, 2);
        ds.setInt(Tag.Columns, VR.US, 2);
        ds.setInt(Tag.BitsAllocated, VR.US, 16);
        ds.setInt(Tag.NumberOfFrames, VR.IS, 2);
        ds.setBytes(Tag.PixelData, VR.OW, new byte[16]);
        Sequence pf = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, 2);
        for (int i = 0; i < 2; i++) {
            Attributes f = new Attributes();
            group(f, i == 0 ? 1 : 0.5, i == 0 ? -1024 : -500, 40 + 20 * i, 400);
            pf.add(f);
        }
        return ds;
    }

    private static Attributes read(byte[] part10) throws Exception {
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(part10))) {
            return in.readDataset();
        }
    }

    @Test
    void extractedFrameCarriesItsOwnRescaleAndWindow() throws Exception {
        Attributes frame = read(SegFrameExpander.extractFrame(perFrame(), 1));
        assertEquals(0.5, frame.getDouble(Tag.RescaleSlope, 0));
        assertEquals(-500, frame.getDouble(Tag.RescaleIntercept, 0));
        assertEquals("HU", frame.getString(Tag.RescaleType));
        assertEquals(60, frame.getDouble(Tag.WindowCenter, 0));
        assertEquals(400, frame.getDouble(Tag.WindowWidth, 0));
    }

    @Test
    void rootValuesWin() throws Exception {
        Attributes ds = perFrame();
        ds.setDouble(Tag.RescaleSlope, VR.DS, 3);
        ds.setDouble(Tag.WindowCenter, VR.DS, 7);
        assertSame(ds, FunctionalGroupValues.rescale(ds, 1));
        assertSame(ds, FunctionalGroupValues.voi(ds, 1));
        Attributes frame = read(SegFrameExpander.extractFrame(ds, 1));
        assertEquals(3, frame.getDouble(Tag.RescaleSlope, 0));
        // 根の窓は従来どおり切り出し先へは写さない
        assertFalse(frame.contains(Tag.WindowCenter));
        assertFalse(frame.contains(Tag.RescaleType));
    }

    @Test
    void layoutReportsAFractionalRescaleWhenFramesDiffer() {
        SeriesLayout.PixelFormat first = SeriesLayoutAssembler.readPixelFormat(perFrame());
        assertEquals(1, first.rescaleSlope());
        assertEquals(-1024, first.rescaleIntercept());
    }
}
