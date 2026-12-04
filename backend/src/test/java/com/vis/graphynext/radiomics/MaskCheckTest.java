/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class MaskCheckTest {

    private static final Set<String> T0 = Set.of("a1", "a2", "a3");
    private static final Set<String> T1 = Set.of("b1", "b2", "b3");
    private static final Map<Integer, Set<String>> BY = Map.of(0, T0, 1, T1);

    @Test
    void referencedImagesAreSelected_isMatch() {
        var r = MaskCheck.classify(Set.of("b1", "b2"), Set.of("S"), "S", T1, BY);
        assertEquals(MaskCheck.Status.MATCH, r.status());
        assertEquals(2, r.matched());
    }

    @Test
    void anotherTimePoint_isDetectedWithSuggestion() {
        var r = MaskCheck.classify(Set.of("b1", "b2", "b3"), Set.of("S"), "S", T0, BY);
        assertEquals(MaskCheck.Status.OTHER_TIMEPOINT, r.status());
        assertEquals(1, r.suggestedTimePoint());
        assertEquals(0, r.matched());
    }

    @Test
    void referencesOutsideTheSeries_isPartial() {
        var r = MaskCheck.classify(Set.of("b1", "x9"), Set.of("S"), "S", T1, BY);
        assertEquals(MaskCheck.Status.PARTIAL, r.status());
        assertEquals(1, r.matched());
        assertEquals(2, r.referenced());
    }

    @Test
    void referencesSpreadOverTimePoints_isSpread_notAMistake() {
        // HCC_001 の C-A-P と同じ形: 参照が 2 回の取得にまたがり、どの時間点にも収まらない。
        var r = MaskCheck.classify(Set.of("a1", "b2"), Set.of("S"), "S", T0, BY);
        assertEquals(MaskCheck.Status.SPREAD, r.status());
        assertEquals(1, r.matched());
        assertEquals(-1, r.suggestedTimePoint());
        assertEquals(MaskCheck.Status.SPREAD, MaskCheck.classify(Set.of("a1", "b2"), Set.of("S"), "S", T1, BY).status());
    }

    @Test
    void anotherTimePointCoversAll_evenWhenSomeMatch_isSuggested() {
        var r = MaskCheck.classify(Set.of("b1", "b2"), Set.of("S"), "S", Set.of("b1", "a1"), BY);
        assertEquals(MaskCheck.Status.OTHER_TIMEPOINT, r.status());
        assertEquals(1, r.suggestedTimePoint());
        assertEquals(1, r.matched());
    }

    @Test
    void anotherSeries_isDetected() {
        var r = MaskCheck.classify(Set.of("z1", "z2"), Set.of("OTHER"), "S", T0, BY);
        assertEquals(MaskCheck.Status.OTHER_SERIES, r.status());
        assertEquals(-1, r.suggestedTimePoint());
    }

    @Test
    void noReferences_isUnknown_unlessSeriesDiffers() {
        assertEquals(MaskCheck.Status.UNKNOWN, MaskCheck.classify(Set.of(), Set.of(), "S", T0, BY).status());
        assertEquals(MaskCheck.Status.UNKNOWN, MaskCheck.classify(Set.of(), Set.of("S"), "S", T0, BY).status());
        assertEquals(MaskCheck.Status.OTHER_SERIES, MaskCheck.classify(Set.of(), Set.of("O"), "S", T0, BY).status());
    }
}
