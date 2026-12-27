package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.function.Consumer;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

class ModalityLutImageTest {

    private static Attributes withTable(Consumer<Attributes> extra) {
        Attributes ds = new Attributes();
        ds.setString(Tag.Modality, VR.CS, "CR");
        ds.setInt(Tag.BitsAllocated, VR.US, 8);
        Attributes item = new Attributes();
        item.setInt(Tag.LUTDescriptor, VR.US, 256, 0, 16);
        ds.newSequence(Tag.ModalityLUTSequence, 1).add(item);
        extra.accept(ds);
        return ds;
    }

    private static void assertNotUsed(Consumer<Attributes> extra) {
        assertFalse(ModalityLutImage.usesTable(withTable(extra)));
        assertEquals(0, ModalityLutImage.tableBits(withTable(extra)));
    }

    @Test
    void usesTheTableWithoutRescale() {
        assertTrue(ModalityLutImage.usesTable(withTable(ds -> { })));
        assertEquals(16, SeriesLayoutAssembler.readPixelFormat(withTable(ds -> { })).modalityLutBits());
    }

    @Test
    void rescaleWins() {
        assertNotUsed(ds -> ds.setString(Tag.RescaleSlope, VR.DS, "2"));
        assertNotUsed(ds -> ds.setString(Tag.RescaleIntercept, VR.DS, "0"));
    }

    @Test
    void anEmptyRescaleIsNotARescale() {
        assertTrue(ModalityLutImage.usesTable(withTable(ds -> ds.setNull(Tag.RescaleSlope, VR.DS))));
    }

    @Test
    void notForProjectionXrayOrColor() {
        assertNotUsed(ds -> ds.setString(Tag.Modality, VR.CS, "XA"));
        assertNotUsed(ds -> ds.setString(Tag.Modality, VR.CS, "RF"));
        assertNotUsed(ds -> ds.setString(Tag.SOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.12.2"));
        assertNotUsed(ds -> ds.setInt(Tag.SamplesPerPixel, VR.US, 3));
    }

    @Test
    void noOrEmptySequence() {
        Attributes ds = new Attributes();
        assertFalse(ModalityLutImage.usesTable(ds));
        ds.newSequence(Tag.ModalityLUTSequence, 0);
        assertFalse(ModalityLutImage.usesTable(ds));
    }
}
