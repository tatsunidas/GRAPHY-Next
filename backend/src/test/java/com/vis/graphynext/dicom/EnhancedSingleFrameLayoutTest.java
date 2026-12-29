/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.vis.graphynext.seriesextract.PlaneUtil;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/** 1 フレームだけの Enhanced 画像の一覧情報（web の組み立て）と面の判定。 */
class EnhancedSingleFrameLayoutTest {

    private static final double[] SAGITTAL = {0, 1, 0, 0, 0, -1};

    private static void seq(Attributes parent, int tag, Attributes item) {
        parent.newSequence(tag, 1).add(item);
    }

    /** 番号の順は位置の逆（法線は -x なので、x が大きいほど手前）。 */
    private static Attributes instance(int number, double x, int frames) {
        Attributes pos = new Attributes();
        pos.setDouble(Tag.ImagePositionPatient, VR.DS, x, -10, 20);
        Attributes ori = new Attributes();
        ori.setDouble(Tag.ImageOrientationPatient, VR.DS, SAGITTAL);
        Attributes measures = new Attributes();
        measures.setDouble(Tag.PixelSpacing, VR.DS, 0.5, 0.8);
        Attributes shared = new Attributes();
        seq(shared, Tag.PlaneOrientationSequence, ori);
        seq(shared, Tag.PixelMeasuresSequence, measures);
        Attributes frame = new Attributes();
        seq(frame, Tag.PlanePositionSequence, pos);
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, UID.EnhancedCTImageStorage);
        ds.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3." + number);
        ds.setInt(Tag.InstanceNumber, VR.IS, number);
        ds.setInt(Tag.NumberOfFrames, VR.IS, frames);
        seq(ds, Tag.SharedFunctionalGroupsSequence, shared);
        seq(ds, Tag.PerFrameFunctionalGroupsSequence, frame);
        return ds;
    }

    @Test
    void layoutReadsTheFunctionalGroups() {
        SeriesLayout layout = SeriesLayoutAssembler.fromAttributes(List.of(instance(1, 0, 1), instance(2, 5, 1)));
        assertArrayEquals(SAGITTAL, layout.imageOrientationPatient(), 0);
        assertEquals(0.5, layout.pixelSpacingRow(), 0);
        assertEquals(0.8, layout.pixelSpacingCol(), 0);
        assertEquals("1.2.3.2", layout.cells().stream().filter(c -> c.z() == 0).findFirst().orElseThrow().sopInstanceUid());
        assertArrayEquals(new double[] {5, -10, 20}, layout.zSpatial().get(0).imagePositionPatient(), 0);
    }

    @Test
    void planeIsReadForSingleFrameOnly() {
        assertEquals(PlaneUtil.SAGITTAL, PlaneUtil.planeOf(instance(1, 0, 1)));
        assertNull(PlaneUtil.planeOf(instance(1, 0, 2)));
    }
}
