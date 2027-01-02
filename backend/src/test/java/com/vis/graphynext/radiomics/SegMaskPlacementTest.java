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

    // ───────────── 位置だけがずれた SEG（面内の単位は画素。列 1 画素 = 1 mm、行 1 画素 = 2 mm） ─────────────

    /** 向き・大きさ・間隔はそのままで、格子の原点を右へ {@code right}・下へ {@code down} 画素ずらした SEG。 */
    private static Seg shifted(Seg t, double right, double down, boolean otherSpace) {
        double[] origin = {t.origin()[0] + right, t.origin()[1] + down * 2};
        return new Seg(t.x(), t.y(), t.cols(), t.rows(), t.spacing(), origin, false, otherSpace, true, false);
    }

    @Test
    void wholePixelShiftIsRealignedAndRecorded(@TempDir Path dir) throws Exception {
        // {右, 下}。塗りは患者座標で同じ所に作るので、そろえれば元の画素に戻る
        int[][] shifts = {{1, 1}, {-1, -1}, {2, 0}, {0, -1}};
        for (int[] d : shifts) {
            RadiomicsMapEngine.LoadedVolume vol = load(dir, shifted(Seg.of(1, 0, 0, 1), d[0], d[1], false));
            for (int z = 0; z < NZ; z++) assertEquals(TRUTH, painted(vol, z));
            assertEquals(List.of(new MaskShift(d[0], d[1], d[0], d[1] * 2)), vol.maskShifts());
        }
    }

    @Test
    void shiftOfATurnedPlaneIsMeasuredInImageAxes(@TempDir Path dir) throws Exception {
        for (double[] t : new double[][] {{-1, 0, 0, -1}, {0, -1, 1, 0}, {0, 1, 1, 0}}) {
            RadiomicsMapEngine.LoadedVolume vol = load(dir, shifted(Seg.of(t[0], t[1], t[2], t[3]), 1, -1, false));
            for (int z = 0; z < NZ; z++) assertEquals(TRUTH, painted(vol, z));
            assertEquals(List.of(new MaskShift(1, -1, 1, -2)), vol.maskShifts());
        }
    }

    @Test
    void anUnshiftedMaskRecordsNothing(@TempDir Path dir) throws Exception {
        assertEquals(List.of(), load(dir, Seg.of(1, 0, 0, 1)).maskShifts());
        assertEquals(List.of(), load(dir, Seg.of(0, -1, 1, 0)).maskShifts());
    }

    @Test
    void fractionalShiftIsRefused(@TempDir Path dir) {
        String right = refusal(dir, shifted(Seg.of(1, 0, 0, 1), 0.5, 0, false));
        assertTrue(right.contains("右へ 0.50 画素のずれ") && right.contains("整数個"), right);
        String up = refusal(dir, shifted(Seg.of(1, 0, 0, 1), 0, -0.25, false));
        assertTrue(up.contains("上へ 0.25 画素"), up);
        String turned = refusal(dir, shifted(Seg.of(0, -1, 1, 0), -1.5, 0, false));
        assertTrue(turned.contains("左へ 1.50 画素"), turned);
    }

    @Test
    void shiftInAnotherFrameOfReferenceIsRefused(@TempDir Path dir) {
        for (double right : new double[] {1, 0.5}) {
            String why = refusal(dir, shifted(Seg.of(1, 0, 0, 1), right, 0, true));
            assertTrue(why.contains("位置がずれていて") && why.contains("基準座標系"), why);
        }
    }

    @Test
    void shiftThatPushesPaintOutsideIsRefused(@TempDir Path dir) {
        // 全面を塗った SEG を 1 画素ずらすと、端の列が画像の外に出る
        Seg t = Seg.of(1, 0, 0, 1);
        Seg seg = new Seg(t.x(), t.y(), t.cols(), t.rows(), t.spacing(), new double[] {1, 0}, false, false, true, true);
        assertTrue(refusal(dir, seg).contains("外"));
    }

    /** マスクの面の位置を、法線方向（z）へ {@code dz} mm 動かす。 */
    private static SeriesLayout lifted(SeriesLayout l, double dz) {
        List<SeriesLayout.ZSpatial> spatial = l.zSpatial().stream().map(z -> new SeriesLayout.ZSpatial(z.z(), new double[] {
                z.imagePositionPatient()[0], z.imagePositionPatient()[1], z.imagePositionPatient()[2] + dz})).toList();
        return new SeriesLayout(l.nZ(), l.nC(), l.nT(), l.cDimension(), l.tDimension(), l.cells(), l.imageOrientationPatient(),
                l.pixelSpacingRow(), l.pixelSpacingCol(), l.imageWidth(), l.imageHeight(), spatial, l.frameOfReferenceUID(),
                l.pixelFormat(), l.axes());
    }

    @Test
    void aPlaneBetweenTheSlicesIsRefused(@TempDir Path dir) throws Exception {
        Seg s = Seg.of(1, 0, 0, 1);
        for (double dz : new double[] {1.5, -1.5, 0.6}) {
            String why = assertThrows(IllegalArgumentException.class, () -> load(dir, s, l -> lifted(l, dz))).getMessage();
            assertTrue(why.contains("面に垂直な向き"), why);
        }
        // 丸めの誤差の範囲と、1 枚ぶんのずれ（面には重なる。範囲の外の面は使わない）は従来どおり
        assertEquals(TRUTH, painted(load(dir, s, l -> lifted(l, 0.01)), 0));
        RadiomicsMapEngine.LoadedVolume one = load(dir, s, l -> lifted(l, 3.0));
        assertEquals(Set.of(), painted(one, 0));
        assertEquals(TRUTH, painted(one, 1));
    }

    @Test
    void aMaskOnAnotherSlicePitchStillTakesTheNearestPlane(@TempDir Path dir) throws Exception {
        // 画像は 3 mm 間隔、マスクは 3.6 mm 間隔（別のスライス格子。位置だけのずれではないので、最も近い面を使う）
        UnaryOperator<SeriesLayout> coarse = l -> {
            List<SeriesLayout.ZSpatial> spatial = l.zSpatial().stream().map(z -> new SeriesLayout.ZSpatial(z.z(), new double[] {
                    z.imagePositionPatient()[0], z.imagePositionPatient()[1], z.z() * 3.6 + 0.3})).toList();
            return new SeriesLayout(l.nZ(), l.nC(), l.nT(), l.cDimension(), l.tDimension(), l.cells(), l.imageOrientationPatient(),
                    l.pixelSpacingRow(), l.pixelSpacingCol(), l.imageWidth(), l.imageHeight(), spatial, l.frameOfReferenceUID(),
                    l.pixelFormat(), l.axes());
        };
        RadiomicsMapEngine.LoadedVolume vol = load(dir, Seg.of(1, 0, 0, 1), coarse);
        for (int z = 0; z < NZ; z++) assertEquals(TRUTH, painted(vol, z));
    }
}
