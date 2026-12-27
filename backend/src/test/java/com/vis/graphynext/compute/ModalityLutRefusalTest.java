package com.vis.graphynext.compute;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

/** 値の変換が表（Modality LUT Sequence）の画像は、ボリュームの組み立て（npz・NIfTI）で理由つきで断る。 */
class ModalityLutRefusalTest {

    private static Attributes image(boolean table) {
        Attributes ds = new Attributes();
        ds.setInt(Tag.Rows, VR.US, 2);
        ds.setInt(Tag.Columns, VR.US, 2);
        ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
        ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        ds.setInt(Tag.BitsAllocated, VR.US, 16);
        ds.setBytes(Tag.PixelData, VR.OW, new byte[8]);
        if (table) {
            Attributes item = new Attributes();
            item.setInt(Tag.LUTDescriptor, VR.US, 1, 0, 16);
            item.setBytes(Tag.LUTData, VR.OW, new byte[] { 1, 0 });
            ds.newSequence(Tag.ModalityLUTSequence, 1).add(item);
        }
        return ds;
    }

    @Test
    void refusesAnImageWithAModalityLut_andAcceptsTheSameImageWithoutIt() throws Exception {
        new VolumeAssembler(null).accept(image(false), UID.ExplicitVRLittleEndian);
        VolumeAssembler.UnsupportedLayout e = assertThrows(VolumeAssembler.UnsupportedLayout.class,
                () -> new VolumeAssembler(null).accept(image(true), UID.ExplicitVRLittleEndian));
        assertEquals("npz-modality-lut", e.getMessage());
    }

    @Test
    void anEmptySequenceIsNotATable() throws Exception {
        Attributes ds = image(false);
        ds.newSequence(Tag.ModalityLUTSequence, 0);
        new VolumeAssembler(null).accept(ds, UID.ExplicitVRLittleEndian);
    }
}
