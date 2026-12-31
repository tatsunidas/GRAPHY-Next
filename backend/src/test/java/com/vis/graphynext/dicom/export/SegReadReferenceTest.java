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

import java.nio.file.Path;
import java.util.List;

import static com.vis.graphynext.dicom.export.SegTestData.*;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

/** フレームの参照元と位置を、フレームごと→共有の順に探す。 */
class SegReadReferenceTest {

    @TempDir
    Path dir;

    private List<SegImportResult.Frame> frames(Attributes ds) throws Exception {
        return service(write(dir, ds)).read("1.2.3", "1.2.3.5").segments().get(0).frames();
    }

    private static Attributes twoFrames(String[] refs) {
        return seg("1.2.3", "1.2.3.5", 2, contiguous(plane(0), plane(1)), refs);
    }

    private static void shared(Attributes ds, Attributes... derivations) {
        Attributes sh = new Attributes();
        var s = sh.newSequence(Tag.DerivationImageSequence, derivations.length);
        for (Attributes d : derivations) s.add(d);
        ds.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(sh);
    }

    @Test
    void sharedSingleSourceAppliesToEveryFrame() throws Exception {
        String sop = UIDUtils.createUID();
        Attributes ds = twoFrames(null);
        shared(ds, derivation(sop));
        for (var f : frames(ds)) assertEquals(sop, f.referencedSopInstanceUid());
    }

    @Test
    void severalSharedSourcesAreNotGuessed() throws Exception {
        Attributes ds = twoFrames(null);
        shared(ds, derivation(UIDUtils.createUID(), UIDUtils.createUID()));
        for (var f : frames(ds)) assertNull(f.referencedSopInstanceUid());
    }

    @Test
    void perFrameReferenceWinsOverShared() throws Exception {
        String[] own = { UIDUtils.createUID(), UIDUtils.createUID() };
        Attributes ds = twoFrames(own);
        shared(ds, derivation(UIDUtils.createUID()));
        List<SegImportResult.Frame> f = frames(ds);
        assertEquals(own[0], f.get(0).referencedSopInstanceUid());
        assertEquals(own[1], f.get(1).referencedSopInstanceUid());
    }

    @Test
    void sharedPlanePositionIsUsedWhenFramesHaveNone() throws Exception {
        Attributes ds = twoFrames(null);
        for (Attributes fr : ds.getSequence(Tag.PerFrameFunctionalGroupsSequence)) fr.remove(Tag.PlanePositionSequence);
        Attributes pp = new Attributes();
        pp.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, 4);
        Attributes sh = new Attributes();
        sh.newSequence(Tag.PlanePositionSequence, 1).add(pp);
        ds.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(sh);
        for (var f : frames(ds)) assertArrayEquals(new double[] { 0, 0, 4 }, f.imagePositionPatient());
    }
}
