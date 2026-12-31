/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import java.io.File;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.UnaryOperator;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomOutputStream;
import org.dcm4che3.util.UIDUtils;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** SEG のマスクを対象の画素格子へ当てる（向き・行列数・画素間隔の違う SEG）。期待値は画素番号。 */
class SegMaskPlacementTest {

    private static final int COLS = 16, ROWS = 12, NZ = 2;
    private static final Set<Integer> TRUTH = new TreeSet<>(List.of(18, 19, 20, 34, 50, 89));

    /** SEG の格子。x は列が増える向き、y は行が増える向き（患者座標の x・y）。spacing は [行, 列]。 */
    private record Seg(double[] x, double[] y, int cols, int rows, double[] spacing, double[] origin,
                       boolean perFrameSpacing, boolean otherSpace, boolean geometry, boolean fill) {

        static Seg of(double xx, double xy, double yx, double yy) {
            boolean turned = xx == 0;
            double[] origin = {xx < 0 || yx < 0 ? COLS - 1 : 0, xy < 0 || yy < 0 ? (ROWS - 1) * 2 : 0};
            return new Seg(new double[] {xx, xy}, new double[] {yx, yy}, turned ? ROWS : COLS, turned ? COLS : ROWS,
                    turned ? new double[] {1, 2} : new double[] {2, 1}, origin, false, false, true, false);
        }
    }

    private static Attributes segDataset(Seg s, String frameOfReference) {
        Attributes ds = new Attributes();
        ds.setString(Tag.SOPClassUID, VR.UI, "1.2.840.10008.5.1.4.1.1.66.4");
        ds.setString(Tag.SOPInstanceUID, VR.UI, UIDUtils.createUID());
        ds.setString(Tag.FrameOfReferenceUID, VR.UI, s.otherSpace() ? UIDUtils.createUID() : frameOfReference);
        ds.setInt(Tag.Rows, VR.US, s.rows());
        ds.setInt(Tag.Columns, VR.US, s.cols());
        ds.setInt(Tag.BitsAllocated, VR.US, 8);
        ds.setInt(Tag.BitsStored, VR.US, 8);
        ds.setInt(Tag.NumberOfFrames, VR.IS, NZ);
        Attributes shared = new Attributes();
        ds.newSequence(Tag.SharedFunctionalGroupsSequence, 1).add(shared);
        if (s.geometry()) {
            Attributes orientation = new Attributes();
            orientation.setDouble(Tag.ImageOrientationPatient, VR.DS, s.x()[0], s.x()[1], 0, s.y()[0], s.y()[1], 0);
            shared.newSequence(Tag.PlaneOrientationSequence, 1).add(orientation);
            if (!s.perFrameSpacing()) measures(shared, s);
        }
        Sequence frames = ds.newSequence(Tag.PerFrameFunctionalGroupsSequence, NZ);
        byte[] px = new byte[s.cols() * s.rows() * NZ];
        for (int z = 0; z < NZ; z++) {
            Attributes f = new Attributes();
            Attributes id = new Attributes();
            id.setInt(Tag.ReferencedSegmentNumber, VR.US, 1);
            f.newSequence(Tag.SegmentIdentificationSequence, 1).add(id);
            if (s.geometry()) {
                Attributes position = new Attributes();
                position.setDouble(Tag.ImagePositionPatient, VR.DS, s.origin()[0], s.origin()[1], z * 3.0);
                f.newSequence(Tag.PlanePositionSequence, 1).add(position);
                if (s.perFrameSpacing()) measures(f, s);
            }
            frames.add(f);
            for (int r = 0; r < s.rows(); r++) {
                for (int c = 0; c < s.cols(); c++) {
                    double x = s.origin()[0] + c * s.spacing()[1] * s.x()[0] + r * s.spacing()[0] * s.y()[0];
                    double y = s.origin()[1] + c * s.spacing()[1] * s.x()[1] + r * s.spacing()[0] * s.y()[1];
                    int col = (int) Math.floor(x + 0.5 + 1e-9);
                    int row = (int) Math.floor(y / 2 + 0.5 + 1e-9);
                    boolean on = col >= 0 && row >= 0 && col < COLS && row < ROWS && TRUTH.contains(row * COLS + col);
                    if (on || s.fill()) px[(z * s.rows() + r) * s.cols() + c] = 1;
                }
            }
        }
        ds.setBytes(Tag.PixelData, VR.OB, px);
        return ds;
    }

    private static void measures(Attributes group, Seg s) {
        Attributes m = new Attributes();
        m.setDouble(Tag.PixelSpacing, VR.DS, s.spacing());
        group.newSequence(Tag.PixelMeasuresSequence, 1).add(m);
    }

    private static RadiomicsMapEngine.LoadedVolume load(Path dir, Seg s) throws Exception {
        return load(dir, s, l -> l);
    }

    private static RadiomicsMapEngine.LoadedVolume load(Path dir, Seg s, UnaryOperator<SeriesLayout> mask) throws Exception {
        DicomStorageService storage = mock(DicomStorageService.class);
        String forUid = UIDUtils.createUID();
        List<SeriesLayout.Cell> cells = new ArrayList<>();
        List<SeriesLayout.ZSpatial> spatial = new ArrayList<>();
        for (int z = 0; z < NZ; z++) {
            String sop = UIDUtils.createUID();
            Attributes ds = new Attributes();
            ds.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
            ds.setString(Tag.SOPInstanceUID, VR.UI, sop);
            ds.setInt(Tag.Rows, VR.US, ROWS);
            ds.setInt(Tag.Columns, VR.US, COLS);
            ds.setInt(Tag.BitsAllocated, VR.US, 16);
            ds.setInt(Tag.BitsStored, VR.US, 16);
            ds.setInt(Tag.HighBit, VR.US, 15);
            ds.setInt(Tag.PixelRepresentation, VR.US, 0);
            ds.setInt(Tag.SamplesPerPixel, VR.US, 1);
            ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
            ds.setBytes(Tag.PixelData, VR.OW, new byte[COLS * ROWS * 2]);
            File file = dir.resolve(z + ".dcm").toFile();
            try (DicomOutputStream out = new DicomOutputStream(file)) {
                out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
            }
            when(storage.resolveInstanceFile(sop)).thenReturn(file.toPath());
            cells.add(new SeriesLayout.Cell(0, z, 0, sop, -1));
            spatial.add(new SeriesLayout.ZSpatial(z, new double[] {0, 0, z * 3.0}));
        }
        when(storage.seriesLayout("st", "img")).thenReturn(new SeriesLayout(NZ, 1, 1, null, null, cells,
                new double[] {1, 0, 0, 0, 1, 0}, 2, 1, COLS, ROWS, spatial, forUid,
                new SeriesLayout.PixelFormat(16, 0, 1, 1.0, 0.0), null));
        Attributes seg = segDataset(s, forUid);
        when(storage.seriesLayout("st", "seg")).thenReturn(mask.apply(SegFrameExpander.layout(List.of(seg))));
        when(storage.frameDicom(anyString(), anyInt()))
                .thenAnswer(i -> SegFrameExpander.extractFrame(seg, i.<Integer>getArgument(1)));
        RadiomicsMapEngine engine = new RadiomicsMapEngine(storage, null, null);
        return engine.load("st", "img", 0, 0, "seg", 0, 1, Map.of());
    }

    private static Set<Integer> painted(RadiomicsMapEngine.LoadedVolume vol, int z) {
        byte[] px = (byte[]) vol.mask().getStack().getProcessor(z + 1).getPixels();
        Set<Integer> out = new TreeSet<>();
        for (int i = 0; i < px.length; i++) if (px[i] != 0) out.add(i);
        return out;
    }

    private static void assertTruth(Path dir, Seg s) throws Exception {
        RadiomicsMapEngine.LoadedVolume vol = load(dir, s);
        for (int z = 0; z < NZ; z++) assertEquals(TRUTH, painted(vol, z));
    }

    private static String refusal(Path dir, Seg s) {
        return assertThrows(IllegalArgumentException.class, () -> load(dir, s)).getMessage();
    }

    @Test
    void quarterTurnsAndFlipsMatchPixelByPixel(@TempDir Path dir) throws Exception {
        double[][] turns = {{1, 0, 0, 1}, {0, -1, 1, 0}, {-1, 0, 0, -1}, {0, 1, -1, 0},
                {-1, 0, 0, 1}, {1, 0, 0, -1}, {0, 1, 1, 0}, {0, -1, -1, 0}};
        for (double[] t : turns) assertTruth(dir, Seg.of(t[0], t[1], t[2], t[3]));
    }

    @Test
    void spacingWrittenPerFrameIsUsed(@TempDir Path dir) throws Exception {
        Seg t = Seg.of(0, 1, 1, 0);
        assertTruth(dir, new Seg(t.x(), t.y(), t.cols(), t.rows(), t.spacing(), t.origin(), true, false, true, false));
    }

    @Test
    void obliquePlaneIsRefused(@TempDir Path dir) {
        double c = Math.cos(0.5), s = Math.sin(0.5);
        Seg seg = new Seg(new double[] {c, s}, new double[] {-s, c}, COLS, ROWS, new double[] {2, 1},
                new double[] {0, 0}, false, false, true, true);
        assertTrue(refusal(dir, seg).contains("斜め"));
    }

    @Test
    void differentGridInAnotherFrameOfReferenceIsRefused(@TempDir Path dir) {
        Seg t = Seg.of(0, -1, 1, 0);
        Seg seg = new Seg(t.x(), t.y(), t.cols(), t.rows(), t.spacing(), t.origin(), false, true, true, false);
        assertTrue(refusal(dir, seg).contains("基準座標系"));
    }

    @Test
    void sameGridInAnotherFrameOfReferenceIsStillPlaced(@TempDir Path dir) throws Exception {
        Seg t = Seg.of(1, 0, 0, 1);
        assertTruth(dir, new Seg(t.x(), t.y(), t.cols(), t.rows(), t.spacing(), t.origin(), false, true, true, false));
    }

    @Test
    void paintOutsideTheImageIsRefused(@TempDir Path dir) {
        Seg seg = new Seg(new double[] {1, 0}, new double[] {0, 1}, COLS, ROWS, new double[] {4, 2},
                new double[] {0, 0}, false, false, true, true);
        assertTrue(refusal(dir, seg).contains("外"));
    }

    @Test
    void differentSizeWithoutGeometryIsRefused(@TempDir Path dir) {
        Seg seg = new Seg(new double[] {1, 0}, new double[] {0, 1}, COLS / 2, ROWS / 2, new double[] {4, 2},
                new double[] {0, 0}, false, false, false, true);
        assertTrue(refusal(dir, seg).contains("大きさ"));
    }

    /** 時相を持つマスク（nT=2）に差し替える。{@code times} の順に同じ面を並べ、2 番目以降は存在しないフレーム。 */
    private static SeriesLayout timed(SeriesLayout l, int... times) {
        List<SeriesLayout.Cell> cells = new ArrayList<>();
        for (int k = 0; k < times.length; k++) {
            for (SeriesLayout.Cell c : l.cells()) {
                cells.add(new SeriesLayout.Cell(c.c(), c.z(), times[k], c.sopInstanceUid(), k == 0 ? c.frame() : 9999));
            }
        }
        return new SeriesLayout(l.nZ(), l.nC(), 2, l.cDimension(), l.tDimension(), cells, l.imageOrientationPatient(),
                l.pixelSpacingRow(), l.pixelSpacingCol(), l.imageWidth(), l.imageHeight(), l.zSpatial(), l.frameOfReferenceUID(),
                l.pixelFormat(), l.axes());
    }

    @Test
    void aTimedMaskUsesOnlyTheImageTimePoint(@TempDir Path dir) throws Exception {
        Seg s = Seg.of(1, 0, 0, 1);
        RadiomicsMapEngine.LoadedVolume vol = load(dir, s, l -> timed(l, 0, 1));
        for (int z = 0; z < NZ; z++) assertEquals(TRUTH, painted(vol, z));
        String why = assertThrows(IllegalArgumentException.class, () -> load(dir, s, l -> timed(l, 1))).getMessage();
        assertTrue(why.contains("時相"));
    }
}
