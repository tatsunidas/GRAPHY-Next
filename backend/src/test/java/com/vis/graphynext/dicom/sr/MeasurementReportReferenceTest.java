/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.MeasurementReportService.SopRef;
import com.vis.graphynext.dicom.sr.SrContentReader.Node;
import com.vis.graphynext.dicom.sr.SrContentReader.SrDocument;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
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
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 計測 SR の画像参照: 元画像の実際の SOP クラスと、マルチフレームのフレーム番号（0008,1160）。
 *
 * <p>以前は参照が全部 Secondary Capture 固定で、フレーム番号はどこにも残らなかった。受け側が
 * 「フレーム 3 の計測」を「フレーム 1」として復元してしまう。
 */
class MeasurementReportReferenceTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);
    private static final String SERIES = "1.2.3.4.9";
    private static final String MULTI = "1.2.3.4.9.5"; // Enhanced MR（5 フレーム）
    private static final String SINGLE = "1.2.3.4.9.1"; // CT（単一フレーム）

    private final MeasurementReportService service = new MeasurementReportService(null);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "PAT-1");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Frames");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        return t;
    }

    private static MeasurementGroup group(String sop, Integer frame) {
        return new MeasurementGroup("L1", null, "Target lesion", SERIES, sop,
                List.of(new Measurement("longAxis", 12.5, "mm")), frame);
    }

    private static MeasurementReportRequest request(MeasurementGroup... groups) {
        return new MeasurementReportRequest("1.2.3.4", "frames", "frames", null, List.of(groups), null, null);
    }

    private static Map<String, SopRef> refs() {
        return Map.of(
                MULTI, new SopRef(UID.EnhancedMRImageStorage, 5),
                SINGLE, new SopRef(UID.CTImageStorage, 1));
    }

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

    private static Attributes sourceRef(Attributes sr) {
        List<Attributes> src = new ArrayList<>();
        collect(sr, "121112", src);
        assertEquals(1, src.size());
        return src.get(0).getNestedDataset(Tag.ReferencedSOPSequence);
    }

    @Test
    void マルチフレームの計測はフレーム番号と実際のクラスを書く() {
        Attributes sr = service.build(template(), request(group(MULTI, 3)), NOW, refs());
        Attributes ref = sourceRef(sr);
        assertEquals(UID.EnhancedMRImageStorage, ref.getString(Tag.ReferencedSOPClassUID)); // 受入 2
        assertEquals(3, ref.getInt(Tag.ReferencedFrameNumber, -1)); // 受入 1
        assertEquals(MULTI, ref.getString(Tag.ReferencedSOPInstanceUID));
    }

    @Test
    void 証跡と画像ライブラリの参照も実際のクラスになる() {
        Attributes sr = service.build(template(), request(group(MULTI, 3)), NOW, refs());
        Attributes evRef = sr.getNestedDataset(Tag.CurrentRequestedProcedureEvidenceSequence)
                .getNestedDataset(Tag.ReferencedSeriesSequence)
                .getNestedDataset(Tag.ReferencedSOPSequence);
        assertEquals(UID.EnhancedMRImageStorage, evRef.getString(Tag.ReferencedSOPClassUID)); // 受入 3
        assertFalse(evRef.contains(Tag.ReferencedFrameNumber)); // 証跡はインスタンス単位

        List<Attributes> lib = new ArrayList<>();
        collect(sr, "126200", lib);
        Attributes libRef = lib.get(0).getSequence(Tag.ContentSequence).get(0)
                .getNestedDataset(Tag.ReferencedSOPSequence);
        assertEquals(UID.EnhancedMRImageStorage, libRef.getString(Tag.ReferencedSOPClassUID));
        assertFalse(libRef.contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void 単一フレームの画像ではフレーム番号を書かず_クラスは実クラス() {
        Attributes sr = service.build(template(), request(group(SINGLE, null)), NOW, refs());
        Attributes ref = sourceRef(sr);
        assertEquals(UID.CTImageStorage, ref.getString(Tag.ReferencedSOPClassUID));
        assertFalse(ref.contains(Tag.ReferencedFrameNumber)); // 受入 5
        assertNotNull(ref.getString(Tag.ReferencedSOPInstanceUID));

        // 単一フレームの画像に番号が指定されても書かない（Type 1C。無いのが正しい）。
        Attributes sr2 = service.build(template(), request(group(SINGLE, 1)), NOW, refs());
        assertFalse(sourceRef(sr2).contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void フレーム番号を省略した要求は_番号を持たないまま_出力が変わらない() {
        // 受入 7: 省略した要求（従来の 6 引数の形）と、null を明示した形は同じ出力。
        MeasurementGroup legacy = new MeasurementGroup("L1", null, "Target lesion", SERIES, MULTI,
                List.of(new Measurement("longAxis", 12.5, "mm")));
        Attributes a = service.build(template(), request(legacy), NOW, refs());
        Attributes b = service.build(template(), request(group(MULTI, null)), NOW, refs());
        // 追跡 UID は呼び出しごとに採番されるので、同じ値にそろえて比べる。
        List<Attributes> ua = new ArrayList<>();
        List<Attributes> ub = new ArrayList<>();
        collect(a, "112040", ua);
        collect(b, "112040", ub);
        ub.get(0).setString(Tag.UID, VR.UI, ua.get(0).getString(Tag.UID));
        b.setString(Tag.SOPInstanceUID, VR.UI, a.getString(Tag.SOPInstanceUID));
        b.setString(Tag.SeriesInstanceUID, VR.UI, a.getString(Tag.SeriesInstanceUID));
        assertEquals(a, b);
        assertFalse(sourceRef(a).contains(Tag.ReferencedFrameNumber));
    }

    @Test
    void 書き出した_SR_を読み戻すとフレーム番号が_3_で解決される() {
        Attributes sr = service.build(template(), request(group(MULTI, 3)), NOW, refs());
        SrDocument d = SrContentReader.read(sr);
        List<Node> src = new ArrayList<>();
        find(d.root(), "121112", src);
        assertEquals(1, src.size());
        assertEquals(List.of(3), src.get(0).ref().frames()); // 受入 6
        assertEquals(UID.EnhancedMRImageStorage, src.get(0).ref().sopClassUid());
    }

    private static void find(Node n, String conceptCode, List<Node> out) {
        if (n.concept() != null && conceptCode.equals(n.concept().value())) {
            out.add(n);
        }
        for (Node c : n.children()) {
            find(c, conceptCode, out);
        }
    }

    @Test
    void 負例_クラスを引けない参照は_Secondary_Capture_を書かずに断る() {
        // 受入 4
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
                () -> service.build(template(), request(group("1.2.3.4.9.404", null)), NOW, Map.of()));
        assertTrue(e.getMessage().contains("1.2.3.4.9.404"));
        // クラスが空の解決結果も同じ。
        assertThrows(IllegalArgumentException.class,
                () -> service.build(template(), request(group(SINGLE, null)), NOW,
                        Map.of(SINGLE, new SopRef(null, 1))));
    }

    @Test
    void 負例_フレーム数を超える番号と_不正な番号は断る() {
        assertThrows(IllegalArgumentException.class,
                () -> service.build(template(), request(group(MULTI, 6)), NOW, refs()));
        assertThrows(IllegalArgumentException.class, () -> service.validate(request(group(MULTI, 0))));
        assertThrows(IllegalArgumentException.class, () -> service.validate(request(group(MULTI, -2))));
        MeasurementGroup noSop = new MeasurementGroup("L1", null, null, SERIES, null,
                List.of(new Measurement("longAxis", 1.0, "mm")), 2);
        assertThrows(IllegalArgumentException.class, () -> service.validate(request(noSop)));
        service.validate(request(group(MULTI, 5))); // 境界（最後のフレーム）は通る
    }

    @Test
    void 保管庫の索引から実クラスとフレーム数を引く() {
        DicomStorageService storage = mock(DicomStorageService.class);
        DicomInstance inst = new DicomInstance(MULTI);
        inst.setSopClassUid(UID.EnhancedMRImageStorage);
        inst.setNumberOfFrames(5);
        when(storage.findMatches(null, "1.2.3.4", null, MULTI)).thenReturn(List.of(inst));
        when(storage.findMatches(null, "1.2.3.4", null, "1.2.3.4.9.404")).thenReturn(List.of());
        MeasurementReportService svc = new MeasurementReportService(storage);

        Map<String, SopRef> got = svc.localReferences(request(group(MULTI, 3), group("1.2.3.4.9.404", null)));
        assertEquals(new SopRef(UID.EnhancedMRImageStorage, 5), got.get(MULTI));
        assertNull(got.get("1.2.3.4.9.404")); // 引けないものは入れない → build が断る
    }
}
