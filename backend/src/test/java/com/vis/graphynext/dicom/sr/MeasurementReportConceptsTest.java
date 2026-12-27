/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.SrContentReader.Node;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 計測の概念コード。平均・標準偏差・最小・最大・面積・周囲長・直径は、PS3.16 の CID の表で確かめた
 * 標準コード（SCT）で書く。過去に私用コードで書いた SR も、同じ量として読める。
 */
class MeasurementReportConceptsTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);
    private static final String HU = "[hnsf'U]";

    private final MeasurementReportService service = new MeasurementReportService(null);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "PAT-1");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Concepts");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        return t;
    }

    private Attributes build(List<Measurement> ms) {
        MeasurementReportRequest req = new MeasurementReportRequest("1.2.3.4", "c", "c", null,
                List.of(new MeasurementGroup("L1", null, null, "1.2.3.4.9", "1.2.3.4.9.1", ms)), null, null);
        return service.build(template(), req, NOW, SrTestRefs.singleFrameCt(req));
    }

    private static void find(Node n, List<Node> out) {
        if ("NUM".equals(n.valueType())) {
            out.add(n);
        }
        for (Node c : n.children()) {
            find(c, out);
        }
    }

    private static List<Node> nums(Attributes sr) {
        List<Node> out = new ArrayList<>();
        find(SrContentReader.read(sr).root(), out);
        return out;
    }

    private record Std(String type, String code, String meaning, String unit) {}

    /** PS3.16 2026e で確かめた値（CID 3488・7464・7470・7471）。 */
    private static final List<Std> STANDARD = List.of(
            new Std("meanValue", "373098007", "Mean", HU),
            new Std("stdDev", "386136009", "Standard Deviation", HU),
            new Std("minValue", "255605001", "Minimum", HU),
            new Std("maxValue", "56851009", "Maximum", HU),
            new Std("area", "42798000", "Area", null),
            new Std("perimeter", "131191004", "Perimeter", null),
            new Std("diameter", "81827009", "Diameter", null));

    @Test
    void 標準コードで書かれ_量の名前は読み戻しで同じ種別になる() {
        List<Measurement> ms = new ArrayList<>();
        for (Std s : STANDARD) {
            ms.add(new Measurement(s.type(), 12.5, s.unit()));
        }
        Attributes sr = build(ms);
        List<Node> got = nums(sr);
        assertEquals(STANDARD.size(), got.size());
        for (int i = 0; i < STANDARD.size(); i++) {
            Std s = STANDARD.get(i);
            Node n = got.get(i);
            assertEquals(s.code(), n.concept().value(), s.type());
            assertEquals("SCT", n.concept().scheme(), s.type());
            assertEquals(s.meaning(), n.concept().meaning(), s.type());
            assertEquals(s.type(), n.quantity(), s.type());
            assertEquals("12.50", n.num().value());
        }
    }

    @Test
    void 標準コードだけの_SR_には私用スキームの素性を付けない() {
        Attributes std = build(List.of(new Measurement("meanValue", 42.3, HU),
                new Measurement("area", 3.0, null), new Measurement("longAxis", 10.0, "mm")));
        assertFalse(std.contains(Tag.CodingSchemeIdentificationSequence));
        // 私用コードを 1 つでも使えば付く（従来どおり）。
        Attributes priv = build(List.of(new Measurement("meanValue", 42.3, HU), new Measurement("volume", 1.0, null)));
        assertTrue(priv.contains(Tag.CodingSchemeIdentificationSequence));
    }

    @Test
    void 最小と最大は負の値も書け_単位は必須() {
        Attributes sr = build(List.of(new Measurement("minValue", -18.0, HU), new Measurement("maxValue", 110.0, HU)));
        List<Node> got = nums(sr);
        assertEquals("-18.00", got.get(0).num().value());
        assertEquals("110.00", got.get(1).num().value());
        assertEquals(HU, got.get(0).num().unit().value());
        // 単位の省略は断る（HU と SUV を取り違えて書かない）。
        for (String t : List.of("minValue", "maxValue")) {
            MeasurementReportRequest req = new MeasurementReportRequest("1.2.3.4", "c", "c", null,
                    List.of(new MeasurementGroup("L1", null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                            List.of(new Measurement(t, 1.0, null)))), null, null);
            assertThrows(IllegalArgumentException.class, () -> service.validate(req), t);
        }
    }

    // ---- 旧コードで書かれた SR を読む ----

    /** 過去の版が書いた NUM（コード値・スキーム・値・単位）を 1 つだけ持つ SR を、手で組み立てる。 */
    private static Attributes legacySr(String codeValue, String scheme, String meaning) {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.ComprehensiveSRStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4.7");
        a.setString(Tag.ValueType, VR.CS, "CONTAINER");
        a.newSequence(Tag.ConceptNameCodeSequence, 1).add(code("126000", "DCM", "Imaging Measurement Report"));
        Attributes num = new Attributes();
        num.setString(Tag.RelationshipType, VR.CS, "CONTAINS");
        num.setString(Tag.ValueType, VR.CS, "NUM");
        num.newSequence(Tag.ConceptNameCodeSequence, 1).add(code(codeValue, scheme, meaning));
        Attributes mv = new Attributes();
        mv.setString(Tag.NumericValue, VR.DS, "7.00");
        mv.newSequence(Tag.MeasurementUnitsCodeSequence, 1).add(code("mm", "UCUM", "mm"));
        num.newSequence(Tag.MeasuredValueSequence, 1).add(mv);
        a.newSequence(Tag.ContentSequence, 1).add(num);
        return a;
    }

    private static Attributes code(String v, String s, String m) {
        Attributes c = new Attributes();
        c.setString(Tag.CodeValue, VR.SH, v);
        c.setString(Tag.CodingSchemeDesignator, VR.SH, s);
        c.setString(Tag.CodeMeaning, VR.LO, m);
        return c;
    }

    @Test
    void 旧コードで書かれた_SR_も_同じ量として読める() {
        // 標準コードへ移す前の版が書いたコード → いまの種別。
        Map<String, String> legacy = Map.of(
                "AREA", "area", "MEAN_VALUE", "meanValue", "STD_DEV", "stdDev",
                "PERIMETER", "perimeter", "DIAMETER", "diameter");
        for (var e : legacy.entrySet()) {
            Node n = nums(legacySr(e.getKey(), "99GRAPHY", e.getKey())).get(0);
            assertEquals(e.getValue(), n.quantity(), e.getKey());
            assertEquals("7.00", n.num().value());
            assertEquals("mm", n.num().unit().value());
        }
        // 長径・短径: 書くのは SRT のまま。SCT の綴り（CID 7470）で書かれていても同じ量として読む。
        assertEquals("longAxis", nums(legacySr("G-A185", "SRT", "Long Axis")).get(0).quantity());
        assertEquals("longAxis", nums(legacySr("103339001", "SCT", "Long Axis")).get(0).quantity());
        assertEquals("shortAxis", nums(legacySr("103340004", "SCT", "Short Axis")).get(0).quantity());
    }

    @Test
    void 旧コードの対応表は_いまの全種別を落とさず_新旧が同じ種別になる() {
        for (Std s : STANDARD) {
            // いまのコード → 種別。
            assertEquals(s.type(), SrMeasurementConcepts.typeOf(s.code(), "SCT"), s.type());
        }
        // 私用スキームのままの種別は、書いたコードがそのまま読める。
        for (String t : List.of("volume", "mass", "absorbedDose", "timeIntegratedActivity", "effectiveHalfLife",
                "bed", "eqd2", "percent", "ratio", "score", "distance", "angle")) {
            SrMeasurementConcepts.Concept c = SrMeasurementConcepts.of(t);
            assertEquals(t, SrMeasurementConcepts.typeOf(c.codeValue(), c.scheme()), t);
        }
    }

    @Test
    void 負例_知らないコードや_スキームの違うコードは種別にならない() {
        assertNull(SrMeasurementConcepts.typeOf("UNKNOWN", "99GRAPHY"));
        assertNull(SrMeasurementConcepts.typeOf("373098007", "99GRAPHY")); // コード値だけ合っていても、スキームが違う
        assertNull(SrMeasurementConcepts.typeOf("MEAN_VALUE", "SCT"));
        assertNull(SrMeasurementConcepts.typeOf(null, "SCT"));
        assertNull(SrMeasurementConcepts.typeOf("373098007", null));
        Node n = nums(legacySr("UNKNOWN", "99GRAPHY", "?")).get(0);
        assertNull(n.quantity()); // 表に無い量は null（黙って別の量にしない）
        assertNotNull(n.concept());
    }
}
