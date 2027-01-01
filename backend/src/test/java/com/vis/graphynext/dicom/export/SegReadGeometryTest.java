/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.dcm4che3.util.UIDUtils;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;

/** 取り込み側が格子を比べるための、向き・画素間隔・基準座標系の読み出し。 */
class SegReadGeometryTest {

    @TempDir
    Path dir;

    private final String study = UIDUtils.createUID();
    private final String series = UIDUtils.createUID();

    private static Attributes orientation(double... iop) {
        Attributes a = new Attributes();
        a.setDouble(Tag.ImageOrientationPatient, VR.DS, iop);
        return a;
    }

    private static Attributes measures(double row, double col) {
        Attributes a = new Attributes();
        a.setDouble(Tag.PixelSpacing, VR.DS, row, col);
        return a;
    }

    private SegImportResult read(Attributes ds) throws IOException {
        return SegTestData.service(SegTestData.write(dir, ds)).read(study, series);
    }

    private Attributes seg() {
        byte[] px = SegTestData.contiguous(SegTestData.plane(0), SegTestData.plane(1));
        return SegTestData.seg(study, series, 2, px, null);
    }

    @Test
    void sharedGeometryAndFrameOfReferenceAreReturned() throws IOException {
        Attributes ds = seg();
        String frameOfReference = UIDUtils.createUID();
        ds.setString(Tag.FrameOfReferenceUID, VR.UI, frameOfReference);
        Attributes shared = new Attributes();
        shared.newSequence(Tag.PlaneOrientationSequence, 1).add(orientation(0, -1, 0, 1, 0, 0));
        shared.newSequence(Tag.PixelMeasuresSequence, 1).add(measures(2, 0.5));
        ds.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(shared);

        SegImportResult r = read(ds);

        assertThat(r.frameOfReferenceUid()).isEqualTo(frameOfReference);
        assertThat(r.segments().get(0).frames()).hasSize(2).allSatisfy(f -> {
            assertThat(f.imageOrientationPatient()).containsExactly(0, -1, 0, 1, 0, 0);
            assertThat(f.pixelSpacing()).containsExactly(2, 0.5);
        });
    }

    @Test
    void perFrameGeometryWinsOverShared() throws IOException {
        Attributes ds = seg();
        Attributes shared = new Attributes();
        shared.newSequence(Tag.PlaneOrientationSequence, 1).add(orientation(1, 0, 0, 0, 1, 0));
        shared.newSequence(Tag.PixelMeasuresSequence, 1).add(measures(1, 1));
        ds.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(shared);
        Attributes second = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence).get(1);
        second.newSequence(Tag.PlaneOrientationSequence, 1).add(orientation(-1, 0, 0, 0, -1, 0));
        second.newSequence(Tag.PixelMeasuresSequence, 1).add(measures(3, 3));

        var frames = read(ds).segments().get(0).frames();

        assertThat(frames.get(0).imageOrientationPatient()).containsExactly(1, 0, 0, 0, 1, 0);
        assertThat(frames.get(0).pixelSpacing()).containsExactly(1, 1);
        assertThat(frames.get(1).imageOrientationPatient()).containsExactly(-1, 0, 0, 0, -1, 0);
        assertThat(frames.get(1).pixelSpacing()).containsExactly(3, 3);
    }

    @Test
    void absentGeometryIsNull() throws IOException {
        SegImportResult r = read(seg());

        assertThat(r.frameOfReferenceUid()).isNull();
        assertThat(r.segments().get(0).frames()).allSatisfy(f -> {
            assertThat(f.imageOrientationPatient()).isNull();
            assertThat(f.pixelSpacing()).isNull();
        });
    }
}
