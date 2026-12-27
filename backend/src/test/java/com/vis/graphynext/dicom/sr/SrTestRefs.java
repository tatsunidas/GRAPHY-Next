/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportService.SopRef;
import org.dcm4che3.data.UID;

import java.util.LinkedHashMap;
import java.util.Map;

/** テスト用: 要求が参照する画像をすべて「単一フレームの CT」として解決した結果を作る。 */
final class SrTestRefs {

    private SrTestRefs() {
    }

    static Map<String, SopRef> singleFrameCt(MeasurementReportRequest req) {
        return of(req, UID.CTImageStorage, 1);
    }

    static Map<String, SopRef> of(MeasurementReportRequest req, String sopClassUid, Integer frames) {
        Map<String, SopRef> out = new LinkedHashMap<>();
        if (req.groups() != null) {
            for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
                if (g.sopInstanceUid() != null && !g.sopInstanceUid().isBlank()) {
                    out.put(g.sopInstanceUid(), new SopRef(sopClassUid, frames));
                }
            }
        }
        return out;
    }
}
