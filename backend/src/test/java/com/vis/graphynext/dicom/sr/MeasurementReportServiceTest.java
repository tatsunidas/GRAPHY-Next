/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Finding;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Producer;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 計測レポート（DICOM SR）の構築を検証する。
 *
 * <p>主眼は 3 つ:
 * <ol>
 *   <li><b>計測値がそのまま入る</b>（丸めや取り違えで数字が変わらない）</li>
 *   <li><b>追跡 ID / 追跡 UID が入る</b>（時系列で同じ病変を結ぶ鍵。欠けると SR の価値が落ちる）</li>
 *   <li><b>患者・検査は元スタディから引き継ぐ</b>（別患者の SR を作らない）</li>
 * </ol>
 *
 * <p>保管庫を使わない（{@code build()} を直接呼ぶ）。保存経路は実機スパイクで確認する。
 */
class MeasurementReportServiceTest {

    private final MeasurementReportService service = new MeasurementReportService(null);

    private Attributes build(Attributes tmpl, MeasurementReportRequest req, LocalDateTime now) {
        return service.build(tmpl, req, now, SrTestRefs.singleFrameCt(req));
    }
    private static final LocalDateTime NOW = LocalDateTime.of(2026, 8, 2, 10, 30, 0);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "PAT-1");
        t.setString(Tag.PatientName, VR.PN, "Phantom^PartialResponse");
        t.setString(Tag.PatientBirthDate, VR.DA, "19700101");
        t.setString(Tag.PatientSex, VR.CS, "O");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        t.setString(Tag.StudyDate, VR.DA, "20260105");
        t.setString(Tag.AccessionNumber, VR.SH, "ACC-1");
        t.setString(Tag.StudyDescription, VR.LO, "RECIST phantom");
        t.setString(Tag.Modality, VR.CS, "CT");
        t.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4.5");
        return t;
    }

    private static MeasurementReportRequest request(List<MeasurementGroup> groups, List<Finding> findings) {
        return new MeasurementReportRequest(
                "1.2.3.4",
                "RECIST 1.1",
                "RECIST 1.1 measurement report",
                "Kobayashi^Tatsuaki",
                groups,
                findings,
                new Producer("lesion-evanesco", "Lesion Evanesco (RECIST 1.1)", "0.1.0"));
    }

    private static MeasurementGroup group(String trackingId, double longMm, Double shortMm) {
        return new MeasurementGroup(
                trackingId,
                null,
                "Target lesion",
                "1.2.3.4.9",
                "1.2.3.4.9.1",
                shortMm == null
                        ? List.of(new Measurement("longAxis", longMm, "mm"))
                        : List.of(new Measurement("longAxis", longMm, "mm"),
                                new Measurement("shortAxis", shortMm, "mm")));
    }

    /** 内容ツリーを深さ優先でたどり、概念名コードが一致する項目を集める。 */
    private static void collect(Attributes item, String codeValue, List<Attributes> out) {
        Sequence content = item.getSequence(Tag.ContentSequence);
        if (content == null) {
            return;
        }
        for (Attributes child : content) {
            Attributes name = child.getNestedDataset(Tag.ConceptNameCodeSequence);
            if (name != null && codeValue.equals(name.getString(Tag.CodeValue))) {
                out.add(child);
            }
            collect(child, codeValue, out);
        }
    }

    private static List<Attributes> find(Attributes root, String codeValue) {
        List<Attributes> out = new java.util.ArrayList<>();
        collect(root, codeValue, out);
        return out;
    }

    @Test
    void 患者と検査は元スタディから引き継ぐ() {
        Attributes sr = build(template(), request(List.of(group("1", 76.0, null)), null), NOW);
        assertEquals("PAT-1", sr.getString(Tag.PatientID));
        assertEquals("Phantom^PartialResponse", sr.getString(Tag.PatientName));
        assertEquals("1.2.3.4", sr.getString(Tag.StudyInstanceUID));
        assertEquals("ACC-1", sr.getString(Tag.AccessionNumber));
        // シリーズとインスタンスは新規採番。
        assertNotNull(sr.getString(Tag.SeriesInstanceUID));
        assertNotNull(sr.getString(Tag.SOPInstanceUID));
        assertFalse("1.2.3.4".equals(sr.getString(Tag.SeriesInstanceUID)));
    }

    @Test
    void SR文書としての基本属性が入る() {
        Attributes sr = build(template(), request(List.of(group("1", 76.0, null)), null), NOW);
        assertEquals("SR", sr.getString(Tag.Modality));
        assertEquals(UID.ComprehensiveSRStorage, sr.getString(Tag.SOPClassUID));
        assertEquals("CONTAINER", sr.getString(Tag.ValueType));
        assertEquals("COMPLETE", sr.getString(Tag.CompletionFlag));
        // **アプリが勝手に「検証済み」にしない**（読影医の確認行為を騙らない）。
        assertEquals("UNVERIFIED", sr.getString(Tag.VerificationFlag));
        assertEquals("20260802", sr.getString(Tag.ContentDate));
        assertEquals("103000", sr.getString(Tag.ContentTime));
        Attributes rootName = sr.getNestedDataset(Tag.ConceptNameCodeSequence);
        assertEquals("126000", rootName.getString(Tag.CodeValue));
    }

    @Test
    void 計測値がそのまま入る() {
        Attributes sr = build(template(), request(List.of(group("1", 76.05, 24.5)), null), NOW);
        List<Attributes> longAxis = find(sr, "G-A185");
        List<Attributes> shortAxis = find(sr, "G-A186");
        assertEquals(1, longAxis.size());
        assertEquals(1, shortAxis.size());
        assertEquals("NUM", longAxis.get(0).getString(Tag.ValueType));
        Attributes measured = longAxis.get(0).getNestedDataset(Tag.MeasuredValueSequence);
        assertEquals("76.05", measured.getString(Tag.NumericValue));
        Attributes unit = measured.getNestedDataset(Tag.MeasurementUnitsCodeSequence);
        assertEquals("mm", unit.getString(Tag.CodeValue));
        assertEquals("UCUM", unit.getString(Tag.CodingSchemeDesignator));
        assertEquals("24.50",
                shortAxis.get(0).getNestedDataset(Tag.MeasuredValueSequence).getString(Tag.NumericValue));
    }

    @Test
    void 追跡IDと追跡UIDが入る() {
        Attributes sr = build(template(), request(List.of(group("3", 30.0, null)), null), NOW);
        List<Attributes> ids = find(sr, "112039");
        assertEquals(1, ids.size());
        assertEquals("3", ids.get(0).getString(Tag.TextValue));
        List<Attributes> uids = find(sr, "112040");
        assertEquals(1, uids.size());
        assertEquals("UIDREF", uids.get(0).getString(Tag.ValueType));
        // 省略時は本体が採番する（空のまま出さない）。
        assertNotNull(uids.get(0).getString(Tag.UID));
        assertFalse(uids.get(0).getString(Tag.UID).isBlank());
    }

    @Test
    void 追跡UIDを指定すればその値を使う() {
        MeasurementGroup g = new MeasurementGroup("1", "9.9.9.9", "Target lesion", "1.2.3.4.9", "1.2.3.4.9.1",
                List.of(new Measurement("longAxis", 10.0, "mm")));
        Attributes sr = build(template(), request(List.of(g), null), NOW);
        assertEquals("9.9.9.9", find(sr, "112040").get(0).getString(Tag.UID));
    }

    @Test
    void 病変ごとに計測グループができる() {
        Attributes sr = build(template(),
                request(List.of(group("1", 76.0, null), group("2", 30.0, null)), null), NOW);
        assertEquals(2, find(sr, "125007").size());
        assertEquals(2, find(sr, "112039").size());
    }

    @Test
    void 計測した画像への参照が入る() {
        Attributes sr = build(template(), request(List.of(group("1", 76.0, null)), null), NOW);
        // 計測グループ内の Source of Measurement。
        List<Attributes> src = find(sr, "121112");
        assertEquals(1, src.size());
        assertEquals("IMAGE", src.get(0).getString(Tag.ValueType));
        assertEquals("1.2.3.4.9.1",
                src.get(0).getNestedDataset(Tag.ReferencedSOPSequence).getString(Tag.ReferencedSOPInstanceUID));

        // 画像ライブラリ。
        assertEquals(1, find(sr, "111028").size());

        // 証跡（SR だけを受け取った側が元画像へ辿れる）。
        Attributes evid = sr.getNestedDataset(Tag.CurrentRequestedProcedureEvidenceSequence);
        assertNotNull(evid);
        assertEquals("1.2.3.4", evid.getString(Tag.StudyInstanceUID));
        Attributes series = evid.getNestedDataset(Tag.ReferencedSeriesSequence);
        assertEquals("1.2.3.4.9", series.getString(Tag.SeriesInstanceUID));
    }

    @Test
    void 同じ画像を参照する病変が複数あっても画像ライブラリは重複しない() {
        Attributes sr = build(template(),
                request(List.of(group("1", 76.0, null), group("2", 30.0, null)), null), NOW);
        Attributes lib = find(sr, "111028").get(0);
        Attributes libGroup = lib.getSequence(Tag.ContentSequence).get(0);
        assertEquals(1, libGroup.getSequence(Tag.ContentSequence).size());
    }

    @Test
    void 所見テキストが入る() {
        Attributes sr = build(template(), request(
                List.of(group("1", 76.0, null)),
                List.of(new Finding("Best overall response", "PR"), new Finding("Baseline", "SLD 100.0 mm"))), NOW);
        List<Attributes> comments = find(sr, "121106");
        // タイトル 1 件 ＋ 所見 2 件。
        assertEquals(3, comments.size());
        assertTrue(comments.stream().anyMatch(c -> "Best overall response: PR".equals(c.getString(Tag.TextValue))));
    }

    @Test
    void 空の所見は落とす() {
        Attributes sr = build(template(), request(
                List.of(group("1", 76.0, null)),
                List.of(new Finding("x", "  "), new Finding("y", "ok"))), NOW);
        assertEquals(1, find(sr, "121106").stream()
                .filter(c -> c.getString(Tag.TextValue).startsWith("y")).count());
    }

    @Test
    void 出所がプラグインなら接頭辞と機器情報が入る() {
        Attributes sr = build(template(), request(List.of(group("1", 76.0, null)), null), NOW);
        assertTrue(sr.getString(Tag.SeriesDescription).startsWith("[Plugin] "));
        Attributes eq = sr.getNestedDataset(Tag.ContributingEquipmentSequence);
        assertNotNull(eq);
        assertEquals("Lesion Evanesco (RECIST 1.1)", eq.getString(Tag.ManufacturerModelName));
        assertEquals("0.1.0", eq.getString(Tag.SoftwareVersions));
    }

    @Test
    void 出所が無ければ接頭辞を付けない() {
        MeasurementReportRequest req = new MeasurementReportRequest(
                "1.2.3.4", "Manual", null, null, List.of(group("1", 10.0, null)), null, null);
        Attributes sr = build(template(), req, NOW);
        assertEquals("Manual", sr.getString(Tag.SeriesDescription));
        assertNull(sr.getNestedDataset(Tag.ContributingEquipmentSequence));
    }

    @Test
    void 観測者名は任意() {
        MeasurementReportRequest req = new MeasurementReportRequest(
                "1.2.3.4", null, null, "  ", List.of(group("1", 10.0, null)), null, null);
        Attributes sr = build(template(), req, NOW);
        assertTrue(find(sr, "121008").isEmpty());
    }

    @Test
    void 数値の書式はDSに収まる() {
        // 1 以上は小数第 2 位まで（末尾の 0 も残す）。
        assertEquals("76.00", MeasurementReportService.trimNumber(76.0));
        assertEquals("76.05", MeasurementReportService.trimNumber(76.05));
        assertEquals("-95.25", MeasurementReportService.trimNumber(-95.25));
        assertEquals("1.00", MeasurementReportService.trimNumber(1.0));
        assertEquals("0.00", MeasurementReportService.trimNumber(0));
        assertEquals("0.00", MeasurementReportService.trimNumber(-0.0));
        // 1 未満は有効数字 3 桁の指数表記。
        assertEquals("1.23E-4", MeasurementReportService.trimNumber(0.000123456789));
        assertEquals("5.30E-1", MeasurementReportService.trimNumber(0.53));
        assertEquals("-5.30E-1", MeasurementReportService.trimNumber(-0.53));
        assertEquals("1.23E-12", MeasurementReportService.trimNumber(1.23e-12));
        assertEquals("1.00E0", MeasurementReportService.trimNumber(0.9996));
        // 100 万以上も指数表記。境目は丸めた後の値で見る（"1000000.00" と書かない）。
        assertEquals("999999.00", MeasurementReportService.trimNumber(999999.0));
        assertEquals("-999999.99", MeasurementReportService.trimNumber(-999999.99));
        assertEquals("1.00E6", MeasurementReportService.trimNumber(1_000_000.0));
        assertEquals("1.00E6", MeasurementReportService.trimNumber(999999.996));
        assertEquals("-1.23E7", MeasurementReportService.trimNumber(-12_345_678.0));
        assertEquals("4.39E11", MeasurementReportService.trimNumber(4.393e11));
        // DS は 16 文字まで。どれだけ大きくても収まる。
        assertEquals("1.00E15", MeasurementReportService.trimNumber(1e15));
        assertEquals("-1.23E-300", MeasurementReportService.trimNumber(-1.2345e-300));
        assertTrue(MeasurementReportService.trimNumber(-Double.MAX_VALUE).length() <= 16);
    }

    @Test
    void 数値の書式は既定のロケールに依存しない() {
        java.util.Locale before = java.util.Locale.getDefault();
        java.util.Locale.setDefault(java.util.Locale.GERMANY);
        try {
            assertEquals("76.05", MeasurementReportService.trimNumber(76.05));
            assertEquals("5.30E-1", MeasurementReportService.trimNumber(0.53));
        } finally {
            java.util.Locale.setDefault(before);
        }
    }

    @Test
    void 未知の計測種別は拒否する() {
        MeasurementGroup g = new MeasurementGroup("1", null, null, "s", "i",
                List.of(new Measurement("perfusion", 10.0, "ml/min")));
        // **黙って落とさない**。落とすと「入れたはずの計測が無い SR」ができる。
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> service.create(request(List.of(g), null)));
        assertTrue(e.getMessage().contains("perfusion"));
        // 何なら受け付けるかも一緒に返す（呼び出し側が総当たりしなくて済む）。
        assertTrue(e.getMessage().contains("absorbedDose"));
    }

    // ------------------------------------------------------------------
    // H16: 数値計測の種別を広げる（吸収線量・TIA・有効半減期・体積・質量・BED/EQD2）
    // ------------------------------------------------------------------

    @Test
    void 線量系の計測が単位付きで入る() {
        MeasurementGroup g = new MeasurementGroup("liver", null, "Organ at risk", "1.2.3.4.9", "1.2.3.4.9.1",
                List.of(new Measurement("absorbedDose", 1.3215, null),
                        new Measurement("timeIntegratedActivity", 4.393e11, null),
                        new Measurement("effectiveHalfLife", 60.0, null),
                        new Measurement("volume", 6.822, null),
                        new Measurement("mass", 7.11, null)));
        Attributes sr = build(template(), request(List.of(g), null), NOW);

        Attributes dose = find(sr, "ABSORBED_DOSE").get(0);
        assertEquals("NUM", dose.getString(Tag.ValueType));
        Attributes measured = dose.getNestedDataset(Tag.MeasuredValueSequence);
        assertEquals("1.32", measured.getString(Tag.NumericValue));
        // 丸める前の値は FD に残る。
        assertEquals(1.3215, measured.getDouble(Tag.FloatingPointValue, Double.NaN));
        // 単位を省略したら種別ごとの既定（UCUM）が入る。**換算はしない**。
        assertEquals("Gy", measured.getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));

        assertEquals("Bq.s", find(sr, "TIA").get(0).getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
        assertEquals("h", find(sr, "T_EFF").get(0).getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
        assertEquals("mL", find(sr, "VOLUME").get(0).getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
        assertEquals("g", find(sr, "MASS").get(0).getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
    }

    @Test
    void 確認できない概念は私用スキームで書く() {
        MeasurementGroup g = new MeasurementGroup("liver", null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                List.of(new Measurement("absorbedDose", 1.0, null)));
        Attributes sr = build(template(), request(List.of(g), null), NOW);

        // 🔴 標準コードを確認できていないものに「それらしい標準コード」を書かない。
        //    私用と分かる designator で書き、スキームの素性も併記する。
        Attributes name = find(sr, "ABSORBED_DOSE").get(0).getNestedDataset(Tag.ConceptNameCodeSequence);
        assertEquals("99GRAPHY", name.getString(Tag.CodingSchemeDesignator));
        assertEquals("Absorbed Dose", name.getString(Tag.CodeMeaning));

        Attributes scheme = sr.getNestedDataset(Tag.CodingSchemeIdentificationSequence);
        assertNotNull(scheme, "私用スキームを使ったら素性を書く");
        assertEquals("99GRAPHY", scheme.getString(Tag.CodingSchemeDesignator));
        assertTrue(scheme.getString(Tag.CodingSchemeUID).startsWith("2.25."));
    }

    @Test
    void 標準コードだけならスキームの素性は書かない() {
        Attributes sr = build(template(), request(List.of(group("1", 76.0, 24.0)), null), NOW);
        assertNull(sr.getNestedDataset(Tag.CodingSchemeIdentificationSequence));
    }

    @Test
    void 単位を明示したらそれを使う() {
        MeasurementGroup g = new MeasurementGroup("liver", null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                List.of(new Measurement("volume", 6.822, "cm3")));
        Attributes sr = build(template(), request(List.of(g), null), NOW);
        assertEquals("cm3", find(sr, "VOLUME").get(0).getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
    }

    // ------------------------------------------------------------------
    // H66: 定量（面積・平均値・標準偏差）。fw/ct-quant-design.md §6
    // ------------------------------------------------------------------

    @Test
    void 面積と平均CT値が入り平均は負も受け付ける() {
        MeasurementGroup g = new MeasurementGroup("subcutaneous fat", null, null, "1.2.3.4.9", "1.2.3.4.9.1",
                List.of(new Measurement("area", 12.5, null),
                        new Measurement("meanValue", -95.25, "[hnsf'U]"),
                        new Measurement("stdDev", 18.0, "[hnsf'U]")));
        Attributes sr = build(template(), request(List.of(g), null), NOW);

        Attributes area = find(sr, "42798000") /* SCT Area */.get(0).getNestedDataset(Tag.MeasuredValueSequence);
        assertEquals("12.50", area.getString(Tag.NumericValue));
        assertEquals("cm2", area.getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
        Attributes mean = find(sr, "373098007") /* SCT Mean */.get(0).getNestedDataset(Tag.MeasuredValueSequence);
        assertEquals("-95.25", mean.getString(Tag.NumericValue));
        assertEquals("[hnsf'U]", mean.getNestedDataset(Tag.MeasurementUnitsCodeSequence).getString(Tag.CodeValue));
        // 標準コード（SCT 386136009 Standard Deviation。PS3.16 CID 7464）。私用スキームではない。
        assertEquals("SCT", find(sr, "386136009").get(0).getNestedDataset(Tag.ConceptNameCodeSequence)
                .getString(Tag.CodingSchemeDesignator));
    }

    @Test
    void 平均値と標準偏差は単位が無ければ拒否する() {
        for (String type : List.of("meanValue", "stdDev")) {
            MeasurementGroup g = new MeasurementGroup("liver", null, null, "s", "i",
                    List.of(new Measurement(type, 50.0, null)));
            IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                    () -> service.create(request(List.of(g), null)));
            assertTrue(e.getMessage().contains(type), e.getMessage());
        }
    }

    @Test
    void 負を許すのは平均値だけ() {
        for (String type : List.of("area", "stdDev", "volume")) {
            MeasurementGroup g = new MeasurementGroup("liver", null, null, "s", "i",
                    List.of(new Measurement(type, -1.0, "[hnsf'U]")));
            assertThrows(IllegalArgumentException.class, () -> service.create(request(List.of(g), null)), type);
        }
    }

    @Test
    void 中身が無い要求は拒否する() {
        assertThrows(IllegalArgumentException.class,
                () -> service.create(request(List.of(), List.of())));
        assertThrows(IllegalArgumentException.class,
                () -> service.create(new MeasurementReportRequest(null, null, null, null,
                        List.of(group("1", 10.0, null)), null, null)));
    }

    @Test
    void 追跡IDが無いグループは拒否する() {
        MeasurementGroup g = new MeasurementGroup("  ", null, null, "s", "i",
                List.of(new Measurement("longAxis", 10.0, "mm")));
        assertThrows(IllegalArgumentException.class, () -> service.create(request(List.of(g), null)));
    }

    @Test
    void 計測が空のグループは拒否する() {
        MeasurementGroup g = new MeasurementGroup("1", null, null, "s", "i", List.of());
        assertThrows(IllegalArgumentException.class, () -> service.create(request(List.of(g), null)));
    }

    @Test
    void 負の計測値は拒否する() {
        MeasurementGroup g = new MeasurementGroup("1", null, null, "s", "i",
                List.of(new Measurement("longAxis", -1.0, "mm")));
        assertThrows(IllegalArgumentException.class, () -> service.create(request(List.of(g), null)));
    }

    // ---- 汎用の種別（割合・比・スコア・周囲長・径・距離・角度）と量の名前 ----

    private static MeasurementReportRequest requestOf(Measurement... ms) {
        MeasurementGroup g = new MeasurementGroup("g1", null, "Quantity", "1.2.3.4.9", "1.2.3.4.9.1", List.of(ms));
        return request(List.of(g), null);
    }

    /** 計測値 NUM を概念コードで探し、(コード, 単位, 値) を返す。 */
    private static Attributes numOf(Attributes sr, String codeValue) {
        List<Attributes> found = find(sr, codeValue);
        assertEquals(1, found.size(), "NUM が 1 件: " + codeValue);
        return found.get(0);
    }

    private static String unitOf(Attributes num) {
        return num.getSequence(Tag.MeasuredValueSequence).get(0)
                .getSequence(Tag.MeasurementUnitsCodeSequence).get(0).getString(Tag.CodeValue);
    }

    private static String valueOf(Attributes num) {
        return num.getSequence(Tag.MeasuredValueSequence).get(0).getString(Tag.NumericValue);
    }

    @Test
    void 割合は私用コードと単位と量の名前が読み戻せる() {
        Attributes sr = build(template(),
                requestOf(new Measurement("percent", 55.2, null, "Ejection fraction")), NOW);
        Attributes num = numOf(sr, "PERCENT");
        assertEquals("99GRAPHY", num.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodingSchemeDesignator));
        assertEquals("%", unitOf(num));
        assertEquals("55.20", valueOf(num));
        // 量の名前は同じ NUM の修飾（HAS CONCEPT MOD、TEXT）
        Attributes mod = num.getSequence(Tag.ContentSequence).get(0);
        assertEquals("HAS CONCEPT MOD", mod.getString(Tag.RelationshipType));
        assertEquals("TEXT", mod.getString(Tag.ValueType));
        assertEquals("QUANTITY_NAME", mod.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodeValue));
        assertEquals("Ejection fraction", mod.getString(Tag.TextValue));
        // 私用コードを使ったので、スキームの素性が 1 件入る
        assertEquals(1, sr.getSequence(Tag.CodingSchemeIdentificationSequence).size());
    }

    @Test
    void 比とスコアと長さ系と角度は既定の単位で読み戻せる() {
        Attributes sr = build(template(), requestOf(
                new Measurement("ratio", 0.92, null, "Min diameter / sheath OD"),
                new Measurement("score", 4.0, null, "PI-RADS"),
                new Measurement("perimeter", 76.4, null, null),
                new Measurement("diameter", 24.1, null, null),
                new Measurement("distance", -3.5, null, null),
                new Measurement("angle", 42.0, null, null)), NOW);
        assertEquals("1", unitOf(numOf(sr, "RATIO")));
        assertEquals("{score}", unitOf(numOf(sr, "SCORE")));
        assertEquals("mm", unitOf(numOf(sr, "131191004")) /* SCT Perimeter */);
        assertEquals("mm", unitOf(numOf(sr, "81827009")) /* SCT Diameter */);
        assertEquals("mm", unitOf(numOf(sr, "DISTANCE")));
        assertEquals("-3.50", valueOf(numOf(sr, "DISTANCE")));
        assertEquals("deg", unitOf(numOf(sr, "ANGLE")));
        assertEquals("42.00", valueOf(numOf(sr, "ANGLE")));
        // 名前を付けなかった長さ系には修飾が付かない
        assertNull(numOf(sr, "131191004").getSequence(Tag.ContentSequence));
    }

    @Test
    void 呼び出し側が単位を明示したらそれを優先する() {
        Attributes sr = build(template(),
                requestOf(new Measurement("percent", 1.0, "{fraction}", "Fraction")), NOW);
        assertEquals("{fraction}", unitOf(numOf(sr, "PERCENT")));
    }

    @Test
    void 量の名前が必須の種別で名前が無ければ拒否する() {
        for (String type : List.of("percent", "ratio", "score")) {
            for (String name : new String[] {null, "", "   "}) {
                assertThrows(IllegalArgumentException.class,
                        () -> service.validate(requestOf(new Measurement(type, 1.0, null, name))),
                        type + " name=" + name);
            }
        }
    }

    @Test
    void 名前が任意の種別は名前が無くても受ける() {
        for (String type : List.of("perimeter", "diameter", "distance", "angle")) {
            service.validate(requestOf(new Measurement(type, 1.0, null, null)));
        }
    }

    @Test
    void 負値は割合と距離だけ受け付ける() {
        service.validate(requestOf(new Measurement("percent", -4.0, null, "Change")));
        service.validate(requestOf(new Measurement("distance", -4.0, null, null)));
        for (String type : List.of("ratio", "score")) {
            assertThrows(IllegalArgumentException.class,
                    () -> service.validate(requestOf(new Measurement(type, -1.0, null, "x"))), type);
        }
        for (String type : List.of("perimeter", "diameter", "angle")) {
            assertThrows(IllegalArgumentException.class,
                    () -> service.validate(requestOf(new Measurement(type, -1.0, null, null))), type);
        }
    }

    @Test
    void 未知の種別は拒否し_対応一覧に新しい種別が出る() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> service.validate(requestOf(new Measurement("ejectionFraction", 55.0, "%", "EF"))));
        assertTrue(e.getMessage().contains("percent") && e.getMessage().contains("angle"), e.getMessage());
    }

    @Test
    void JSONのnameは任意で_無い要求も読める() throws Exception {
        com.fasterxml.jackson.databind.ObjectMapper om = new com.fasterxml.jackson.databind.ObjectMapper();
        Measurement withName = om.readValue("{\"type\":\"percent\",\"value\":55.2,\"unit\":null,\"name\":\"EF\"}", Measurement.class);
        assertEquals("EF", withName.name());
        assertNull(withName.unit());
        Measurement legacy = om.readValue("{\"type\":\"longAxis\",\"value\":10.0,\"unit\":\"mm\"}", Measurement.class);
        assertNull(legacy.name());
        assertEquals("mm", legacy.unit());
    }

    @Test
    void recordsTheAlgorithmOnEachMeasurement() {
        var ai = new com.vis.graphynext.dicom.AiAlgorithm("AUTOMATIC", "lesion-net", "4.2", null, null);
        MeasurementReportRequest plain = request(List.of(group("1", 76.0, null)), null);
        MeasurementReportRequest req = new MeasurementReportRequest(plain.studyInstanceUid(), plain.seriesDescription(),
                plain.documentTitle(), plain.observerName(), plain.groups(), plain.findings(),
                new Producer("p", "P", "1", ai));
        java.util.List<String> texts = new java.util.ArrayList<>();
        collectTexts(build(template(), req, NOW), texts);
        assertEquals(1, texts.stream().filter("lesion-net"::equals).count());
        assertEquals(1, texts.stream().filter("4.2"::equals).count());
        java.util.List<String> without = new java.util.ArrayList<>();
        collectTexts(build(template(), plain, NOW), without);
        assertEquals(0, without.stream().filter("lesion-net"::equals).count());
    }

    private static void collectTexts(Attributes node, java.util.List<String> out) {
        String t = node.getString(Tag.TextValue);
        if (t != null) {
            out.add(t);
        }
        var children = node.getSequence(Tag.ContentSequence);
        if (children != null) {
            children.forEach(c -> collectTexts(c, out));
        }
    }
}
