/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Measurement;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.MeasurementGroup;
import com.vis.graphynext.dicom.sr.MeasurementReportRequest.Shape;
import com.vis.graphynext.dicom.sr.MeasurementReportService.SopRef;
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
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 計測 SR に ROI の図形（SCOORD）を書く。図形だけで数値が無い ROI も落とさない。 */
class MeasurementReportShapeTest {

    private static final LocalDateTime NOW = LocalDateTime.of(2026, 12, 27, 10, 0, 0);
    private static final String SERIES = "1.2.3.4.9";
    private static final String MULTI = "1.2.3.4.9.5";
    private static final double EPS = 1e-6;

    private final MeasurementReportService service = new MeasurementReportService(null);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setSpecificCharacterSet("ISO_IR 192");
        t.setString(Tag.PatientID, VR.LO, "PAT-1");
        t.setString(Tag.PatientName, VR.PN, "Phantom^Shape");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3.4");
        return t;
    }

    private static Map<String, SopRef> refs() {
        return Map.of(MULTI, new SopRef(UID.EnhancedMRImageStorage, 5));
    }

    private static MeasurementGroup group(String id, List<Measurement> m, Integer frame, Shape shape) {
        return new MeasurementGroup(id, null, null, SERIES, MULTI, m, frame, shape);
    }

    private static MeasurementReportRequest request(MeasurementGroup... groups) {
        return new MeasurementReportRequest("1.2.3.4", "shape", "shape", null, List.of(groups), null, null);
    }

    private static final List<Measurement> LONG_AXIS = List.of(new Measurement("longAxis", 12.5, "mm"));

    private static void find(Node n, String code, List<Node> out) {
        if (n.concept() != null && code.equals(n.concept().value())) {
            out.add(n);
        }
        for (Node c : n.children()) {
            find(c, code, out);
        }
    }

    private Node region(MeasurementReportRequest req) {
        Attributes sr = service.build(template(), req, NOW, refs());
        List<Node> out = new ArrayList<>();
        find(SrContentReader.read(sr).root(), "111030", out);
        assertEquals(1, out.size());
        return out.get(0);
    }

    /** float32 に丸めた座標との差の上限（SCOORD の GraphicData は FL）。 */
    private static double tol(double v) {
        return Math.max(EPS, Math.ulp((float) v));
    }

    @Test
    void 多角形は閉じた_POLYLINE_で書かれ_座標は画素の中心_プラス_0_5() {
        // 画素 index (10,20)(30,20)(30,40) の三角形。
        Node r = region(request(group("L1", LONG_AXIS, 3,
                new Shape("POLYGON", List.of(10.0, 20.0, 30.0, 20.0, 30.0, 40.0)))));
        assertEquals("SCOORD", r.valueType());
        assertEquals("POLYLINE", r.graphic().type()); // 規格に POLYGON は無い
        List<Double> d = r.graphic().data();
        double[] expect = {10.5, 20.5, 30.5, 20.5, 30.5, 40.5, 10.5, 20.5}; // 始点で閉じる
        assertEquals(expect.length, d.size());
        for (int i = 0; i < expect.length; i++) {
            assertEquals(expect[i], d.get(i), EPS);
        }
    }

    @Test
    void すでに閉じた多角形には始点を足さない() {
        Node r = region(request(group("L1", LONG_AXIS, 1,
                new Shape("POLYGON", List.of(1.0, 1.0, 5.0, 1.0, 5.0, 5.0, 1.0, 1.0)))));
        assertEquals(8, r.graphic().data().size());
    }

    @Test
    void 楕円_円_線_点_複数点も読み戻せる_サブピクセルはfloat32の精度で一致() {
        record Case(String type, List<Double> pts, String expectType) {}
        List<Case> cases = List.of(
                new Case("ELLIPSE", List.of(10.0, 50.0, 90.0, 50.0, 50.0, 20.0, 50.0, 80.0), "ELLIPSE"),
                new Case("CIRCLE", List.of(64.25, 64.75, 80.5, 64.75), "CIRCLE"),
                new Case("POLYLINE", List.of(0.0, 0.0, 511.0, 511.0), "POLYLINE"),
                new Case("POINT", List.of(123.456, 78.9), "POINT"),
                new Case("MULTIPOINT", List.of(1.0, 2.0, 3.0, 4.0, 5.0, 6.0), "MULTIPOINT"));
        for (Case c : cases) {
            Node r = region(request(group("L1", LONG_AXIS, 2, new Shape(c.type(), c.pts()))));
            assertEquals(c.expectType(), r.graphic().type());
            assertEquals(c.pts().size(), r.graphic().data().size(), c.type());
            for (int i = 0; i < c.pts().size(); i++) {
                double want = c.pts().get(i) + 0.5;
                assertEquals(want, r.graphic().data().get(i), tol(want), c.type() + "[" + i + "]");
                // 画素 index に戻すと元の値（float32 の精度内）。
                assertEquals(c.pts().get(i), SrScoord.toPixelIndex(r.graphic().data().get(i)), tol(want));
            }
        }
    }

    @Test
    void 図形は元の画像とフレームへ_SELECTED_FROM_で繋がる() {
        Node r = region(request(group("L1", LONG_AXIS, 3, new Shape("POINT", List.of(4.0, 5.0)))));
        assertEquals(1, r.children().size());
        Node img = r.children().get(0);
        assertEquals("SELECTED FROM", img.relationship());
        assertEquals("IMAGE", img.valueType());
        assertEquals(MULTI, img.ref().sopInstanceUid());
        assertEquals(UID.EnhancedMRImageStorage, img.ref().sopClassUid());
        assertEquals(List.of(3), img.ref().frames());
    }

    @Test
    void 計測値が無く図形だけのROIも落ちず_SCOORDが残り_数値は不正な形を書かない() {
        MeasurementReportRequest req = request(group("L-shape-only", List.of(), 2,
                new Shape("POLYGON", List.of(1.0, 1.0, 9.0, 1.0, 9.0, 9.0))));
        service.validate(req); // 図形があれば計測が空でも受ける
        Attributes sr = service.build(template(), req, NOW, refs());
        List<Node> nums = new ArrayList<>();
        find(SrContentReader.read(sr).root(), "125007", nums); // 計測グループ
        assertEquals(1, nums.size());
        long numItems = nums.get(0).children().stream().filter(n -> "NUM".equals(n.valueType())).count();
        assertEquals(0, numItems); // NUM を 1 つも作らない（空や NaN の NumericValue を書かない）
        assertEquals(1, nums.get(0).children().stream().filter(n -> "SCOORD".equals(n.valueType())).count());
        // 追跡 ID・追跡 UID は図形だけでも入る。
        List<Node> tid = new ArrayList<>();
        find(SrContentReader.read(sr).root(), "112039", tid);
        assertEquals("L-shape-only", tid.get(0).text());
    }

    @Test
    void 図形を渡さない要求は従来どおり_計測が空なら断る() {
        assertThrows(IllegalArgumentException.class,
                () -> service.validate(request(group("L1", List.of(), null, null))));
        assertThrows(IllegalArgumentException.class,
                () -> service.validate(request(group("L1", null, null, null))));
    }

    @Test
    void 図形を渡さないグループには_SCOORD_が出ない() {
        Attributes sr = service.build(template(), request(group("L1", LONG_AXIS, null, null)), NOW, refs());
        List<Node> out = new ArrayList<>();
        find(SrContentReader.read(sr).root(), "111030", out);
        assertTrue(out.isEmpty());
    }

    @Test
    void 負例_不正な座標と点の数は断る() {
        List<Shape> bad = List.of(
                new Shape("POLYGON", List.of(0.0, 0.0, 5.0, 5.0)), // 多角形は 3 点以上
                new Shape("POLYLINE", List.of(0.0, 0.0)), // 線は 2 点以上
                new Shape("CIRCLE", List.of(0.0, 0.0, 1.0, 1.0, 2.0, 2.0)), // 円はちょうど 2 点
                new Shape("ELLIPSE", List.of(0.0, 0.0, 1.0, 1.0)), // 楕円はちょうど 4 点
                new Shape("POINT", List.of(1.0, 2.0, 3.0, 4.0)), // 点は 1 点
                new Shape("POINT", List.of(1.0)), // 奇数個
                new Shape("POINT", List.of()), // 空
                new Shape("POINT", null),
                new Shape("POINT", List.of(Double.NaN, 1.0)),
                new Shape("POINT", List.of(1.0, Double.POSITIVE_INFINITY)),
                new Shape("POINT", List.of(-0.6, 1.0)), // 画像の左上の角（index −0.5）より外
                new Shape("BLOB", List.of(1.0, 1.0)), // 知らない種類
                new Shape(null, List.of(1.0, 1.0)));
        for (Shape s : bad) {
            assertThrows(IllegalArgumentException.class,
                    () -> service.validate(request(group("L1", LONG_AXIS, null, s))), String.valueOf(s));
            assertThrows(IllegalArgumentException.class,
                    () -> service.build(template(), request(group("L1", LONG_AXIS, null, s)), NOW, refs()),
                    String.valueOf(s));
        }
        // 画像の左上の角ちょうど（index −0.5）は有効。
        service.validate(request(group("L1", LONG_AXIS, null, new Shape("POINT", List.of(-0.5, 0.0)))));
    }

    @Test
    void 負例_図形にはsopInstanceUidが要る() {
        MeasurementGroup g = new MeasurementGroup("L1", null, null, SERIES, null, LONG_AXIS, null,
                new Shape("POINT", List.of(1.0, 1.0)));
        assertThrows(IllegalArgumentException.class, () -> service.validate(request(g)));
    }

    @Test
    void 図形もフレームも渡さない要求は出力が変わらない() {
        MeasurementGroup legacy = new MeasurementGroup("L1", null, null, SERIES, MULTI, LONG_AXIS);
        MeasurementGroup explicit = group("L1", LONG_AXIS, null, null);
        Attributes a = service.build(template(), request(legacy), NOW, refs());
        Attributes b = service.build(template(), request(explicit), NOW, refs());
        for (Attributes x : List.of(a, b)) {
            x.setString(Tag.SOPInstanceUID, VR.UI, "1.1");
            x.setString(Tag.SeriesInstanceUID, VR.UI, "1.2");
        }
        List<Node> ua = new ArrayList<>();
        List<Node> ub = new ArrayList<>();
        find(SrContentReader.read(a).root(), "112040", ua);
        find(SrContentReader.read(b).root(), "112040", ub);
        assertEquals(1, ua.size());
        assertFalse(ua.get(0).uid().isEmpty());
        // 追跡 UID だけ呼び出しごとに採番される。ほかはすべて同じ。
        fixTrackingUid(a);
        fixTrackingUid(b);
        assertEquals(a, b);
    }

    /** 追跡 UID（呼び出しごとに採番される）を固定値にそろえる。 */
    private static void fixTrackingUid(Attributes a) {
        var seq = a.getSequence(Tag.ContentSequence);
        if (seq == null) {
            return;
        }
        for (Attributes item : seq) {
            if (item.contains(Tag.UID)) {
                item.setString(Tag.UID, VR.UI, "1.2.3.0");
            }
            fixTrackingUid(item);
        }
    }
}
