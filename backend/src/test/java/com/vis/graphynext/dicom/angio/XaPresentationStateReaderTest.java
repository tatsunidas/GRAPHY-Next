/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.angio;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * GSPS 読み込み（§14.1 / A10）。
 *
 * <h3>🚨 往復が通るだけでは足りない</h3>
 * 自分が書いたものを自分で読めるのは当たり前で、**読み込みの価値は他社が書いたものを
 * 適用できること**にある。だから「解釈しない項目を落としたと言えるか」を同じ重さで検査する。
 */
class XaPresentationStateReaderTest {

    private static Attributes template() {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.12.1");
        ds.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        ds.setString(Tag.PatientID, VR.LO, "P001");
        ds.setInt(Tag.Rows, VR.US, 512);
        ds.setInt(Tag.Columns, VR.US, 512);
        return ds;
    }

    private static AngioPresentationRequest request() {
        return new AngioPresentationRequest(
                "1.2.3", "1.2.3.9", "1.2.3.10", List.of(1, 2, 3),
                "run 1", "DSA + QCA", "GRAPHY",
                new AngioPresentationRequest.Voi(1200, 900),
                true, 90, true,
                new AngioPresentationRequest.Mask(List.of(1, 2), 1.5, -2.5, "AVG_SUB"),
                new AngioPresentationRequest.Calibration(0.225, 0.225, "GEOMETRY", "6Fr catheter"),
                List.of(new AngioPresentationRequest.Polyline(
                        "QCA", List.of(10.0, 20.0, 11.5, 21.5, 13.0, 23.0), false, null)),
                List.of(new AngioPresentationRequest.TextAnnotation("QCA", "MLD 1.24 mm", 30.0, 40.0)));
    }

    private static XaPresentationState roundTrip() {
        var built = XaPresentationStateWriter.build(template(), request(), 512, 512);
        return XaPresentationStateReader.read(built.dataset());
    }

    @Test
    void 書いたものをそのまま読み戻せる() {
        XaPresentationState st = roundTrip();
        assertEquals(1, st.referencedImages().size());
        assertEquals("1.2.3.10", st.referencedImages().get(0).sopInstanceUid());
        assertEquals("1.2.3.9", st.referencedImages().get(0).seriesInstanceUid());
        assertEquals(List.of(1, 2, 3), st.referencedImages().get(0).frameNumbers());
        assertNotNull(st.voi());
        assertEquals(1200, st.voi().windowCenter(), 1e-6);
        assertEquals(900, st.voi().windowWidth(), 1e-6);
        assertTrue(st.invert());
        assertEquals(90, st.rotation());
        assertTrue(st.flipHorizontal());
        assertNotNull(st.calibration());
        assertEquals(0.225, st.calibration().mmPerPxRow(), 1e-9);
    }

    @Test
    void DSAのマスクとピクセルシフトが戻る() {
        // 🚨 これが XA/XRF GSPS（11.5）を選んだ理由そのもの。ここが壊れると A2 が再現できない。
        XaPresentationState st = roundTrip();
        assertNotNull(st.mask());
        assertEquals(List.of(1, 2), st.mask().maskFrameNumbers());
        assertEquals("AVG_SUB", st.mask().operation());
        // MaskSubPixelShift は [row, column]。並びを取り違えると体動補正が 90° 回る。
        assertEquals(1.5, st.mask().subPixelShiftRow(), 1e-6);
        assertEquals(-2.5, st.mask().subPixelShiftCol(), 1e-6);
        assertEquals(1, st.mask().applicableFrom());
        assertEquals(3, st.mask().applicableTo());
    }

    @Test
    void 図形の座標が画素座標へ戻る() {
        // PIXEL 単位は画素中心 1.0 起点。writer が +0.5 しているので reader は −0.5 する。
        // ここがずれると、線が半画素ずれた場所に出る（見た目では気づけない量）。
        XaPresentationState st = roundTrip();
        assertEquals(1, st.polylines().size());
        assertEquals(List.of(10.0, 20.0, 11.5, 21.5, 13.0, 23.0), st.polylines().get(0).points());
        assertEquals("POLYLINE", st.polylines().get(0).graphicType());
        assertEquals(1, st.texts().size());
        assertEquals("MLD 1.24 mm", st.texts().get(0).text());
        assertEquals(30.0, st.texts().get(0).anchorX(), 1e-5);
        assertEquals(40.0, st.texts().get(0).anchorY(), 1e-5);
    }

    @Test
    void 非減算なら黙って減算にしない() {
        AngioPresentationRequest req = new AngioPresentationRequest(
                "1.2.3", "1.2.3.9", "1.2.3.10", List.of(1),
                "run", null, null, null, false, 0, false,
                null, null, List.of(), List.of());
        var built = XaPresentationStateWriter.build(template(), req, 512, 512);
        XaPresentationState st = XaPresentationStateReader.read(built.dataset());
        assertNull(st.mask());
        assertNull(st.voi());
        assertFalse(st.invert());
        assertEquals(0, st.rotation());
        assertTrue(st.warnings().isEmpty(), st.warnings().toString());
    }

    @Test
    void 表示状態でないものは読めたことにしない() {
        Attributes notPr = template();
        IllegalArgumentException e =
                assertThrows(IllegalArgumentException.class, () -> XaPresentationStateReader.read(notPr));
        assertTrue(e.getMessage().contains("1.2.840.10008.5.1.4.1.1.12.1"), e.getMessage());
    }

    /** 16 bit の語の列を、指定のバイト順の LUT Data にする。 */
    private static byte[] words(boolean bigEndian, int... values) {
        ByteBuffer b = ByteBuffer.allocate(values.length * 2)
                .order(bigEndian ? ByteOrder.BIG_ENDIAN : ByteOrder.LITTLE_ENDIAN);
        for (int v : values) {
            b.putShort((short) v);
        }
        return b.array();
    }

    /** 窓を外し、VOI の項目を表（と必要なら関数）に差し替えた表示状態。 */
    private static Attributes withLut(boolean bigEndian, VR descriptorVr, int entries, int first, byte[] data) {
        Attributes ds = new Attributes(bigEndian);
        ds.addAll(XaPresentationStateWriter.build(template(), request(), 512, 512).dataset());
        Attributes voiItem = new Attributes(bigEndian);
        Attributes lut = new Attributes(bigEndian);
        lut.setInt(Tag.LUTDescriptor, descriptorVr, entries, first, 12);
        if (data != null) {
            lut.setBytes(Tag.LUTData, VR.OW, data);
        }
        ds.newSequence(Tag.SoftcopyVOILUTSequence, 1).add(voiItem);
        voiItem.newSequence(Tag.VOILUTSequence, 1).add(lut);
        return ds;
    }

    /** ファイルに書いて、アプリと同じ読み方で読み直す。 */
    private static XaPresentationState viaFile(Attributes ds, String transferSyntax, Path dir) throws IOException {
        Path file = dir.resolve("pr.dcm");
        try (DicomOutputStream out = new DicomOutputStream(file.toFile())) {
            out.writeDataset(ds.createFileMetaInformation(transferSyntax), ds);
        }
        return AngioStoreService.readPresentationState(file);
    }

    @Test
    void VOIの表はファイルから読める(@TempDir Path dir) throws IOException {
        // 256 項目（512 byte）は「大きな値」として読み飛ばされやすい。ファイル経由で確かめる。
        int[] values = new int[256];
        for (int i = 0; i < 256; i++) {
            values[i] = i * 16 + 1;
        }
        XaPresentationState st = viaFile(
                withLut(false, VR.US, 256, 0, words(false, values)), UID.ExplicitVRLittleEndian, dir);
        assertNotNull(st.voi());
        assertNull(st.voi().windowCenter());
        assertNull(st.voi().windowWidth());
        assertArrayEquals(new int[] {256, 0, 12}, st.voi().lut().descriptor());
        assertEquals(Boolean.FALSE, st.voi().lut().signed());
        assertArrayEquals(words(false, values), st.voi().lut().data());
        assertFalse(st.warnings().contains("voiLutData"), st.warnings().toString());
    }

    @Test
    void 表の先頭値の符号はVRで決まる(@TempDir Path dir) throws IOException {
        XaPresentationState st = viaFile(
                withLut(false, VR.SS, 2, -1024, words(false, 0, 4095)), UID.ExplicitVRLittleEndian, dir);
        assertEquals(Boolean.TRUE, st.voi().lut().signed());
        assertEquals(-1024, (short) st.voi().lut().descriptor()[1]);
    }

    @Test
    void implicit_VRでは符号を決めつけない(@TempDir Path dir) throws IOException {
        XaPresentationState st = viaFile(
                withLut(false, VR.SS, 2, -1024, words(false, 0, 4095)), UID.ImplicitVRLittleEndian, dir);
        assertNull(st.voi().lut().signed());
        assertEquals(-1024, (short) st.voi().lut().descriptor()[1]);
        assertArrayEquals(words(false, 0, 4095), st.voi().lut().data());
    }

    @Test
    void big_endianの表はlittle_endianにそろえる(@TempDir Path dir) throws IOException {
        XaPresentationState st = viaFile(
                withLut(true, VR.US, 3, 5, words(true, 1, 258, 4095)), UID.ExplicitVRBigEndian, dir);
        assertArrayEquals(new int[] {3, 5, 12}, st.voi().lut().descriptor());
        assertArrayEquals(words(false, 1, 258, 4095), st.voi().lut().data());
    }

    @Test
    void 項目数0は65536としてそのまま返す(@TempDir Path dir) throws IOException {
        byte[] data = new byte[65536 * 2];
        data[data.length - 2] = 7;
        XaPresentationState st = viaFile(
                withLut(false, VR.US, 0, 0, data), UID.ExplicitVRLittleEndian, dir);
        assertEquals(0, st.voi().lut().descriptor()[0]);
        assertEquals(65536 * 2, st.voi().lut().data().length);
        assertEquals(7, st.voi().lut().data()[65536 * 2 - 2]);
    }

    @Test
    void 中身の無い表は読めないと言う() {
        XaPresentationState st = XaPresentationStateReader.read(withLut(false, VR.US, 256, 0, null));
        assertNull(st.voi());
        assertTrue(st.warnings().contains("voiLutData"), st.warnings().toString());
    }

    @Test
    void SIGMOIDの指定を返す() {
        var built = XaPresentationStateWriter.build(template(), request(), 512, 512);
        Attributes ds = built.dataset();
        assertNull(XaPresentationStateReader.read(ds).voi().function());
        ds.getSequence(Tag.SoftcopyVOILUTSequence).get(0).setString(Tag.VOILUTFunction, VR.CS, "SIGMOID");

        XaPresentationState.Voi voi = XaPresentationStateReader.read(ds).voi();
        assertEquals("SIGMOID", voi.function());
        assertEquals(1200, voi.windowCenter(), 1e-6);
        assertNull(voi.lut());
    }

    @Test
    void DISPLAY単位の図形は貼らずに警告する() {
        // 表示面に対する割合なので、こちらの表示ジオメトリでは同じ場所に来ない。
        var built = XaPresentationStateWriter.build(template(), request(), 512, 512);
        Attributes ds = built.dataset();
        Attributes obj = ds.getSequence(Tag.GraphicAnnotationSequence).get(0)
                .getSequence(Tag.GraphicObjectSequence).get(0);
        obj.setString(Tag.GraphicAnnotationUnits, VR.CS, "DISPLAY");

        XaPresentationState st = XaPresentationStateReader.read(ds);
        assertTrue(st.polylines().isEmpty());
        assertTrue(st.warnings().stream().anyMatch(w -> w.startsWith("graphicUnits:")), st.warnings().toString());
        assertTrue(st.warnings().toString().contains("DISPLAY"), st.warnings().toString());
    }

    @Test
    void シャッターと通常GSPSを警告する() {
        var built = XaPresentationStateWriter.build(template(), request(), 512, 512);
        Attributes ds = built.dataset();
        // 他社が 11.1（Mask モジュールが無い）で書いてくることがある。
        ds.setString(Tag.SOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.11.1");
        ds.setString(Tag.ShutterShape, VR.CS, "RECTANGULAR");

        XaPresentationState st = XaPresentationStateReader.read(ds);
        assertTrue(st.warnings().contains("notXaGsps"), st.warnings().toString());
        assertTrue(st.warnings().contains("displayShutter"), st.warnings().toString());
    }

    @Test
    void 参照画像が複数あることを黙って捨てない() {
        var built = XaPresentationStateWriter.build(template(), request(), 512, 512);
        Attributes ds = built.dataset();
        Attributes refSeries = ds.getSequence(Tag.ReferencedSeriesSequence).get(0);
        Attributes second = new Attributes();
        second.setString(Tag.ReferencedSOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.12.1");
        second.setString(Tag.ReferencedSOPInstanceUID, VR.UI, "1.2.3.11");
        refSeries.getSequence(Tag.ReferencedImageSequence).add(second);

        XaPresentationState st = XaPresentationStateReader.read(ds);
        assertEquals(2, st.referencedImages().size());
        assertTrue(st.warnings().contains("multipleReferencedImages"), st.warnings().toString());
    }
}
