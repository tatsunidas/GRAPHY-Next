package com.vis.graphynext.radiomics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

/** 解析の入力は、値の変換が表（Modality LUT Sequence）の画像を断る。 */
class ModalityLutInputTest {

    @Test
    void refusesOnlyWithTheSequence() {
        Attributes ds = new Attributes();
        ds.setInt(Tag.Rows, VR.US, 1);
        ds.setInt(Tag.Columns, VR.US, 2);
        ds.setInt(Tag.BitsAllocated, VR.US, 16);
        byte[] px = { 10, 0, 11, 0 };
        assertEquals(11f, RadiomicsMapEngine.processorFrom(ds, "1.2", px, false).ip().getf(1, 0), 0f);
        ds.newSequence(Tag.ModalityLUTSequence, 1).add(new Attributes());
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> RadiomicsMapEngine.processorFrom(ds, "1.2", px, false));
        assertTrue(e.getMessage().contains("Modality LUT"));
    }
}
