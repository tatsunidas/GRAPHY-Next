/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** findscu の出力（実測の形）から、相手があいまい一致を受け入れたかを読む。 */
class FuzzyNegotiationTest {

    private static String log(String ext, String eol) {
        return String.join(eol,
                "INFO  - ME->FAKE(1) << A-ASSOCIATE-RQ",
                "DEBUG - A-ASSOCIATE-RQ[",
                "  calledAET: FAKE",
                "  ExtendedNegotiation[",
                "    sopClass: 1.2.840.10008.5.1.4.1.2.2.1 - Study Root Query/Retrieve Information Model - FIND",
                "    info: [0, 0, 1, ]",
                "  ]",
                "]",
                "INFO  - ME->FAKE(1) >> A-ASSOCIATE-AC",
                "DEBUG - A-ASSOCIATE-AC[",
                "  calledAET: FAKE",
                "  PresentationContext[id: 1",
                "    result: 0 - acceptance",
                "  ]",
                ext,
                "]",
                "INFO  - ME->FAKE(1) << 1:C-FIND-RQ[pcid=1, prior=0") + eol;
    }

    private static final String EXT_ON = String.join("\n",
            "  ExtendedNegotiation[",
            "    sopClass: 1.2.840.10008.5.1.4.1.2.2.1 - Study Root Query/Retrieve Information Model - FIND",
            "    info: [0, 0, 1, ]",
            "  ]");
    private static final String EXT_OFF = EXT_ON.replace("[0, 0, 1, ]", "[0, 0, 0, ]");

    @Test
    void acceptedWhenTheAnswerCarriesTheFuzzyBit() {
        assertTrue(FuzzyNegotiation.accepted(log(EXT_ON, "\n")));
        assertTrue(FuzzyNegotiation.accepted(log(EXT_ON.replace("\n", "\r\n"), "\r\n")), "Windows の改行でも読める");
    }

    @Test
    void notAcceptedWhenTheAnswerHasNoExtensionOrTheBitIsOff() {
        // 要求（RQ）には拡張ネゴシエーションがあるが、応答（AC）に無い: 拒否
        assertFalse(FuzzyNegotiation.accepted(log("", "\n").replace("\n\n]", "\n]")));
        assertFalse(FuzzyNegotiation.accepted(log(EXT_OFF, "\n")));
        assertFalse(FuzzyNegotiation.accepted(null));
        assertFalse(FuzzyNegotiation.accepted("応答が読めない出力"));
    }
}
