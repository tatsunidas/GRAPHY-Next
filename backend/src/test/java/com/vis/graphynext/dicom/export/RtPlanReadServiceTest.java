/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class RtPlanReadServiceTest {

    private static Attributes item(Sequence s) {
        Attributes a = new Attributes();
        s.add(a);
        return a;
    }

    private static void position(Attributes cp, String type, double... values) {
        Sequence s = cp.getSequence(Tag.BeamLimitingDevicePositionSequence);
        if (s == null) {
            s = cp.newSequence(Tag.BeamLimitingDevicePositionSequence, 2);
        }
        Attributes p = item(s);
        p.setString(Tag.RTBeamLimitingDeviceType, VR.CS, type);
        p.setDouble(Tag.LeafJawPositions, VR.DS, values);
    }

    /** 2 点目以降は変わる値だけを持つ、実際の計画の書き方。 */
    private static Attributes plan() {
        Attributes ds = new Attributes();
        ds.setString(Tag.Modality, VR.CS, "RTPLAN");
        ds.setString(Tag.RTPlanLabel, VR.SH, "P1");
        ds.setString(Tag.PatientName, VR.PN, "Secret^Person");
        Attributes group = item(ds.newSequence(Tag.FractionGroupSequence, 1));
        group.setInt(Tag.FractionGroupNumber, VR.IS, 1);
        group.setInt(Tag.NumberOfFractionsPlanned, VR.IS, 25);
        Sequence refs = group.newSequence(Tag.ReferencedBeamSequence, 2);
        Attributes ref = item(refs);
        ref.setInt(Tag.ReferencedBeamNumber, VR.IS, 1);
        ref.setDouble(Tag.BeamMeterset, VR.DS, 123.5);
        item(refs).setInt(Tag.ReferencedBeamNumber, VR.IS, 2); // MU の無いビーム

        Sequence beams = ds.newSequence(Tag.BeamSequence, 2);
        Attributes beam = item(beams);
        beam.setInt(Tag.BeamNumber, VR.IS, 1);
        beam.setString(Tag.BeamType, VR.CS, "DYNAMIC");
        beam.setString(Tag.PrimaryDosimeterUnit, VR.CS, "MU");
        Attributes mlc = item(beam.newSequence(Tag.BeamLimitingDeviceSequence, 1));
        mlc.setString(Tag.RTBeamLimitingDeviceType, VR.CS, "MLCX");
        mlc.setInt(Tag.NumberOfLeafJawPairs, VR.IS, 2);
        mlc.setDouble(Tag.LeafPositionBoundaries, VR.DS, -10, 0, 10);
        Sequence cps = beam.newSequence(Tag.ControlPointSequence, 3);
        Attributes first = item(cps);
        first.setInt(Tag.ControlPointIndex, VR.IS, 0);
        first.setDouble(Tag.CumulativeMetersetWeight, VR.DS, 0);
        first.setDouble(Tag.GantryAngle, VR.DS, 181);
        first.setDouble(Tag.BeamLimitingDeviceAngle, VR.DS, 0);
        first.setDouble(Tag.NominalBeamEnergy, VR.DS, 6);
        first.setDouble(Tag.IsocenterPosition, VR.DS, 1, 2, 3);
        position(first, "ASYMX", -50, 50);
        position(first, "MLCX", -5, -5, 5, 5);
        Attributes second = item(cps);
        second.setInt(Tag.ControlPointIndex, VR.IS, 1);
        second.setDouble(Tag.CumulativeMetersetWeight, VR.DS, 0.5);
        second.setDouble(Tag.GantryAngle, VR.DS, 0);
        position(second, "MLCX", -8, -8, 8, 8);
        Attributes third = item(cps);
        third.setInt(Tag.ControlPointIndex, VR.IS, 2);
        third.setDouble(Tag.CumulativeMetersetWeight, VR.DS, 1);
        item(beams).setInt(Tag.BeamNumber, VR.IS, 2);
        return ds;
    }

    @Test
    void omittedControlPointValuesAreCarriedForward() {
        RtPlanReadService.Beam beam = RtPlanReadService.parse(plan()).beams().get(0);
        RtPlanReadService.ControlPoint last = beam.controlPoints().get(2);
        assertEquals(0.0, last.gantryAngle()); // 2 点目の 0 度を保つ（1 点目の 181 度に戻らない）
        assertEquals(6.0, last.energy());
        assertEquals(0.0, last.collimatorAngle());
        assertArrayEquals(new double[] {1, 2, 3}, last.isocenter());
        assertArrayEquals(new double[] {-50, 50}, last.positions().get("ASYMX"));
        assertArrayEquals(new double[] {-8, -8, 8, 8}, last.positions().get("MLCX"));
        assertArrayEquals(new double[] {-5, -5, 5, 5}, beam.controlPoints().get(0).positions().get("MLCX"));
        assertNull(last.couchAngle()); // 一度も書かれていない値は 0 にしない
    }

    @Test
    void metersetComesFromTheFractionGroupAndMayBeAbsent() {
        RtPlanReadService.Plan p = RtPlanReadService.parse(plan());
        assertEquals(123.5, p.beams().get(0).meterset());
        assertNull(p.beams().get(1).meterset());
        assertEquals(25, p.fractionGroups().get(0).fractions());
        assertArrayEquals(new double[] {-10, 0, 10}, p.beams().get(0).devices().get(0).leafBoundaries());
    }

    @Test
    void noPatientIdentifierIsReturned() {
        assertEquals(false, RtPlanReadService.parse(plan()).toString().contains("Secret"));
    }
}
