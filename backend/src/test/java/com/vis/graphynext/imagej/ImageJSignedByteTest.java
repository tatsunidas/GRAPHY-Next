/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.imagej;

import com.vis.graphynext.anonymize.PixelCodec;
import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.store.CompressedFixtures;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

/**
 * ImageJ 連携: 符号付き 8 bit の白黒画像を、格納値の符号と Rescale どおりの値で渡す。
 * ImageJ の DICOM の読み込みは、これを 1 画素 2 バイトとして読むため使わない。
 * 対照の符号なし 8 bit と 16 bit は、ImageJ の読み込みのまま。
 */
class ImageJSignedByteTest {

    private static final int W = 16;
    private static final int H = 12;

    private final ImageJBridgeService svc = new ImageJBridgeService(null, new PixelCodec(new DicomProperties()));

    /** 画素 i の値。-128〜127 の全域を通る。 */
    private static int value(int frame, int i) {
        return (byte) (i * 3 - 128 + frame * 50);
    }

    private static Attributes image(int bits, int pr, int frames) {
        Attributes a = new Attributes();
        a.setString(Tag.SOPClassUID, VR.UI, UID.SecondaryCaptureImageStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4.5");
        a.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        a.setString(Tag.SeriesInstanceUID, VR.UI, "1.2.3.4");
        a.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME2");
        a.setInt(Tag.SamplesPerPixel, VR.US, 1);
        a.setInt(Tag.Rows, VR.US, H);
        a.setInt(Tag.Columns, VR.US, W);
        a.setInt(Tag.BitsAllocated, VR.US, bits);
        a.setInt(Tag.BitsStored, VR.US, bits);
        a.setInt(Tag.HighBit, VR.US, bits - 1);
        a.setInt(Tag.PixelRepresentation, VR.US, pr);
        if (frames > 1) a.setInt(Tag.NumberOfFrames, VR.IS, frames);
        int bytes = bits / 8;
        byte[] px = new byte[W * H * frames * bytes];
        for (int f = 0; f < frames; f++) {
            for (int i = 0; i < W * H; i++) {
                int at = (f * W * H + i) * bytes;
                px[at] = (byte) value(f, i);
                if (bytes == 2) px[at + 1] = (byte) (value(f, i) >> 8);
            }
        }
        a.setBytes(Tag.PixelData, bits > 8 ? VR.OW : VR.OB, px);
        return a;
    }

    private static Path file(Path dir, Attributes ds, String ts) throws Exception {
        Path f = dir.resolve("a.dcm");
        CompressedFixtures.write(f, ds, ts);
        return f;
    }

    /** ImageJ の画素の値（ImagePlus の校正を通したもの）。 */
    private static void assertValues(ImageJBridgeService.Loaded l, int frame, double slope, double intercept,
            int pr) {
        assertNotNull(l);
        assertEquals(W, l.ip().getWidth());
        assertEquals(H, l.ip().getHeight());
        for (int i = 0; i < W * H; i++) {
            float raw = l.ip().getPixelValue(i % W, i / W);
            if (l.cal() != null && l.cal().calibrated() && !(l.ip() instanceof ij.process.FloatProcessor)) {
                raw = (float) l.cal().getCValue(l.ip().get(i % W, i / W));
            }
            int stored = pr == 1 ? value(frame, i) : value(frame, i) & 0xFF;
            assertEquals(stored * slope + intercept, raw, 1e-4, "画素 " + i);
        }
    }

    @Test
    void signed8BitKeepsItsSign(@TempDir Path dir) throws Exception {
        assertValues(svc.openProcessor(file(dir, image(8, 1, 1), UID.ExplicitVRLittleEndian), 0), 0, 1, 0, 1);
    }

    @Test
    void signed8BitAppliesRescale(@TempDir Path dir) throws Exception {
        Attributes ds = image(8, 1, 1);
        ds.setString(Tag.RescaleSlope, VR.DS, "2.5");
        ds.setString(Tag.RescaleIntercept, VR.DS, "-10");
        assertValues(svc.openProcessor(file(dir, ds, UID.ExplicitVRLittleEndian), 0), 0, 2.5, -10, 1);
    }

    @Test
    void signed8BitUsesBitsStoredForTheSign(@TempDir Path dir) throws Exception {
        Attributes ds = image(8, 1, 1);
        ds.setInt(Tag.BitsStored, VR.US, 6);
        ds.setInt(Tag.HighBit, VR.US, 5);
        byte[] px = new byte[W * H];
        for (int i = 0; i < px.length; i++) px[i] = (byte) (i % 64); // 上位 2 bit は空き
        ds.setBytes(Tag.PixelData, VR.OB, px);
        ImageJBridgeService.Loaded l = svc.openProcessor(file(dir, ds, UID.ExplicitVRLittleEndian), 0);
        for (int i = 0; i < W * H; i++) {
            int v = i % 64 >= 32 ? i % 64 - 64 : i % 64;
            assertEquals(v, l.ip().getPixelValue(i % W, i / W), 0f, "画素 " + i);
        }
    }

    @Test
    void signed8BitBigEndianWords(@TempDir Path dir) throws Exception {
        Attributes le = image(8, 1, 1);
        byte[] px = le.getBytes(Tag.PixelData).clone();
        for (int i = 0; i + 1 < px.length; i += 2) {
            byte t = px[i];
            px[i] = px[i + 1];
            px[i + 1] = t;
        }
        Attributes be = new Attributes(true);
        be.addAll(le);
        be.setBytes(Tag.PixelData, VR.OW, px);
        Path f = dir.resolve("be.dcm");
        try (org.dcm4che3.io.DicomOutputStream out = new org.dcm4che3.io.DicomOutputStream(f.toFile())) {
            out.writeDataset(be.createFileMetaInformation(UID.ExplicitVRBigEndian), be);
        }
        assertValues(svc.openProcessor(f, 0), 0, 1, 0, 1);
    }

    @Test
    void compressedSigned8Bit(@TempDir Path dir) throws Exception {
        PixelCodec codec = new PixelCodec(new DicomProperties());
        Assumptions.assumeTrue(codec.available(), "OpenCV ネイティブが無い環境: " + codec.unavailableReason());
        for (String ts : new String[] { UID.JPEGLSLossless, UID.JPEGLosslessSV1 }) {
            assertValues(svc.openProcessor(compressedSigned(dir.resolve(ts + ".dcm"), ts), 0), 0, 1, 0, 1);
        }
    }

    /**
     * 可逆圧縮の符号付き 8 bit。手元の符号化器は符号付き 8 bit を受け付けないので、同じビット列を符号なしで圧縮してから
     * PixelRepresentation を 1 に書き換える。
     */
    private static Path compressedSigned(Path f, String ts) throws Exception {
        CompressedFixtures.compressed(f, image(8, 0, 1), ts);
        Attributes ds;
        try (org.dcm4che3.io.DicomInputStream in = new org.dcm4che3.io.DicomInputStream(f.toFile())) {
            in.setIncludeBulkData(org.dcm4che3.io.DicomInputStream.IncludeBulkData.YES);
            ds = in.readDataset();
        }
        ds.setInt(Tag.PixelRepresentation, VR.US, 1);
        CompressedFixtures.write(f, ds, ts);
        return f;
    }

    @Test
    void multiFrameSigned8Bit(@TempDir Path dir) throws Exception {
        Attributes ds = image(8, 1, 3);
        ds.setString(Tag.RescaleSlope, VR.DS, "2");
        ds.setString(Tag.RescaleIntercept, VR.DS, "5");
        for (int f = 0; f < 3; f++) {
            // 画面と同じ切り出し（SeriesLayout のフレームを 1 枚の DICOM にする）
            byte[] one = SegFrameExpander.extractFrame(ds, f);
            Path p = dir.resolve("f" + f + ".dcm");
            Files.write(p, one);
            ImageJBridgeService.Loaded l = svc.openProcessor(p, 0);
            Attributes head;
            try (org.dcm4che3.io.DicomInputStream in = new org.dcm4che3.io.DicomInputStream(p.toFile())) {
                head = in.readDataset();
            }
            assertValues(l, f, head.getDouble(Tag.RescaleSlope, 1), head.getDouble(Tag.RescaleIntercept, 0), 1);
        }
        // 切り出さずにファイルを開く経路でも、指定した番号のフレームを読む
        assertValues(svc.openProcessor(file(dir, ds, UID.ExplicitVRLittleEndian), 2), 2, 2, 5, 1);
    }

    @Test
    void monochrome1IsShownInverted(@TempDir Path dir) throws Exception {
        Attributes ds = image(8, 1, 1);
        ds.setString(Tag.PhotometricInterpretation, VR.CS, "MONOCHROME1");
        ImageJBridgeService.Loaded l = svc.openProcessor(file(dir, ds, UID.ExplicitVRLittleEndian), 0);
        assertValues(l, 0, 1, 0, 1);
        org.junit.jupiter.api.Assertions.assertTrue(l.ip().isInvertedLut());
    }

    @Test
    void floatSlicesKeepTheirValuesWhenStackedWithAGapAndIntegerSlices(@TempDir Path dir) throws Exception {
        ImageJBridgeService.Loaded signed =
                svc.openProcessor(file(dir, image(8, 1, 1), UID.ExplicitVRLittleEndian), 0);
        ImageJBridgeService.Loaded s16 =
                svc.openProcessor(file(dir, image(16, 1, 1), UID.ExplicitVRLittleEndian), 0);
        // 先頭が欠損、2 枚目が 16 bit（値の校正つき）、3 枚目が符号付き 8 bit
        ij.process.ImageProcessor[] procs = { null, s16.ip(), signed.ip() };
        ij.measure.Calibration[] cals = { null, s16.cal(), signed.cal() };

        ImageJBridgeService.toFloat(procs, cals, W, H);
        ij.ImageStack stack = new ij.ImageStack(W, H);
        for (ij.process.ImageProcessor ip : procs) stack.addSlice(ip);

        for (int i = 0; i < W * H; i++) {
            assertEquals(0, stack.getProcessor(1).getPixelValue(i % W, i / W), 0f);
            assertEquals(value(0, i), stack.getProcessor(2).getPixelValue(i % W, i / W), 0f, "16 bit の画素 " + i);
            assertEquals(value(0, i), stack.getProcessor(3).getPixelValue(i % W, i / W), 0f, "8 bit の画素 " + i);
        }
    }

    /** 12 bit の符号付きを 16 bit のセルに入れる。上位 4 bit は 0（符号拡張していない）。 */
    private static final int[] S12 = { -2048, -1, 0, 2047 };

    private static Attributes signed12() {
        Attributes a = image(16, 1, 1);
        a.setInt(Tag.BitsStored, VR.US, 12);
        a.setInt(Tag.HighBit, VR.US, 11);
        byte[] px = new byte[W * H * 2];
        for (int i = 0; i < W * H; i++) {
            int cell = S12[i % 4] & 0x0FFF;
            px[2 * i] = (byte) cell;
            px[2 * i + 1] = (byte) (cell >> 8);
        }
        a.setBytes(Tag.PixelData, VR.OW, px);
        return a;
    }

    private static void assertSigned12(ImageJBridgeService.Loaded l) {
        assertNotNull(l);
        for (int i = 0; i < W * H; i++) {
            float raw = l.cal() != null && l.cal().calibrated()
                    ? (float) l.cal().getCValue(l.ip().get(i % W, i / W))
                    : l.ip().getPixelValue(i % W, i / W);
            assertEquals(S12[i % 4], raw, 0f, "画素 " + i);
        }
    }

    @Test
    void signed12BitInWordsKeepsItsSign(@TempDir Path dir) throws Exception {
        assertSigned12(svc.openProcessor(file(dir, signed12(), UID.ExplicitVRLittleEndian), 0));
    }

    @Test
    void compressedSigned12Bit(@TempDir Path dir) throws Exception {
        PixelCodec codec = new PixelCodec(new DicomProperties());
        Assumptions.assumeTrue(codec.available(), "OpenCV ネイティブが無い環境: " + codec.unavailableReason());
        for (String ts : new String[] { UID.JPEGLSLossless, UID.JPEGLosslessSV1 }) {
            Path f = dir.resolve(ts + ".dcm");
            Attributes unsigned = signed12();
            unsigned.setInt(Tag.PixelRepresentation, VR.US, 0);
            CompressedFixtures.compressed(f, unsigned, ts);
            Attributes ds;
            try (org.dcm4che3.io.DicomInputStream in = new org.dcm4che3.io.DicomInputStream(f.toFile())) {
                in.setIncludeBulkData(org.dcm4che3.io.DicomInputStream.IncludeBulkData.YES);
                ds = in.readDataset();
            }
            ds.setInt(Tag.PixelRepresentation, VR.US, 1);
            CompressedFixtures.write(f, ds, ts);
            assertSigned12(svc.openProcessor(f, 0));
        }
    }

    @Test
    void unsigned8BitAnd16BitAreUnchanged(@TempDir Path dir) throws Exception {
        assertValues(svc.openProcessor(file(dir, image(8, 0, 1), UID.ExplicitVRLittleEndian), 0), 0, 1, 0, 0);
        ImageJBridgeService.Loaded s = svc.openProcessor(file(dir, image(16, 1, 1), UID.ExplicitVRLittleEndian), 0);
        org.junit.jupiter.api.Assertions.assertTrue(s.ip() instanceof ij.process.ShortProcessor);
        assertValues(s, 0, 1, 0, 1);
    }
}
