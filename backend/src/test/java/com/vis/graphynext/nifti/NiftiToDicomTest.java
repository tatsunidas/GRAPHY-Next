/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.nifti;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPOutputStream;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * NIfTI → DICOM 変換のテスト。
 *
 * <p>ヘッダを自前で組み立てた合成ファイルで、**幾何・次元・画素・メタデータの写し**を数値で確認する。
 */
class NiftiToDicomTest {

    /** NIfTI-1 のヘッダ＋データを組み立てる。 */
    private static byte[] nifti1(int nx, int ny, int nz, int nt, int datatype, int bitpix,
            double[] pixdim, double[] srowX, double[] srowY, double[] srowZ, int sformCode,
            byte[] data) {
        ByteBuffer b = ByteBuffer.allocate(352 + data.length).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(0, 348);
        short dims = (short) (nt > 1 ? 4 : 3);
        b.putShort(40, dims);
        b.putShort(42, (short) nx);
        b.putShort(44, (short) ny);
        b.putShort(46, (short) nz);
        b.putShort(48, (short) Math.max(1, nt));
        b.putShort(50, (short) 1);
        b.putShort(70, (short) datatype);
        b.putShort(72, (short) bitpix);
        for (int i = 0; i < pixdim.length && i < 8; i++) {
            b.putFloat(76 + i * 4, (float) pixdim[i]);
        }
        b.putFloat(108, 352f); // vox_offset
        b.putFloat(112, 1f); // scl_slope
        b.putFloat(116, 0f); // scl_inter
        b.put(123, (byte) 2); // xyzt_units = mm
        b.putShort(252, (short) 0); // qform_code
        b.putShort(254, (short) sformCode);
        if (srowX != null) {
            for (int i = 0; i < 4; i++) {
                b.putFloat(280 + i * 4, (float) srowX[i]);
                b.putFloat(296 + i * 4, (float) srowY[i]);
                b.putFloat(312 + i * 4, (float) srowZ[i]);
            }
        }
        b.position(352);
        b.put(data);
        return b.array();
    }

    private static byte[] int16Data(int voxels, int seedBase) {
        ByteBuffer d = ByteBuffer.allocate(voxels * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < voxels; i++) {
            d.putShort((short) (seedBase + i));
        }
        return d.array();
    }

    private static List<Attributes> convert(Path file, NiftiToDicom.Options opts) throws IOException {
        List<Attributes> out = new ArrayList<>();
        NiftiToDicom.convert(file, opts, (ds, tsuid) -> out.add(new Attributes(ds)));
        return out;
    }

    private static NiftiToDicom.Options opts() {
        return new NiftiToDicom.Options("MR", "P1", "TEST^PATIENT", "", "", "20260811",
                "study", "series", 1, null, null, Map.of());
    }

    @Test
    void 展開すると1フレーム1インスタンスになる() throws IOException, Exception {
        int nx = 4;
        int ny = 3;
        int nz = 2;
        int nt = 5;
        byte[] bytes = nifti1(nx, ny, nz, nt, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 2.0, 2.0, 5.0, 0.04, 0, 0, 0 },
                new double[] { 2, 0, 0, 10 }, new double[] { 0, 2, 0, 20 }, new double[] { 0, 0, 5, 30 }, 1,
                int16Data(nx * ny * nz * nt, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);

        List<Attributes> frames = convert(f, opts());
        assertThat(frames).hasSize(nz * nt);
        assertThat(frames.get(0).getInt(Tag.Rows, 0)).isEqualTo(ny);
        assertThat(frames.get(0).getInt(Tag.Columns, 0)).isEqualTo(nx);
        // 時相は TemporalPositionIndex と TriggerTime に入る（本体の ZCT 判定がこれを見る）
        assertThat(frames.get(0).getInt(Tag.TemporalPositionIndex, -1)).isEqualTo(1);
        assertThat(frames.get(nz).getInt(Tag.TemporalPositionIndex, -1)).isEqualTo(2);
        assertThat(frames.get(0).getInt(Tag.NumberOfTemporalPositions, -1)).isEqualTo(nt);
        // pixdim[4]=0.04 秒 → 1 時相あたり 40 ms（pixdim は float なので誤差を許容）
        assertThat(frames.get(nz).getDouble(Tag.TriggerTime, -1))
                .isCloseTo(40.0, org.assertj.core.data.Offset.offset(0.001));
        // InstanceNumber は通し番号
        assertThat(frames.get(0).getInt(Tag.InstanceNumber, -1)).isEqualTo(1);
        assertThat(frames.get(frames.size() - 1).getInt(Tag.InstanceNumber, -1)).isEqualTo(nz * nt);
    }

    @Test
    void sform_から_IOP_と_IPP_を作る_RAS_から_LPS_へ反転する() throws IOException, Exception {
        // 単純な軸位断（RAS）: x=+2mm/voxel, y=+2mm/voxel, z=+5mm/slice、原点 (10,20,30)
        byte[] bytes = nifti1(4, 4, 3, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 2, 2, 5, 0, 0, 0, 0 },
                new double[] { 2, 0, 0, 10 }, new double[] { 0, 2, 0, 20 }, new double[] { 0, 0, 5, 30 }, 1,
                int16Data(4 * 4 * 3, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        double[] iop = frames.get(0).getDoubles(Tag.ImageOrientationPatient);
        // RAS→LPS で x/y が反転し、さらに面内を標準の向き（行は左へ・列は後ろへ）へ反転する。
        assertThat(iop).containsExactly(1.0, 0.0, 0.0, 0.0, 1.0, 0.0);
        double[] ipp0 = frames.get(0).getDoubles(Tag.ImagePositionPatient);
        assertThat(ipp0).containsExactly(-16.0, -26.0, 30.0);
        // スライスが進むと z が 5mm ずつ動く
        assertThat(frames.get(1).getDoubles(Tag.ImagePositionPatient)[2]).isEqualTo(35.0);
        assertThat(frames.get(0).getDouble(Tag.SpacingBetweenSlices, 0)).isEqualTo(5.0);
        // 面内間隔は [行方向, 列方向] の順
        assertThat(frames.get(0).getDoubles(Tag.PixelSpacing)).containsExactly(2.0, 2.0);
    }

    @Test
    void RAS_の軸位断は面内を標準の向きへ並べ替えて_IOP_を単位行列にする() throws IOException, Exception {
        // RAS+（i は右へ・j は前へ）の素直な NIfTI。そのまま書くと IOP が (-1,0,0,0,-1,0) になり、
        // 行 0 が患者の後ろ側＝画面で 180° 回った向きに見える。標準（行は左へ・列は後ろへ）へ補間なしで反転する。
        int nx = 4;
        int ny = 3;
        byte[] bytes = nifti1(nx, ny, 2, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 2, 2, 5, 0, 0, 0, 0 },
                new double[] { 2, 0, 0, 10 }, new double[] { 0, 2, 0, 20 }, new double[] { 0, 0, 5, 30 }, 1,
                int16Data(nx * ny * 2, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        assertThat(frames.get(0).getDoubles(Tag.ImageOrientationPatient)).containsExactly(1.0, 0.0, 0.0, 0.0, 1.0, 0.0);
        // 元の (i=0,j=0) は最も右・最も前。LPS では x=-10, y=-20。反転後の原点は反対の端（i=3, j=2）。
        assertThat(frames.get(0).getDoubles(Tag.ImagePositionPatient)).containsExactly(-16.0, -24.0, 30.0);
        // 画素: 元の値 = i + nx*j。DICOM の (列 c, 行 r) は元の (i=nx-1-c, j=ny-1-r)。
        java.nio.ShortBuffer px = ByteBuffer.wrap(frames.get(0).getSafeBytes(Tag.PixelData))
                .order(ByteOrder.LITTLE_ENDIAN).asShortBuffer();
        for (int r = 0; r < ny; r++) {
            for (int c = 0; c < nx; c++) {
                int i = nx - 1 - c;
                int j = ny - 1 - r;
                assertThat((int) px.get(r * nx + c)).as("c=%d r=%d", c, r).isEqualTo(i + nx * j);
            }
        }
    }

    @Test
    void sform_が単位行列でスケールを持たなければ_pixdim_の実寸を採る() throws IOException, Exception {
        // EMIDEC（LGE 公開データ）の実物と同じ形: sform_code=2 だが srow は ±1 の向きだけで、
        // 実寸は pixdim 側（面内 1.5625 mm・スライス 10 mm）。そのまま使うと
        // スライス間隔が 1 mm になり容積が 10 倍狂う。
        byte[] bytes = nifti1(4, 4, 3, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 1.5625, 1.5625, 10, 0, 0, 0, 0 },
                new double[] { -1, 0, 0, 0 }, new double[] { 0, -1, 0, 0 }, new double[] { 0, 0, 1, 0 }, 2,
                int16Data(4 * 4 * 3, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        assertThat(frames.get(0).getDouble(Tag.SpacingBetweenSlices, 0)).isEqualTo(10.0);
        assertThat(frames.get(0).getDouble(Tag.SliceThickness, 0)).isEqualTo(10.0);
        assertThat(frames.get(0).getDoubles(Tag.PixelSpacing)).containsExactly(1.5625, 1.5625);
        // スライスが進むと 10 mm ずつ動く（1 mm ではない）
        double z0 = frames.get(0).getDoubles(Tag.ImagePositionPatient)[2];
        double z1 = frames.get(1).getDoubles(Tag.ImagePositionPatient)[2];
        assertThat(z1 - z0).isEqualTo(10.0);
    }

    @Test
    void sform_が実寸を持つファイルは_pixdim_で上書きしない() throws IOException, Exception {
        // srow が 2mm/5mm のスケールを持ち、pixdim と一致している通常のファイル。
        byte[] bytes = nifti1(4, 4, 2, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 2, 2, 5, 0, 0, 0, 0 },
                new double[] { 2, 0, 0, 0 }, new double[] { 0, 2, 0, 0 }, new double[] { 0, 0, 5, 0 }, 1,
                int16Data(4 * 4 * 2, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());
        assertThat(frames.get(0).getDouble(Tag.SpacingBetweenSlices, 0)).isEqualTo(5.0);
    }

    @Test
    void 幾何が無いファイルは合成したことを画像に残す() throws IOException, Exception {
        byte[] bytes = nifti1(4, 4, 2, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 1.5, 1.5, 8, 0, 0, 0, 0 }, null, null, null, 0,
                int16Data(4 * 4 * 2, 0));
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        assertThat(frames.get(0).getString(Tag.ImageComments)).contains("synthesized");
        assertThat(frames.get(0).getString(Tag.DerivationDescription)).contains("pixdim");
        // 合成でも面内間隔は正しい（mm を捏造しているのは向きだけ）
        assertThat(frames.get(0).getDoubles(Tag.PixelSpacing)).containsExactly(1.5, 1.5);
        assertThat(frames.get(0).getDouble(Tag.SpacingBetweenSlices, 0)).isEqualTo(8.0);
    }

    @Test
    void 左手系は面内を標準の向きへそろえて右手系に直す() throws IOException, Exception {
        // y 方向を負にすると LPS 変換後に左手系になる（j は後ろへ進むので行は標準、i は右へ進むので左右を反転する）
        byte[] bytes = nifti1(2, 2, 1, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 1, 1, 1, 0, 0, 0, 0 },
                new double[] { 1, 0, 0, 0 }, new double[] { 0, -1, 0, 0 }, new double[] { 0, 0, 1, 0 }, 1,
                new byte[] { 1, 0, 2, 0, 3, 0, 4, 0 }); // [1,2 / 3,4]
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        // 左右の反転で各行の中が入れ替わる（[1,2 / 3,4] → [2,1 / 4,3]）
        byte[] px = frames.get(0).getBytes(Tag.PixelData);
        short[] shorts = new short[4];
        ByteBuffer.wrap(px).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(shorts);
        assertThat(shorts).containsExactly((short) 2, (short) 1, (short) 4, (short) 3);
    }

    @Test
    void 整数でない_float32_は_Parametric_Map_の_32bit_float_で正確に入る() throws IOException, Exception {
        int voxels = 4 * 4 * 2;
        ByteBuffer d = ByteBuffer.allocate(voxels * 4).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < voxels; i++) {
            d.putFloat(i * 0.5f); // 0.0 〜 15.5
        }
        byte[] bytes = nifti1(4, 4, 2, 1, NiftiHeader.DT_FLOAT32, 32,
                new double[] { 1, 1, 1, 1, 0, 0, 0, 0 },
                new double[] { -1, 0, 0, 0 }, new double[] { 0, -1, 0, 0 }, new double[] { 0, 0, 1, 0 }, 1,
                d.array());
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        List<Attributes> frames = convert(f, opts());

        Attributes first = frames.get(0);
        assertThat(first.getString(Tag.SOPClassUID)).isEqualTo(UID.ParametricMapStorage);
        assertThat(first.getInt(Tag.BitsAllocated, 0)).isEqualTo(32);
        // 1 インスタンス 1 フレーム（fw/nifti-import.md §3.1）
        assertThat(first.getInt(Tag.NumberOfFrames, 0)).isEqualTo(1);
        // 規格の Type 1・2（検査器 dicom-validator で欠落が出ていたもの）
        assertThat(first.getString(Tag.ContentQualification)).isEqualTo("RESEARCH");
        assertThat(first.getString(Tag.BurnedInAnnotation)).isEqualTo("NO");
        assertThat(first.getString(Tag.RecognizableVisualFeatures)).isEqualTo("YES");
        assertThat(first.getString(Tag.LossyImageCompression)).isEqualTo("00");
        assertThat(first.contains(Tag.AcquisitionContextSequence)).isTrue();
        assertThat(first.contains(Tag.ConversionType)).isFalse();
        for (int t : new int[] { Tag.PositionReferenceIndicator, Tag.StudyTime, Tag.AccessionNumber,
                Tag.ReferringPhysicianName, Tag.StudyID }) {
            assertThat(first.contains(t)).as(org.dcm4che3.util.TagUtils.toString(t)).isTrue();
        }
        dumpForValidator(first, "nifti-pm.dcm");
        float[] v = new float[16];
        ByteBuffer.wrap(first.getBytes(Tag.FloatPixelData)).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(v);
        assertThat(v[3]).isEqualTo(1.5f);
    }

    @Test
    void gzip_でも読める() throws IOException, Exception {
        byte[] bytes = nifti1(2, 2, 1, 1, NiftiHeader.DT_INT16, 16,
                new double[] { 1, 1, 1, 1, 0, 0, 0, 0 },
                new double[] { 1, 0, 0, 0 }, new double[] { 0, 1, 0, 0 }, new double[] { 0, 0, 1, 0 }, 1,
                int16Data(4, 7));
        Path f = Files.createTempFile("t", ".nii.gz");
        try (ByteArrayOutputStream bos = new ByteArrayOutputStream();
                GZIPOutputStream gz = new GZIPOutputStream(bos)) {
            gz.write(bytes);
            gz.finish();
            Files.write(f, bos.toByteArray());
        }
        assertThat(convert(f, opts())).hasSize(1);
    }

    @Test
    void 未対応のデータ型は理由を添えて失敗する() throws IOException {
        byte[] bytes = nifti1(2, 2, 1, 1, 1536 /* float128 */, 128,
                new double[] { 1, 1, 1, 1, 0, 0, 0, 0 },
                new double[] { 1, 0, 0, 0 }, new double[] { 0, 1, 0, 0 }, new double[] { 0, 0, 1, 0 }, 1,
                new byte[64]);
        Path f = Files.createTempFile("t", ".nii");
        Files.write(f, bytes);
        assertThatThrownBy(() -> convert(f, opts()))
                .isInstanceOf(IOException.class)
                .hasMessageContaining("datatype=1536");
    }

    @Test
    void NIfTI_でないファイルは弾く(@TempDir Path dir) throws IOException {
        Path f = dir.resolve("x.nii");
        Files.write(f, new byte[400]);
        assertThatThrownBy(() -> NiftiToDicom.readHeader(f))
                .isInstanceOf(IOException.class)
                .hasMessageContaining("NIfTI ではありません");
    }

    @Test
    void モダリティに応じた_SOP_クラスを選ぶ() {
        assertThat(NiftiToDicom.sopClassOf("CT")).isEqualTo(UID.CTImageStorage);
        assertThat(NiftiToDicom.sopClassOf("PT")).isEqualTo(UID.PositronEmissionTomographyImageStorage);
        assertThat(NiftiToDicom.sopClassOf(null)).isEqualTo(UID.MRImageStorage);
        assertThat(NiftiToDicom.sopClassOf("なにか")).isEqualTo(UID.MRImageStorage);
    }

    private static void dumpForValidator(Attributes a, String name) throws IOException {
        String dir = System.getProperty("pm.dump.dir");
        if (dir == null) {
            return;
        }
        try (org.dcm4che3.io.DicomOutputStream out = new org.dcm4che3.io.DicomOutputStream(new java.io.File(dir, name))) {
            out.writeDataset(a.createFileMetaInformation(UID.ExplicitVRLittleEndian), a);
        }
    }
}
