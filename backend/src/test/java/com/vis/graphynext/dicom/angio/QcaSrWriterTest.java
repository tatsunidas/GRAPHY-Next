/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.angio;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * QCA 結果の SR 書き出し（{@code fw/angio-design.md} §14.2 / A10）。
 *
 * <p>方針の要は「**確認できていない標準コードを当てずっぽうで書かない**」こと。
 * private scheme なら他システムは「知らないコード」として扱うが、間違った標準コードを書くと
 * **別の意味として解釈される**。
 */
class QcaSrWriterTest {

    private static Attributes template() {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.12.1");
        ds.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        ds.setString(Tag.PatientID, VR.LO, "P001");
        return ds;
    }

    private static QcaSrRequest req(String unit) {
        return req(unit, null);
    }

    private static QcaSrRequest req(String unit, String manualCorrection) {
        return req(unit, manualCorrection, null);
    }

    private static QcaSrRequest req(String unit, String manualCorrection, String diameterMethod) {
        return new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", 12, unit,
                "カテーテル 6Fr / 0.208 mm/px", "LAD proximal", manualCorrection, diameterMethod,
                1.47, 3.00, 51.0, 76.0, 6.2, null, null);
    }

    private static Attributes measurementGroup(Attributes ds) {
        for (Attributes item : ds.getSequence(Tag.ContentSequence)) {
            if ("CONTAINER".equals(item.getString(Tag.ValueType))) {
                return item;
            }
        }
        return null;
    }

    private static Attributes findByCode(Attributes group, String codeValue) {
        for (Attributes item : group.getSequence(Tag.ContentSequence)) {
            Attributes concept = item.getNestedDataset(Tag.ConceptNameCodeSequence);
            if (concept != null && codeValue.equals(concept.getString(Tag.CodeValue))) {
                return item;
            }
        }
        return null;
    }

    private static double numOf(Attributes item) {
        return item.getNestedDataset(Tag.MeasuredValueSequence).getDouble(Tag.NumericValue, Double.NaN);
    }

    private static Attributes unitOf(Attributes item) {
        return item.getNestedDataset(Tag.MeasuredValueSequence)
                .getNestedDataset(Tag.MeasurementUnitsCodeSequence);
    }

    @Test
    void writesComprehensiveSr() {
        var r = QcaSrWriter.build(template(), req("mm"));
        com.vis.graphynext.dicom.EquipmentIdentityAssert.assertOwn(r.dataset());
        assertEquals(UID.ComprehensiveSRStorage, r.dataset().getString(Tag.SOPClassUID));
        assertEquals("SR", r.dataset().getString(Tag.Modality));
        assertEquals("P001", r.dataset().getString(Tag.PatientID));
        assertEquals("COMPLETE", r.dataset().getString(Tag.CompletionFlag));
    }

    @Test
    void referencesTheAnalyzedFrame() {
        // どのフレームを測ったかが残らないと再現できない。
        var r = QcaSrWriter.build(template(), req("mm"));
        Attributes img = null;
        for (Attributes item : r.dataset().getSequence(Tag.ContentSequence)) {
            if ("IMAGE".equals(item.getString(Tag.ValueType))) {
                img = item;
            }
        }
        assertNotNull(img);
        Attributes ref = img.getNestedDataset(Tag.ReferencedSOPSequence);
        assertEquals("1.2.3.10", ref.getString(Tag.ReferencedSOPInstanceUID));
        assertEquals(12, ref.getInt(Tag.ReferencedFrameNumber, -1));
    }

    @Test
    void writesAllMeasurementsWithUcumUnits() {
        var r = QcaSrWriter.build(template(), req("mm"));
        Attributes g = measurementGroup(r.dataset());
        assertNotNull(g);
        assertEquals(1.47, numOf(findByCode(g, "MLD")), 1e-9);
        assertEquals(3.0, numOf(findByCode(g, "RVD")), 1e-9);
        assertEquals(51.0, numOf(findByCode(g, "PCTDS")), 1e-9);
        assertEquals(76.0, numOf(findByCode(g, "PCTAS")), 1e-9);
        assertEquals(6.2, numOf(findByCode(g, "LESLEN")), 1e-9);
        assertEquals("mm", unitOf(findByCode(g, "MLD")).getString(Tag.CodeValue));
        assertEquals("UCUM", unitOf(findByCode(g, "MLD")).getString(Tag.CodingSchemeDesignator));
        assertEquals("%", unitOf(findByCode(g, "PCTDS")).getString(Tag.CodeValue));
    }

    @Test
    void usesPrivateSchemeForUnverifiedConcepts() {
        // 標準コードが確認できていない概念は private scheme で書く（別の意味に解釈されないように）。
        var r = QcaSrWriter.build(template(), req("mm"));
        Attributes g = measurementGroup(r.dataset());
        Attributes concept = findByCode(g, "MLD").getNestedDataset(Tag.ConceptNameCodeSequence);
        assertEquals("99GRAPHYNEXT", concept.getString(Tag.CodingSchemeDesignator));
        assertEquals("Minimum Lumen Diameter", concept.getString(Tag.CodeMeaning));
    }

    @Test
    void uncalibratedAnalysisDoesNotClaimMillimetres() {
        // ★ 未校正（px）の結果を UCUM の mm として書くと、他システムは mm として読む。
        var r = QcaSrWriter.build(template(), req("px"));
        Attributes g = measurementGroup(r.dataset());
        Attributes unit = unitOf(findByCode(g, "MLD"));
        assertEquals("px", unit.getString(Tag.CodeValue));
        assertEquals("99GRAPHYNEXT", unit.getString(Tag.CodingSchemeDesignator));
        // 方法の注記にも未校正であることを残す。
        String method = findByCode(g, "METHOD").getString(Tag.TextValue);
        assertTrue(method.contains("NOT SPATIALLY CALIBRATED"));
    }

    @Test
    void keepsCalibrationProvenanceAndCaveats() {
        var r = QcaSrWriter.build(template(), req("mm"));
        Attributes g = measurementGroup(r.dataset());
        // 数値だけ残して出自を落とさない。
        assertEquals("カテーテル 6Fr / 0.208 mm/px", findByCode(g, "CALIB").getString(Tag.TextValue));
        assertEquals("LAD proximal", findByCode(g, "VESSEL").getString(Tag.TextValue));
        String method = findByCode(g, "METHOD").getString(Tag.TextValue);
        assertTrue(method.contains("research use only"));
        assertTrue(method.contains("circular cross-section"));
    }

    /**
     * 手修正の有無は<b>常に</b>書く（設計 §8.6）。
     *
     * <p>「手修正の項目が無い」を「全自動だった」と読むことはできない — 項目を書かない実装と
     * 区別が付かないため。全自動なら明示的に "None" と書く。
     */
    @Test
    void alwaysRecordsWhetherTheResultWasHandEdited() {
        Attributes autoRun = measurementGroup(QcaSrWriter.build(template(), req("mm")).dataset());
        assertEquals("None (fully automatic)", findByCode(autoRun, "MANUAL").getString(Tag.TextValue));

        Attributes edited = measurementGroup(
                QcaSrWriter.build(template(), req("mm", "waypoints=2; edges=5; reference=segments")).dataset());
        assertEquals("waypoints=2; edges=5; reference=segments",
                findByCode(edited, "MANUAL").getString(Tag.TextValue));
    }

    @Test
    void worksWithoutTemplate() {
        // 参照インスタンスのヘッダが読めなくても落ちない（保存自体は成立させる）。
        var r = QcaSrWriter.build(null, req("mm"));
        assertNotNull(r.dataset().getString(Tag.SOPInstanceUID));
        Sequence content = r.dataset().getSequence(Tag.ContentSequence);
        assertNotNull(content);
    }

    @Test
    void 径の測り方を必ず残す() throws Exception {
        // 🚨 半値法と密度計測では絶対値が 10% 以上違う。書かないと、あとから他社の
        //    QCA と比べたときに差の原因が分からなくなる（設計 §16.5）。
        Attributes halfMaxRun = measurementGroup(QcaSrWriter.build(template(), req("mm")).dataset());
        String halfMax = findByCode(halfMaxRun, "DIAMMETHOD").getString(Tag.TextValue);
        assertTrue(halfMax.contains("Half-maximum"), halfMax);

        Attributes densRun = measurementGroup(
                QcaSrWriter.build(template(), req("mm", null, "densitometric")).dataset());
        String dens = findByCode(densRun, "DIAMMETHOD").getString(Tag.TextValue);
        assertTrue(dens.contains("Densitometric"), dens);
        // 輪郭が別方式であることまで書く（画面と数値の食い違いを説明できるように）。
        assertTrue(dens.contains("half-maximum"), dens);
    }

    // ───────────────── 病変の一覧（QCALESIONS） ─────────────────
    // 手組みの管: 参照径 4.000 mm、0.2 mm/px。病変 ① 行 41〜79（最狭窄 行 60・主病変）、② 行 121〜159（最狭窄 行 140）。
    // SCOORD の画素 index は列（病変は横に走る）。値は手計算で、writer が読み戻せることだけを見る。

    private static final String MANUAL_JA = "病変の範囲の手修正";

    private static QcaLesion.Mark mark(double pos, double col) {
        return new QcaLesion.Mark(pos, col, 45);
    }

    private static QcaLesion lesion1() {
        return new QcaLesion(1, true, "significant", "Automatic", false, "mm",
                2.0, 4.0, 50.0, 75.0, 7.6, mark(8.2, 41), mark(15.8, 79), mark(12.0, 60), null, null);
    }

    private static QcaLesion lesion2() {
        return new QcaLesion(2, false, "reference", "Automatic", false, "mm",
                2.8, 4.0, 30.0, 51.0, 7.6, mark(24.2, 121), mark(31.8, 159), mark(28.0, 140), null, null);
    }

    private static QcaSrRequest reqWith(List<QcaLesion> lesions) {
        return new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", 12, "mm",
                "カテーテル 6Fr / 0.2 mm/px", "LAD", null, null,
                2.0, 4.0, 50.0, 75.0, 7.6, lesions,
                new QcaSrRequest.LesionDetection(0.5, 0.3, 3, 1.0, 0));
    }

    /** 書き出して読み戻す（メモリ上の木ではなくバイト列を通す）。 */
    private static Attributes roundTrip(Attributes ds) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (DicomOutputStream dos = new DicomOutputStream(bos, UID.ExplicitVRLittleEndian)) {
            dos.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
        }
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(bos.toByteArray()))) {
            return in.readDataset();
        }
    }

    private static byte[] bytesOf(Attributes item) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (DicomOutputStream dos = new DicomOutputStream(bos, UID.ExplicitVRLittleEndian)) {
            dos.writeDataset(null, item);
        }
        return bos.toByteArray();
    }

    private static Attributes lesionList(Attributes ds) {
        Sequence root = ds.getSequence(Tag.ContentSequence);
        assertEquals(3, root.size(), "IMAGE・QCA・QCALESIONS の 3 項目");
        Attributes g = root.get(2);
        assertEquals("QCALESIONS", g.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodeValue));
        assertEquals("99GRAPHYNEXT",
                g.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodingSchemeDesignator));
        return g;
    }

    private static List<Attributes> lesionItems(Attributes list) {
        return list.getSequence(Tag.ContentSequence).stream()
                .filter(i -> "QCALESION".equals(i.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodeValue)))
                .toList();
    }

    private static String textOf(Attributes lesion, String code) {
        Attributes it = findByCode(lesion, code);
        assertNotNull(it, code);
        return it.getString(Tag.TextValue);
    }

    /** 位置の NUM の値・SCOORD・参照画像を返す {pos, col, row}。 */
    private static double[] positionOf(Attributes lesion, String code) {
        Attributes n = findByCode(lesion, code);
        assertNotNull(n, code);
        assertEquals("mm", unitOf(n).getString(Tag.CodeValue));
        Attributes sc = n.getSequence(Tag.ContentSequence).get(0);
        assertEquals("INFERRED FROM", sc.getString(Tag.RelationshipType));
        assertEquals("SCOORD", sc.getString(Tag.ValueType));
        assertEquals("POINT", sc.getString(Tag.GraphicType));
        float[] xy = sc.getFloats(Tag.GraphicData);
        assertEquals(2, xy.length);
        Attributes img = sc.getSequence(Tag.ContentSequence).get(0);
        assertEquals("SELECTED FROM", img.getString(Tag.RelationshipType));
        assertEquals("IMAGE", img.getString(Tag.ValueType));
        Attributes ref = img.getNestedDataset(Tag.ReferencedSOPSequence);
        assertEquals("1.2.3.10", ref.getString(Tag.ReferencedSOPInstanceUID));
        assertEquals(12, ref.getInt(Tag.ReferencedFrameNumber, -1));
        return new double[] {numOf(n), xy[0], xy[1]};
    }

    @Test
    void twoLesionsKeepImageAndQcaItemsByteIdentical() throws IOException {
        // 既存の 2 項目は、lesions を渡さない SR とバイト列で一致する（UID・日時はこの 2 項目に含まれない）。
        Attributes without = roundTrip(QcaSrWriter.build(template(), reqWith(null)).dataset());
        Attributes with = roundTrip(QcaSrWriter.build(template(), reqWith(List.of(lesion1(), lesion2()))).dataset());
        assertEquals(2, without.getSequence(Tag.ContentSequence).size());
        assertEquals(3, with.getSequence(Tag.ContentSequence).size());
        for (int i = 0; i < 2; i++) {
            assertArrayEquals(bytesOf(without.getSequence(Tag.ContentSequence).get(i)),
                    bytesOf(with.getSequence(Tag.ContentSequence).get(i)), "項目 " + (i + 1));
        }
        // 既存の読み方（最初の CONTAINER）で QCA の値が読める。
        Attributes g = measurementGroup(with);
        assertEquals("QCA", g.getNestedDataset(Tag.ConceptNameCodeSequence).getString(Tag.CodeValue));
        assertEquals(2.0, numOf(findByCode(g, "MLD")), 1e-9);
        assertEquals(4.0, numOf(findByCode(g, "RVD")), 1e-9);
        assertEquals(50.0, numOf(findByCode(g, "PCTDS")), 1e-9);
        assertEquals(75.0, numOf(findByCode(g, "PCTAS")), 1e-9);
        assertEquals(7.6, numOf(findByCode(g, "LESLEN")), 1e-9);
    }

    @Test
    void lesionListHoldsTwoLesionsWithHandComputedValues() throws IOException {
        Attributes ds = roundTrip(QcaSrWriter.build(template(), reqWith(List.of(lesion1(), lesion2()))).dataset());
        Attributes list = lesionList(ds);
        // 一覧は QCA の枠の外（兄弟）。QCA の枠の中に QCALESION は無い。
        assertTrue(lesionItems(measurementGroup(ds)).isEmpty());
        assertNotNull(findByCode(list, "LESDETECT"));
        assertNotNull(findByCode(list, "MANUAL"));
        List<Attributes> ls = lesionItems(list);
        assertEquals(2, ls.size());

        Attributes a = ls.get(0);
        assertEquals("1", textOf(a, "LESNO"));
        assertEquals("Yes", textOf(a, "PRIMARY"));
        assertEquals("significant", textOf(a, "SIGNIF"));
        assertEquals(2.0, numOf(findByCode(a, "MLD")), 1e-9);
        assertEquals(4.0, numOf(findByCode(a, "RVD")), 1e-9);
        assertEquals(50.0, numOf(findByCode(a, "PCTDS")), 1e-9);
        assertEquals(75.0, numOf(findByCode(a, "PCTAS")), 1e-9);
        assertEquals(7.6, numOf(findByCode(a, "LESLEN")), 1e-9);
        assertEquals("mm", unitOf(findByCode(a, "MLD")).getString(Tag.CodeValue));
        assertEquals("%", unitOf(findByCode(a, "PCTDS")).getString(Tag.CodeValue));
        // 画素 index 41・60 に 0.5 を足した値（画素の中心）。
        assertArrayEquals(new double[] {8.2, 41.5, 45.5}, positionOf(a, "PPOS"), 1e-6);
        assertArrayEquals(new double[] {15.8, 79.5, 45.5}, positionOf(a, "DPOS"), 1e-6);
        assertArrayEquals(new double[] {12.0, 60.5, 45.5}, positionOf(a, "OPOS"), 1e-6);

        Attributes b = ls.get(1);
        assertEquals("2", textOf(b, "LESNO"));
        assertEquals("No", textOf(b, "PRIMARY"));
        assertEquals("reference", textOf(b, "SIGNIF"));
        assertEquals(2.8, numOf(findByCode(b, "MLD")), 1e-9);
        assertEquals(30.0, numOf(findByCode(b, "PCTDS")), 1e-9);
        assertEquals(51.0, numOf(findByCode(b, "PCTAS")), 1e-9);
        assertEquals(7.6, numOf(findByCode(b, "LESLEN")), 1e-9);
        assertArrayEquals(new double[] {24.2, 121.5, 45.5}, positionOf(b, "PPOS"), 1e-6);
        assertArrayEquals(new double[] {31.8, 159.5, 45.5}, positionOf(b, "DPOS"), 1e-6);
        assertArrayEquals(new double[] {28.0, 140.5, 45.5}, positionOf(b, "OPOS"), 1e-6);
        assertEquals("None (fully automatic)", textOf(b, "MANUAL"));
    }

    @Test
    void userSpecifiedMinimumAndMovedRangeAreRecordedAndRoundTripInJapanese() throws IOException {
        // ② の最狭窄点を行 135 へ（MLD 2.976・%DS 25.607・%AS 44.656・位置 27.0）、② の遠位端を 159→164（病変長 8.6・32.8）。
        QcaLesion l2 = new QcaLesion(2, false, "reference", "User-modified automatic", false, "mm",
                2.976, 4.0, 25.607, 44.656, 8.6, mark(24.2, 121), mark(32.8, 164), mark(27.0, 135),
                "User-specified (segment minimum 2.800 mm at 28.0 mm)", MANUAL_JA);
        Attributes ds = roundTrip(QcaSrWriter.build(template(), reqWith(List.of(lesion1(), l2))).dataset());
        assertEquals("ISO_IR 192", ds.getString(Tag.SpecificCharacterSet));
        List<Attributes> ls = lesionItems(lesionList(ds));
        Attributes b = ls.get(1);
        assertEquals(2.976, numOf(findByCode(b, "MLD")), 1e-9);
        assertEquals(25.607, numOf(findByCode(b, "PCTDS")), 1e-9);
        assertEquals(44.656, numOf(findByCode(b, "PCTAS")), 1e-9);
        assertEquals(8.6, numOf(findByCode(b, "LESLEN")), 1e-9);
        assertArrayEquals(new double[] {27.0, 135.5, 45.5}, positionOf(b, "OPOS"), 1e-6);
        assertArrayEquals(new double[] {32.8, 164.5, 45.5}, positionOf(b, "DPOS"), 1e-6);
        assertEquals("User-specified (segment minimum 2.800 mm at 28.0 mm)", textOf(b, "OSOURCE"));
        assertEquals("User-modified automatic", textOf(b, "ORIGIN"));
        assertEquals(MANUAL_JA, textOf(b, "MANUAL"));
        // ① の枠は ② の変更に影響されない（上の 2 病変の ① と一致）。
        Attributes plain = roundTrip(QcaSrWriter.build(template(),
                reqWith(List.of(lesion1(), lesion2()))).dataset());
        assertArrayEquals(bytesOf(lesionItems(lesionList(plain)).get(0)), bytesOf(ls.get(0)));
    }

    @Test
    void japaneseManualTextSurvivesFileRoundTripWithIsoIr192() throws IOException {
        QcaLesion primary = new QcaLesion(1, true, "significant", "User-modified automatic", false, "mm",
                2.0, 4.0, 50.0, 75.0, 8.6, mark(8.2, 41), mark(17.0, 84), mark(12.0, 60), null, MANUAL_JA);
        QcaSrRequest r = new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", 12, "mm", null, null, MANUAL_JA, null,
                2.0, 4.0, 50.0, 75.0, 8.6, List.of(primary), null);
        Attributes ds = roundTrip(QcaSrWriter.build(template(), r).dataset());
        assertEquals("ISO_IR 192", ds.getString(Tag.SpecificCharacterSet));
        assertEquals(MANUAL_JA, textOf(measurementGroup(ds), "MANUAL"));
        assertEquals(MANUAL_JA, textOf(lesionItems(lesionList(ds)).get(0), "MANUAL"));
        // 主病変の端を動かすと、QCA の枠と一覧の枠の病変長がともに 8.6。
        assertEquals(8.6, numOf(findByCode(measurementGroup(ds), "LESLEN")), 1e-9);
        assertEquals(8.6, numOf(findByCode(lesionItems(lesionList(ds)).get(0), "LESLEN")), 1e-9);
    }

    @Test
    void pixelUnitLesionsUsePrivatePixelUnitNotMm() throws IOException {
        QcaLesion l = new QcaLesion(1, true, "significant", "Automatic", false, "px",
                10.0, 20.0, 50.0, 75.0, 38.0, mark(41, 41), mark(79, 79), mark(60, 60), null, null);
        QcaSrRequest r = new QcaSrRequest("1.2.3", "1.2.3.9", "1.2.3.10", null, "px", null, null, null, null,
                10.0, 20.0, 50.0, 75.0, 38.0, List.of(l), null);
        Attributes ds = roundTrip(QcaSrWriter.build(template(), r).dataset());
        Attributes a = lesionItems(lesionList(ds)).get(0);
        for (String code : new String[] {"MLD", "RVD", "LESLEN", "PPOS", "DPOS", "OPOS"}) {
            Attributes u = unitOf(findByCode(a, code));
            assertEquals("px", u.getString(Tag.CodeValue), code);
            assertEquals("99GRAPHYNEXT", u.getString(Tag.CodingSchemeDesignator), code);
        }
        assertEquals("%", unitOf(findByCode(a, "PCTDS")).getString(Tag.CodeValue));
        // 単一フレーム画像なら Referenced Frame Number は付かない。
        Attributes ref = findByCode(a, "PPOS").getSequence(Tag.ContentSequence).get(0)
                .getSequence(Tag.ContentSequence).get(0).getNestedDataset(Tag.ReferencedSOPSequence);
        assertFalse(ref.contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void validateAcceptsMatchingLesionsAndRejectsTheFourBadShapes() {
        QcaSrWriter.validateLesions(reqWith(List.of(lesion1(), lesion2())));
        QcaSrWriter.validateLesions(reqWith(null));
        QcaSrWriter.validateLesions(reqWith(List.of()));
        // 主病変 0 個
        assertThrows(() -> QcaSrWriter.validateLesions(reqWith(List.of(
                withPrimary(lesion1(), false), lesion2()))));
        // 主病変 2 個
        assertThrows(() -> QcaSrWriter.validateLesions(reqWith(List.of(
                lesion1(), withPrimary(lesion2(), true)))));
        // 主病変の値が QCA の枠と違う（MLD 2.0 vs 2.001）
        QcaLesion off = new QcaLesion(1, true, "significant", "Automatic", false, "mm",
                2.001, 4.0, 50.0, 75.0, 7.6, mark(8.2, 41), mark(15.8, 79), mark(12.0, 60), null, null);
        assertThrows(() -> QcaSrWriter.validateLesions(reqWith(List.of(off, lesion2()))));
        // 番号が連番でない（1, 3）
        QcaLesion skip = new QcaLesion(3, false, "reference", "Automatic", false, "mm",
                2.8, 4.0, 30.0, 51.0, 7.6, mark(24.2, 121), mark(31.8, 159), mark(28.0, 140), null, null);
        assertThrows(() -> QcaSrWriter.validateLesions(reqWith(List.of(lesion1(), skip))));
        // 単位が違う（要求は mm、病変は px）
        QcaLesion px = new QcaLesion(2, false, "reference", "Automatic", false, "px",
                2.8, 4.0, 30.0, 51.0, 7.6, mark(24.2, 121), mark(31.8, 159), mark(28.0, 140), null, null);
        assertThrows(() -> QcaSrWriter.validateLesions(reqWith(List.of(lesion1(), px))));
    }

    private static QcaLesion withPrimary(QcaLesion l, boolean primary) {
        return new QcaLesion(l.number(), primary, l.significance(), l.origin(), l.touchesEnd(), l.unit(), l.mld(),
                l.rvd(), l.pds(), l.pas(), l.lesionLength(), l.proximal(), l.distal(), l.minimum(),
                l.minimumSource(), l.manualCorrection());
    }

    private static void assertThrows(Runnable r) {
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class, r::run);
    }
}
