/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import com.vis.graphynext.dicom.sr.MeasurementReportRequest;
import com.vis.graphynext.dicom.sr.MeasurementReportService;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import com.vis.graphynext.settings.OperatorProfile;
import com.vis.graphynext.settings.SettingsService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 採用された所見だけを DICOM SR にする。何を入れるかは要求から受けず、台帳の現在の判断で決める。
 * 却下・未確認の所見、コメント、所見の自由記述は入れない。
 */
@Service
public class AiFindingSrService {

    /** @param withoutImage 位置があるのに元の画像が見つからず、文章だけを書いた件数 */
    public record Result(String seriesInstanceUid, String sopInstanceUid, int count, int withoutImage) {
    }

    private final AiFindingViewService views;
    private final MeasurementReportService reports;
    private final DicomInstanceRepository instances;
    private final StorageLayout layout;
    private final SettingsService settings;

    public AiFindingSrService(AiFindingViewService views, MeasurementReportService reports,
                              DicomInstanceRepository instances, StorageLayout layout, SettingsService settings) {
        this.views = views;
        this.reports = reports;
        this.instances = instances;
        this.layout = layout;
        this.settings = settings;
    }

    public Result save(String studyUid) throws IOException {
        if (studyUid == null || studyUid.isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid は必須です");
        }
        String operator = OperatorProfile.from(settings.getAll()).name();
        if (operator.isEmpty()) {
            throw new IllegalArgumentException("利用者の名前が未設定です");
        }
        List<MeasurementReportRequest.MeasurementGroup> groups = new ArrayList<>();
        List<MeasurementReportRequest.Finding> texts = new ArrayList<>();
        Map<String, List<DicomInstance>> series = new HashMap<>();
        int withoutImage = 0;
        for (AiFindingViewService.Run run : views.list(studyUid, null)) {
            for (AiFindingViewService.Finding f : run.findings()) {
                if (!AiReviewDecision.ACCEPTED.name().equals(f.status())) {
                    continue;
                }
                String text = f.className() + "; model " + run.modelName() + " " + run.modelVersion()
                        + (f.probability() == null ? "" : String.format(Locale.ROOT, "; probability %.3f", f.probability()));
                Placed placed = f.shape() == null ? null : place(series.computeIfAbsent(run.seriesInstanceUid(),
                        k -> instances.findBySeries(studyUid, k)), f);
                if (placed == null) {
                    boolean lost = f.shape() != null;
                    withoutImage += lost ? 1 : 0;
                    texts.add(new MeasurementReportRequest.Finding("AI finding (accepted)",
                            text + (lost ? "; source image not available" : "")));
                    continue;
                }
                List<MeasurementReportRequest.Measurement> measurements = f.probability() == null ? List.of()
                        : List.of(new MeasurementReportRequest.Measurement("score", f.probability(), null, "AI probability"));
                groups.add(new MeasurementReportRequest.MeasurementGroup("AI-finding-" + f.id(), null,
                        "AI finding (accepted): " + text, run.seriesInstanceUid(), f.sopInstanceUid(), measurements,
                        placed.frame(), placed.shape()));
            }
        }
        int count = groups.size() + texts.size();
        if (count == 0) {
            throw new IllegalArgumentException("採用した所見がありません");
        }
        MeasurementReportService.Result r = reports.create(new MeasurementReportRequest(studyUid,
                "AI findings (accepted)", "AI findings accepted by the operator (research use)", operator,
                groups, texts, null));
        return new Result(r.seriesInstanceUid(), r.sopInstanceUid(), count, withoutImage);
    }

    private record Placed(MeasurementReportRequest.Shape shape, Integer frame) {
    }

    /** 患者座標の図形を、元の画像の画素の番号にする。画像か幾何が無ければ null。 */
    private Placed place(List<DicomInstance> stored, AiFindingViewService.Finding f) throws IOException {
        DicomInstance inst = stored.stream().filter(i -> i.getSopInstanceUid().equals(f.sopInstanceUid()))
                .findFirst().orElse(null);
        Path file = inst == null ? null : layout.resolveForRead(inst);
        if (file == null) {
            return null;
        }
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(file.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.NO);
            ds = in.readDataset();
        }
        double[][] points = parse(f.points());
        int frames = Math.max(1, ds.getInt(Tag.NumberOfFrames, 1));
        // フレーム番号の無い多フレーム（断面を並べて表示する画像）は、点に最も近い面を選ぶ
        int from = f.frameNumber() != null ? f.frameNumber() : 1;
        int to = f.frameNumber() != null ? f.frameNumber() : frames;
        Geometry best = null;
        int bestFrame = from;
        double bestDistance = Double.POSITIVE_INFINITY;
        for (int frame = from; frame <= to; frame++) {
            Geometry g = Geometry.of(ds, frame);
            if (g != null && g.distance(points[0]) < bestDistance) {
                best = g;
                bestFrame = frame;
                bestDistance = g.distance(points[0]);
            }
        }
        if (best == null) {
            return null;
        }
        List<Double> out = new ArrayList<>();
        String type;
        if ("box".equals(f.shape())) {
            double[] a = best.pixel(points[0]);
            double[] b = best.pixel(points[1]);
            out.addAll(List.of(a[0], a[1], b[0], a[1], b[0], b[1], a[0], b[1]));
            type = "POLYGON";
        } else {
            for (double[] p : points) {
                double[] q = best.pixel(p);
                out.add(q[0]);
                out.add(q[1]);
            }
            type = "point".equals(f.shape()) ? "POINT" : "POLYGON";
        }
        return new Placed(new MeasurementReportRequest.Shape(type, out), frames > 1 ? bestFrame : null);
    }

    private static double[][] parse(String points) {
        String[] rows = points.split(";");
        double[][] out = new double[rows.length][];
        for (int i = 0; i < rows.length; i++) {
            String[] v = rows[i].split(",");
            out[i] = new double[] {Double.parseDouble(v[0]), Double.parseDouble(v[1]), Double.parseDouble(v[2])};
        }
        return out;
    }

    /** 1 枚の面の幾何。多フレームはフレームごと、無ければ共有、無ければ根の値。 */
    private record Geometry(double[] position, double[] orientation, double[] spacing) {

        static Geometry of(Attributes ds, int frame) {
            Attributes per = ds.getNestedDataset(Tag.PerFrameFunctionalGroupsSequence, frame - 1);
            Attributes shared = ds.getNestedDataset(Tag.SharedFunctionalGroupsSequence);
            double[] p = read(ds, per, shared, Tag.PlanePositionSequence, Tag.ImagePositionPatient, 3);
            double[] o = read(ds, per, shared, Tag.PlaneOrientationSequence, Tag.ImageOrientationPatient, 6);
            double[] s = read(ds, per, shared, Tag.PixelMeasuresSequence, Tag.PixelSpacing, 2);
            return p == null || o == null || s == null || !(s[0] > 0 && s[1] > 0) ? null : new Geometry(p, o, s);
        }

        private static double[] read(Attributes root, Attributes per, Attributes shared, int group, int tag, int n) {
            for (Attributes a : new Attributes[] {nested(per, group), nested(shared, group), root}) {
                double[] v = a == null ? null : a.getDoubles(tag);
                if (v != null && v.length >= n) {
                    return v;
                }
            }
            return null;
        }

        private static Attributes nested(Attributes a, int group) {
            return a == null ? null : a.getNestedDataset(group);
        }

        /** 画素の番号（列, 行）。左上の画素の中心が (0, 0)。 */
        double[] pixel(double[] p) {
            double col = 0;
            double row = 0;
            for (int i = 0; i < 3; i++) {
                col += (p[i] - position[i]) * orientation[i];
                row += (p[i] - position[i]) * orientation[3 + i];
            }
            return new double[] {col / spacing[1], row / spacing[0]};
        }

        double distance(double[] p) {
            double[] r = {orientation[0], orientation[1], orientation[2]};
            double[] c = {orientation[3], orientation[4], orientation[5]};
            double[] n = {r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]};
            return Math.abs((p[0] - position[0]) * n[0] + (p[1] - position[1]) * n[1] + (p[2] - position[2]) * n[2]);
        }
    }
}
