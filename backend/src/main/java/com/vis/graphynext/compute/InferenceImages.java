/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.io.DicomInputStream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

/** 推論サーバーへ送る画像のファイルを作る（匿名化は {@link ComputeDatasetService}）。まだ送らない。 */
@Component
@Profile("standalone")
class InferenceImages {

    private static final Logger log = LoggerFactory.getLogger(InferenceImages.class);

    /**
     * @param file 送る本文（nnInteractive は配列形式、MONAI Label は NIfTI）
     */
    record Prepared(Path file, long bytes, String sha256, String format, InferenceGrid grid, int instances,
                    int burnedInstances, String modality, List<String> sliceSopUids) {
        void delete() {
            try {
                Files.deleteIfExists(file);
                Files.deleteIfExists(file.getParent());
            } catch (IOException ignored) {
                // 一時フォルダ。起動時の掃除（graphy-compute-*）でも消える
            }
        }
    }

    private final ComputeDatasetService datasets;
    private final DicomInstanceRepository instances;
    private final StorageLayout layout;

    InferenceImages(ComputeDatasetService datasets, DicomInstanceRepository instances, StorageLayout layout) {
        this.layout = layout;
        this.datasets = datasets;
        this.instances = instances;
    }

    Prepared prepare(String studyUid, String seriesUid, String serverKind) {
        ComputeDatasetService.InferenceVolume v = datasets.assembleForInference(studyUid, seriesUid);
        VolumeAssembler va = v.assembler();
        InferenceGrid grid = grid(va, v.assembled());
        boolean nn = InferenceServerRegistry.NNINTERACTIVE.equals(serverKind);
        try {
            Path dir = Files.createTempDirectory("graphy-compute-");
            Path file = dir.resolve(nn ? "image.nnia" : "image.nii.gz");
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            try (OutputStream out = new DigestOutputStream(
                    new BufferedOutputStream(Files.newOutputStream(file), 1 << 16), sha)) {
                if (nn) {
                    writeArray(out, va, v.assembled().sorted(), grid);
                } else {
                    NiftiWriter.write(out, va, v.assembled());
                }
            }
            return new Prepared(file, Files.size(file), HexFormat.of().formatHex(sha.digest()),
                    nn ? "nnia" : "nifti", grid, v.instances(), v.burnedInstances(), v.modality(),
                    sliceSopUids(studyUid, seriesUid, grid));
        } catch (VolumeAssembler.UnsupportedLayout e) {
            throw new ComputeDatasetService.DatasetRefused(e.getMessage(), null);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 格子のスライスごとの<b>元の</b> SOP Instance UID（点・箱を元の画像へ書くときに使う。本体の中だけの対応で、
     * サーバーへは送らない）。位置で突き合わせ、分からないスライス（多フレームなど）は null。
     */
    private List<String> sliceSopUids(String studyUid, String seriesUid, InferenceGrid g) {
        String[] out = new String[g.dims()[2]];
        double[] s = g.sliceStep();
        double len2 = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
        for (DicomInstance inst : instances.findBySeries(studyUid, seriesUid)) {
            Path file = layout.localPath(inst); // 索引の値は保管庫からの相対パス
            if (file == null) {
                continue;
            }
            try (DicomInputStream in = new DicomInputStream(file.toFile())) {
                Attributes ds = in.readDatasetUntilPixelData();
                double[] p = com.vis.graphynext.dicom.FunctionalGroupValues.imagePosition(ds);
                if (p == null || p.length != 3) {
                    continue;
                }
                double[] d = {p[0] - g.ipp()[0], p[1] - g.ipp()[1], p[2] - g.ipp()[2]};
                double k = (d[0] * s[0] + d[1] * s[1] + d[2] * s[2]) / len2;
                int i = (int) Math.round(k);
                if (i >= 0 && i < out.length && Math.abs(k - i) < 0.01) {
                    out[i] = ds.getString(Tag.SOPInstanceUID);
                }
            } catch (IOException | IllegalArgumentException e) {
                log.debug("[inference] cannot read the position of an instance: {}", e.toString());
            }
        }
        return java.util.Arrays.asList(out);
    }

    static InferenceGrid grid(VolumeAssembler va, VolumeAssembler.Assembled a) {
        if (!a.spatial() || a.normal() == null || !(a.dx() > 0) || !(a.dy() > 0)) {
            throw new ComputeDatasetService.DatasetRefused("no-geometry", null);
        }
        List<VolumeAssembler.Slice> s = a.sorted();
        int n = s.size();
        double[] p0 = s.get(0).ipp();
        double[] step = new double[3];
        if (n > 1) {
            double[] pl = s.get(n - 1).ipp();
            for (int i = 0; i < 3; i++) {
                step[i] = (pl[i] - p0[i]) / (n - 1);
            }
        } else {
            // 1 枚だけ: NIfTI の書き出しと同じ決め方
            double t = va.sliceStepMm() > 0 ? va.sliceStepMm() : 1.0;
            for (int i = 0; i < 3; i++) {
                step[i] = a.normal()[i] * t;
            }
        }
        double len = Math.sqrt(step[0] * step[0] + step[1] * step[1] + step[2] * step[2]);
        return new InferenceGrid(new int[]{va.cols(), va.rows(), n}, new double[]{a.dx(), a.dy(), len},
                p0.clone(), va.iop().clone(), step);
    }

    /** [1, z, y, x]。すべて整数で 16bit に収まれば int16（値は変わらない）、そうでなければ float32。 */
    private static void writeArray(OutputStream out, VolumeAssembler va, List<VolumeAssembler.Slice> slices,
                                   InferenceGrid grid) throws IOException {
        int n = grid.dims()[0] * grid.dims()[1];
        ByteBuffer f = ByteBuffer.allocate(n * 4).order(ByteOrder.LITTLE_ENDIAN);
        boolean int16 = true;
        for (VolumeAssembler.Slice s : slices) {
            f.clear();
            va.putFloats(s, f);
            for (int i = 0; i < n && int16; i++) {
                float v = f.getFloat(i * 4);
                int16 = v == (short) v; // NaN・小数・範囲外はここで外れる
            }
            if (!int16) {
                break;
            }
        }
        int item = int16 ? 2 : 4;
        BlosArrays.Writer w = new BlosArrays.Writer(out, int16 ? "int16" : "float32",
                new long[]{1, grid.dims()[2], grid.dims()[1], grid.dims()[0]}, (long) grid.voxels() * item, item);
        ByteBuffer sh = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN);
        for (VolumeAssembler.Slice s : slices) {
            f.clear();
            va.putFloats(s, f);
            if (int16) {
                sh.clear();
                for (int i = 0; i < n; i++) {
                    sh.putShort((short) f.getFloat(i * 4));
                }
                w.write(sh.array(), n * 2);
            } else {
                w.write(f.array(), n * 4);
            }
        }
        w.finish();
    }
}
