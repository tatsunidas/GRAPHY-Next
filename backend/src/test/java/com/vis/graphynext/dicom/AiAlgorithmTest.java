/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Tag;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class AiAlgorithmTest {

    private static final String SHA = "A".repeat(64);

    @Test
    void refusesWhatTheStandardCannotCarry() {
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("MANUAL", "m", "1", null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm(null, "m", "1", null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("AUTOMATIC", " ", "1", null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("AUTOMATIC", "m", null, null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("AUTOMATIC", "m".repeat(65), "1", null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("AUTOMATIC", "a\\b", "1", null, null));
        assertThrows(IllegalArgumentException.class, () -> new AiAlgorithm("AUTOMATIC", "m", "1", "abc", null));
    }

    @Test
    void parametersCarryTheHashAndEnvironmentOnlyWhenGiven() {
        assertNull(new AiAlgorithm("AUTOMATIC", "m", "1", null, " ").parameters());
        assertNull(new AiAlgorithm("AUTOMATIC", "m", "1", null, null).identificationItem().getString(Tag.AlgorithmParameters));
        assertEquals("weightsSha256=" + "a".repeat(64) + "; environment=cpu",
                new AiAlgorithm("SEMIAUTOMATIC", "m", "1", SHA, "cpu").parameters());
    }
}
