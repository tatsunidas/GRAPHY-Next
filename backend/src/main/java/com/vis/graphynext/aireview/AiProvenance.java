/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomInputStream;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 保存済みの DICOM に書かれた AI の来歴を読む（書き手は {@code dicom.AiAlgorithm}）。 */
final class AiProvenance {

    record Algorithm(String type, String name, String version, String weightsSha256) {
    }

    private static final Pattern SHA = Pattern.compile("weightsSha256=([0-9a-fA-F]{64})");
    private static final Pattern EQUIPMENT_TYPE = Pattern.compile("^AI algorithm \\((AUTOMATIC|SEMIAUTOMATIC)\\)");

    private AiProvenance() {
    }

    static Attributes readHeader(Path file) throws IOException {
        try (DicomInputStream in = new DicomInputStream(file.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.NO);
            return in.readDataset(o -> o.tag() == Tag.PixelData || o.tag() == Tag.FloatPixelData
                    || o.tag() == Tag.DoubleFloatPixelData);
        }
    }

    /** 結果の種類。 */
    static String kind(Attributes ds) {
        if ("SEG".equals(ds.getString(Tag.Modality))) {
            return "SEG";
        }
        if ("PR".equals(ds.getString(Tag.Modality))) {
            return "PRESENTATION_STATE";
        }
        return UID.ParametricMapStorage.equals(ds.getString(Tag.SOPClassUID)) ? "PARAMETRIC_MAP" : "DERIVED";
    }

    /** AI の来歴。無ければ空。 */
    static List<Algorithm> of(Attributes ds) {
        LinkedHashSet<Algorithm> out = new LinkedHashSet<>();
        Sequence segments = ds.getSequence(Tag.SegmentSequence);
        if (segments != null) {
            for (Attributes segment : segments) {
                Sequence ids = segment.getSequence(Tag.SegmentationAlgorithmIdentificationSequence);
                if (ids == null) {
                    continue;
                }
                for (Attributes id : ids) {
                    Attributes family = id.getNestedDataset(Tag.AlgorithmFamilyCodeSequence);
                    if (family != null && "123110".equals(family.getString(Tag.CodeValue))
                            && "DCM".equals(family.getString(Tag.CodingSchemeDesignator))) {
                        out.add(new Algorithm(segment.getString(Tag.SegmentAlgorithmType),
                                id.getString(Tag.AlgorithmName), id.getString(Tag.AlgorithmVersion),
                                sha(id.getString(Tag.AlgorithmParameters))));
                    }
                }
            }
        }
        Sequence equipment = ds.getSequence(Tag.ContributingEquipmentSequence);
        if (equipment != null) {
            for (Attributes eq : equipment) {
                if (!"AI algorithm".equals(eq.getString(Tag.Manufacturer))) {
                    continue;
                }
                String detail = eq.getString(Tag.ContributionDescription, "");
                Matcher type = EQUIPMENT_TYPE.matcher(detail);
                out.add(new Algorithm(type.find() ? type.group(1) : null, eq.getString(Tag.ManufacturerModelName),
                        eq.getString(Tag.SoftwareVersions), sha(detail)));
            }
        }
        return new ArrayList<>(out);
    }

    private static String sha(String text) {
        Matcher m = SHA.matcher(text == null ? "" : text);
        return m.find() ? m.group(1) : null;
    }
}
