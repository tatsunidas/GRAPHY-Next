/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.SrContentReader.Node;
import com.vis.graphynext.dicom.sr.SrUnits.UnitCode;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 計測 SR の単位: UCUM の式として書く。16 文字超は LongCodeValue。SUV は CID 85。数値は変えない。 */
class MeasurementReportUnitsTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);
    private final MeasurementReportService service = new MeasurementReportService(null);

    // ---- UCUM の式の判定 ----

    @Test
    void このアプリが使う単位は_UCUM_の式として読める() {
        for (String u : List.of("mm", "cm", "m", "mm2", "cm2", "mm3", "mL", "ml", "L", "g", "kg", "mg", "Gy", "Bq", "Bq.s",
                "MBq", "h", "min", "s", "d", "%", "1", "deg", "[hnsf'U]", "{score}", "g/ml{SUVbw}", "cm2/ml{SUVbsa}",
                "g/ml{SUVlbm(Janma)}", "%{ID}/ml", "{SUVR}", "mm/s", "s-1", "/min", "mmol", "kg/m2", "Gy.h")) {
            assertTrue(SrUnits.isUcum(u), u);
        }
    }

    @Test
    void 負例_UCUM_の式でないものは読めない() {
        for (String u : List.of("", "HU", "px", "mmHg", "frames", "a b", "m/", "//", "{", "{}", "mm{", "[xx]", "kk", "m..s",
                "µm", "mm\\s", "SUVbw", "cm 2", "mmin", "mh")) {
            assertFalse(SrUnits.isUcum(u), "「" + u + "」");
        }
        assertFalse(SrUnits.isUcum(null));
    }

    // ---- 単位コードの作り方 ----

    @Test
    void 普通の単位は式がそのまま入り_人が読む名前が付く() {
        UnitCode u = SrUnits.of("cm2");
        assertEquals("cm2", u.codeValue());
        assertNull(u.longCodeValue());
        assertEquals("square centimeter", u.meaning());
        assertEquals("millimeter", SrUnits.of(" mm ").meaning()); // 前後の空白は無視
        assertEquals("[hnsf'U]", SrUnits.of("[hnsf'U]").codeValue());
        assertEquals("Hounsfield unit", SrUnits.of("[hnsf'U]").meaning());
    }

    @Test
    void HU_は_UCUM_の_hnsfU_に直る() {
        UnitCode u = SrUnits.of("HU");
        assertEquals("[hnsf'U]", u.codeValue());
        assertEquals("Hounsfield unit", u.meaning());
    }

    @Test
    void CID_85_の_SUV_単位は標準の名前で書き_16_文字超は_LongCodeValue() {
        assertEquals(6, SrUnits.CID_85.size());
        for (var e : SrUnits.CID_85.entrySet()) {
            UnitCode u = SrUnits.of(e.getKey());
            assertEquals(e.getValue(), u.meaning(), e.getKey()); // 標準の CodeMeaning
            assertTrue(u.meaning().length() <= SrUnits.LO_MAX, e.getKey());
            assertEquals(e.getKey(), u.expression());
            if (e.getKey().length() <= SrUnits.SH_MAX) {
                assertEquals(e.getKey(), u.codeValue(), e.getKey());
                assertNull(u.longCodeValue());
            } else {
                assertNull(u.codeValue(), e.getKey()); // CodeValue（SH）に 16 文字超は入れない
                assertEquals(e.getKey(), u.longCodeValue());
            }
        }
        // 例: Janmahasatian は 19 文字 → LongCodeValue、SUVbw は 11 文字 → CodeValue。
        assertEquals("g/ml{SUVlbm(Janma)}", SrUnits.of("g/ml{SUVlbm(Janma)}").longCodeValue());
        assertEquals("g/ml{SUVbw}", SrUnits.of("g/ml{SUVbw}").codeValue());
    }

    @Test
    void UCUM_でない単位は断らず_注釈にして_元の綴りを意味に残す() {
        UnitCode px = SrUnits.of("px");
        assertEquals("{px}", px.codeValue());
        assertEquals("px", px.meaning());
        assertTrue(SrUnits.isUcum(px.expression())); // 書いたものは UCUM の式として読める
        assertEquals("{mmHg}", SrUnits.of("mmHg").codeValue());
        assertEquals("{frames@30fps}", SrUnits.of("frames@30fps").codeValue());
    }

    @Test
    void 負例_書けない単位は断る() {
        for (String bad : new String[] {null, "", "  ", "a b", "µm", "mm\\s", "px{b}", "x".repeat(70)}) {
            assertThrows(IllegalArgumentException.class, () -> SrUnits.of(bad), "「" + bad + "」");
        }
    }

    // ---- SR に書く ----

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "PAT-1");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Units");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        return t;
    }

    private Attributes build(Measurement m) {
        MeasurementReportRequest req = request(m);
        return service.build(template(), req, NOW, SrTestRefs.singleFrameCt(req));
    }

    private static MeasurementReportRequest request(Measurement m) {
        return new MeasurementReportRequest("1.2.3.4", "u", "u", null,
                List.of(new MeasurementGroup("L1", null, null, "1.2.3.4.9", "1.2.3.4.9.1", List.of(m))), null, null);
    }

    private static Attributes unitItem(Attributes sr) {
        List<Attributes> out = new ArrayList<>();
        collectUnits(sr, out);
        assertEquals(1, out.size());
        return out.get(0);
    }

    private static void collectUnits(Attributes item, List<Attributes> out) {
        var mv = item.getSequence(Tag.MeasuredValueSequence);
        if (mv != null) {
            for (Attributes m : mv) {
                var u = m.getSequence(Tag.MeasurementUnitsCodeSequence);
                if (u != null) {
                    out.add(u.get(0));
                }
            }
        }
        var content = item.getSequence(Tag.ContentSequence);
        if (content != null) {
            for (Attributes c : content) {
                collectUnits(c, out);
            }
        }
    }

    @Test
    void LongCodeValue_の単位は_CodeValue_を持たず_読み戻しは式を返す() {
        Attributes sr = build(new Measurement("meanValue", 3.14159, "g/ml{SUVlbm(Janma)}"));
        Attributes u = unitItem(sr);
        assertFalse(u.contains(Tag.CodeValue));
        assertEquals("g/ml{SUVlbm(Janma)}", u.getString(Tag.LongCodeValue));
        assertEquals(VR.UC, u.getVR(Tag.LongCodeValue));
        assertEquals("UCUM", u.getString(Tag.CodingSchemeDesignator));
        assertEquals("Standardized Uptake Value lean body mass (Janma)", u.getString(Tag.CodeMeaning));

        List<Node> nums = new ArrayList<>();
        collectNums(SrContentReader.read(sr).root(), nums);
        assertEquals("g/ml{SUVlbm(Janma)}", nums.get(0).num().unit().value());
        assertEquals("3.14", nums.get(0).num().value()); // 数値は単位を変えても同じ
    }

    private static void collectNums(Node n, List<Node> out) {
        if ("NUM".equals(n.valueType())) {
            out.add(n);
        }
        for (Node c : n.children()) {
            collectNums(c, out);
        }
    }

    @Test
    void 単位の書き方を変えても_数値は変わらない() {
        // HU → [hnsf'U]: 単位のコードだけが変わり、NumericValue・FloatingPointValue は同じ。
        Attributes a = build(new Measurement("meanValue", -95.25, "HU"));
        Attributes b = build(new Measurement("meanValue", -95.25, "[hnsf'U]"));
        assertEquals(unitItem(a), unitItem(b));
        List<Node> na = new ArrayList<>();
        collectNums(SrContentReader.read(a).root(), na);
        assertEquals("-95.25", na.get(0).num().value());
    }

    @Test
    void validate_は書けない単位を断り_UCUM_でない単位は通す() {
        assertThrows(IllegalArgumentException.class,
                () -> service.validate(request(new Measurement("meanValue", 1.0, "a b"))));
        service.validate(request(new Measurement("meanValue", 1.0, "px")));
        service.validate(request(new Measurement("meanValue", 1.0, "HU")));
        service.validate(request(new Measurement("area", 1.0, null))); // 既定の単位
    }

    // ---- Parametric Map 側の表との突き合わせ ----

    @Test
    void 画面の校正の単位表の式は_SR_側で同じ式として書ける() throws IOException {
        Path ts = Path.of("..", "frontend", "src", "viewer", "calibratedSeriesSave.ts");
        assertTrue(Files.exists(ts), "画面側の表が見つからない: " + ts.toAbsolutePath()); // 黙ってスキップしない
        String src = Files.readString(ts);
        Matcher m = Pattern.compile("unitCode: \"([^\"]+)\"").matcher(src);
        List<String> codes = new ArrayList<>();
        while (m.find()) {
            codes.add(m.group(1));
        }
        assertEquals(6, codes.size(), "校正の種類の数が変わった。この検査を更新する: " + codes);
        for (String c : codes) {
            assertTrue(SrUnits.isUcum(c), c);
            UnitCode u = SrUnits.of(c);
            assertEquals(c, u.expression(), c); // 式を変えずに書ける
        }
        // CID 85 にある式（画面側の bw・james・bsa）は、SR 側でも標準の名前になる。
        for (String std : List.of("g/ml{SUVbw}", "g/ml{SUVlbm}", "cm2/ml{SUVbsa}")) {
            assertTrue(codes.contains(std), std);
            assertEquals(SrUnits.CID_85.get(std), SrUnits.of(std).meaning());
        }
        // 画面側は SH の 16 文字に収めるため Janmahasatian を g/ml{SUVjanma} と書く（CID 85 の式ではない）。
        // SR 側は LongCodeValue で標準の式を書けるので、標準の式を使う。
        assertTrue(codes.contains("g/ml{SUVjanma}"));
        assertTrue(SrUnits.CID_85.containsKey("g/ml{SUVlbm(Janma)}"));
    }
}
