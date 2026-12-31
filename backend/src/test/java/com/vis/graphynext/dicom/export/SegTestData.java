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
import org.dcm4che3.util.UIDUtils;
import org.springframework.beans.factory.ObjectProvider;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;

import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** 合成の SEG（UID は毎回変える）。 */
final class SegTestData {

    /** 8 の倍数でない画素数（206×206 = 42,436）。 */
    static final int SIDE = 206;
    static final int FRAME = SIDE * SIDE;

    private SegTestData() {
    }

    /** フレーム k の塗り。先頭と末尾の画素も塗り、1 ビットのずれでも分かるようにする。 */
    static byte[] plane(int k) {
        byte[] p = new byte[FRAME];
        for (int y = 20; y < 40; y++) {
            for (int x = 10 + 7 * k; x < 30 + 7 * k; x++) p[y * SIDE + x] = 1;
        }
        p[0] = 1;
        p[FRAME - 1] = 1;
        return p;
    }

    static byte[] contiguous(byte[]... planes) {
        byte[] out = new byte[(int) (((long) planes.length * planes[0].length + 7) / 8)];
        long bit = 0;
        for (byte[] p : planes) {
            for (byte v : p) {
                if (v != 0) out[(int) (bit >> 3)] |= (byte) (1 << (int) (bit & 7));
                bit++;
            }
        }
        return out;
    }

    static byte[] frameAligned(byte[]... planes) {
        int frameBytes = (planes[0].length + 7) / 8;
        byte[] out = new byte[frameBytes * planes.length];
        for (int k = 0; k < planes.length; k++) {
            byte[] one = contiguous(planes[k]);
            System.arraycopy(one, 0, out, k * frameBytes, one.length);
        }
        return out;
    }

    static byte[] bytePerPixel(byte[]... planes) {
        byte[] out = new byte[planes.length * planes[0].length];
        for (int k = 0; k < planes.length; k++) System.arraycopy(planes[k], 0, out, k * planes[0].length, planes[k].length);
        return out;
    }

    static Attributes source(String sop) {
        Attributes src = new Attributes();
        src.setString(Tag.ReferencedSOPClassUID, VR.UI, UID.CTImageStorage);
        src.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
        return src;
    }

    static Attributes derivation(String... sops) {
        Attributes deriv = new Attributes();
        Sequence s = deriv.newSequence(Tag.SourceImageSequence, sops.length);
        for (String sop : sops) s.add(source(sop));
        return deriv;
    }

    /** 1 セグメントの 1 ビット SEG。refs は各フレームの参照元（null なら書かない）。 */
    static Attributes seg(String study, String series, int nf, byte[] pixelData, String[] refs) {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, SegFrameExpander.SOP_CLASS_SEG);
        ds.setString(Tag.SOPInstanceUID, VR.UI, UIDUtils.createUID());
        ds.setString(Tag.StudyInstanceUID, VR.UI, study);
        ds.setString(Tag.SeriesInstanceUID, VR.UI, series);
        ds.setString(Tag.Modality, VR.CS, "SEG");
        ds.setInt(Tag.Rows, VR.US, SIDE);
        ds.setInt(Tag.Columns, VR.US, SIDE);
        ds.setInt(Tag.NumberOfFrames, VR.IS, nf);
        ds.setInt(Tag.BitsAllocated, VR.US, 1);
        ds.setInt(Tag.BitsStored, VR.US, 1);
        ds.setInt(Tag.HighBit, VR.US, 0);
        ds.setInt(Tag.PixelRepresentation, VR.US, 0);
        ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
        ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        Attributes seg = new Attributes();
        seg.setInt(Tag.SegmentNumber, VR.US, 1);
        seg.setString(Tag.SegmentLabel, VR.LO, "Area");
        ds.newSequence(Tag.SegmentSequence, 1).add(seg);
        Sequence pf = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, nf);
        for (int i = 0; i < nf; i++) {
            Attributes fr = new Attributes();
            Attributes segId = new Attributes();
            segId.setInt(Tag.ReferencedSegmentNumber, VR.US, 1);
            fr.newSequence(Tag.SegmentIdentificationSequence, 1).add(segId);
            Attributes pp = new Attributes();
            pp.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, i * 2.0);
            fr.newSequence(Tag.PlanePositionSequence, 1).add(pp);
            if (refs != null && refs[i] != null) {
                fr.newSequence(Tag.DerivationImageSequence, 1).add(derivation(refs[i]));
            }
            pf.add(fr);
        }
        ds.setBytes(Tag.PixelData, VR.OB, pixelData);
        return ds;
    }

    static Path write(Path dir, Attributes ds) throws IOException {
        Path f = dir.resolve(ds.getString(Tag.SOPInstanceUID) + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
        }
        return f;
    }

    static SegReadService service(Path... files) {
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(files));
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> noWeb = mock(ObjectProvider.class);
        return new SegReadService(storage, noWeb);
    }
}
