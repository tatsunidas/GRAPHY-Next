/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * DICOM RT Plan の読み込み（表示用。外部照射の {@code BeamSequence}）。
 *
 * <p>制御点の項目は、<b>変わらない値が 2 点目以降で省かれる</b>（PS3.3 C.8.8.14）。直前の値を引き継いで、
 * どの制御点も全部の値を持つ形にして返す。書かれていない値は null のまま（0 にしない）。
 */
@Service
public class RtPlanReadService {

    private final DicomStorageService storage;
    private final ObjectProvider<WebDicomDataService> webProvider;

    public RtPlanReadService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this.storage = storage;
        this.webProvider = webProvider;
    }

    /** 照射野を決める装置（ジョー・MLC）。{@code leafBoundaries} は MLC だけ。 */
    public record Device(String type, Integer pairs, double[] leafBoundaries) {}

    /**
     * @param positions 装置の種類 → 位置 mm（DICOM の LeafJawPositions の並び）
     */
    public record ControlPoint(Integer index, Double metersetWeight, Double gantryAngle, String gantryRotation,
            Double collimatorAngle, Double couchAngle, Double energy, double[] isocenter,
            Double sourceToSurfaceDistance, Map<String, double[]> positions) {}

    /**
     * @param meterset 1 回の照射のモニタ値（単位は {@code dosimeterUnit}）。分割の指定に無ければ null
     */
    public record Beam(Integer number, String name, String type, String radiationType, String deliveryType,
            String machine, String dosimeterUnit, Double meterset, Double finalMetersetWeight,
            Double sourceAxisDistance, List<Device> devices, List<ControlPoint> controlPoints) {}

    public record FractionGroup(Integer number, Integer fractions, Map<Integer, Double> beamMetersets) {}

    public record Plan(String sopInstanceUid, String label, String geometry, String frameOfReferenceUid,
            List<Double> targetPrescriptionDoses, List<FractionGroup> fractionGroups, List<Beam> beams) {}

    public List<Plan> read(String studyUid, String seriesUid) throws IOException {
        return SeriesDatasets.read(storage, webProvider, studyUid, seriesUid, "RTPLAN").stream()
                .map(RtPlanReadService::parse).toList();
    }

    static Plan parse(Attributes ds) {
        List<Double> prescriptions = new ArrayList<>();
        for (Attributes ref : items(ds, Tag.DoseReferenceSequence)) {
            Double dose = number(ref, Tag.TargetPrescriptionDose);
            if (dose != null) {
                prescriptions.add(dose);
            }
        }
        List<FractionGroup> groups = new ArrayList<>();
        for (Attributes g : items(ds, Tag.FractionGroupSequence)) {
            Map<Integer, Double> metersets = new LinkedHashMap<>();
            for (Attributes rb : items(g, Tag.ReferencedBeamSequence)) {
                Double meterset = number(rb, Tag.BeamMeterset);
                Integer beam = integer(rb, Tag.ReferencedBeamNumber);
                if (beam != null && meterset != null) {
                    metersets.put(beam, meterset);
                }
            }
            groups.add(new FractionGroup(integer(g, Tag.FractionGroupNumber),
                    integer(g, Tag.NumberOfFractionsPlanned), metersets));
        }
        // ビームが 2 つ以上の分割群に現れるときは、1 つの MU にまとめない（null）。
        Map<Integer, List<Double>> perBeam = new HashMap<>();
        for (FractionGroup g : groups) {
            g.beamMetersets().forEach((beam, m) -> perBeam.computeIfAbsent(beam, k -> new ArrayList<>()).add(m));
        }
        List<Beam> beams = new ArrayList<>();
        for (Attributes b : items(ds, Tag.BeamSequence)) {
            Integer beamNumber = integer(b, Tag.BeamNumber);
            List<Double> m = beamNumber == null ? null : perBeam.get(beamNumber);
            List<Device> devices = new ArrayList<>();
            for (Attributes d : items(b, Tag.BeamLimitingDeviceSequence)) {
                devices.add(new Device(d.getString(Tag.RTBeamLimitingDeviceType),
                        integer(d, Tag.NumberOfLeafJawPairs), d.getDoubles(Tag.LeafPositionBoundaries)));
            }
            beams.add(new Beam(beamNumber, b.getString(Tag.BeamName), b.getString(Tag.BeamType),
                    b.getString(Tag.RadiationType), b.getString(Tag.TreatmentDeliveryType),
                    b.getString(Tag.TreatmentMachineName), b.getString(Tag.PrimaryDosimeterUnit),
                    m != null && m.size() == 1 ? m.get(0) : null,
                    number(b, Tag.FinalCumulativeMetersetWeight), number(b, Tag.SourceAxisDistance),
                    devices, controlPoints(b)));
        }
        Sequence forRef = ds.getSequence(Tag.ReferencedFrameOfReferenceSequence);
        String forUid = ds.getString(Tag.FrameOfReferenceUID,
                forRef == null || forRef.isEmpty() ? null : forRef.get(0).getString(Tag.FrameOfReferenceUID));
        return new Plan(ds.getString(Tag.SOPInstanceUID), ds.getString(Tag.RTPlanLabel),
                ds.getString(Tag.RTPlanGeometry), forUid, prescriptions, groups, beams);
    }

    private static List<ControlPoint> controlPoints(Attributes beam) {
        List<ControlPoint> out = new ArrayList<>();
        Double gantry = null;
        String rotation = null;
        Double collimator = null;
        Double couch = null;
        Double energy = null;
        double[] isocenter = null;
        Double ssd = null;
        Map<String, double[]> positions = new LinkedHashMap<>();
        for (Attributes cp : items(beam, Tag.ControlPointSequence)) {
            gantry = or(number(cp, Tag.GantryAngle), gantry);
            rotation = cp.getString(Tag.GantryRotationDirection, rotation);
            collimator = or(number(cp, Tag.BeamLimitingDeviceAngle), collimator);
            couch = or(number(cp, Tag.PatientSupportAngle), couch);
            energy = or(number(cp, Tag.NominalBeamEnergy), energy);
            double[] iso = cp.getDoubles(Tag.IsocenterPosition);
            if (iso != null && iso.length == 3) {
                isocenter = iso;
            }
            ssd = or(number(cp, Tag.SourceToSurfaceDistance), ssd);
            for (Attributes p : items(cp, Tag.BeamLimitingDevicePositionSequence)) {
                String type = p.getString(Tag.RTBeamLimitingDeviceType);
                double[] values = p.getDoubles(Tag.LeafJawPositions);
                if (type != null && values != null) {
                    positions.put(type, values);
                }
            }
            out.add(new ControlPoint(integer(cp, Tag.ControlPointIndex), number(cp, Tag.CumulativeMetersetWeight),
                    gantry, rotation, collimator, couch, energy, isocenter, ssd, new LinkedHashMap<>(positions)));
        }
        return out;
    }

    private static Double or(Double value, Double previous) {
        return value != null ? value : previous;
    }

    private static List<Attributes> items(Attributes a, int tag) {
        Sequence s = a.getSequence(tag);
        return s == null ? List.of() : s;
    }

    private static Double number(Attributes a, int tag) {
        double v = a.getDouble(tag, Double.NaN);
        return Double.isFinite(v) ? v : null;
    }

    private static Integer integer(Attributes a, int tag) {
        return a.containsValue(tag) ? a.getInt(tag, 0) : null;
    }
}
