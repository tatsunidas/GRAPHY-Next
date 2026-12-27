package com.vis.graphynext.imagej;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.junit.jupiter.api.Test;

class ModalityLutBridgeTest {

    @Test
    void refusesOnlyWithTheSequence() {
        Attributes ds = new Attributes();
        assertDoesNotThrow(() -> ImageJBridgeService.requireNoModalityLut(ds));
        ds.newSequence(Tag.ModalityLUTSequence, 1).add(new Attributes());
        assertThrows(ImageJBridgeService.ModalityLutRefused.class, () -> ImageJBridgeService.requireNoModalityLut(ds));
    }
}
