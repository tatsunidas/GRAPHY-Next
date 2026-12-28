/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.vis.graphynext.dicom.CharsetFixtures;
import com.vis.graphynext.dicom.CharsetFixtures.Source;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import static com.vis.graphynext.dicom.CharsetFixtures.NEW_TEXT;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ScreenCaptureServiceTest {

    static List<Source> sources() {
        return CharsetFixtures.sources();
    }

    private static final ScreenCaptureService SERVICE =
            new ScreenCaptureService(null, null, null, "9.9.9", 1_000_000);

    private static Attributes template() {
        Attributes t = new Attributes();
        t.setString(Tag.Modality, VR.CS, "CT");
        t.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        t.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        t.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.4.5");
        t.setString(Tag.PatientID, VR.LO, "P1");
        t.setString(Tag.WindowCenter, VR.DS, "40");
        t.setString(Tag.WindowWidth, VR.DS, "400");
        t.setString(Tag.RescaleSlope, VR.DS, "1");
        t.setString(Tag.RescaleIntercept, VR.DS, "-1024");
        t.setDouble(Tag.ImageOrientationPatient, VR.DS, 1, 0, 0, 0, 1, 0);
        t.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, 0);
        t.setString(Tag.FrameOfReferenceUID, VR.UI, "1.2.3.9");
        t.setDouble(Tag.PixelSpacing, VR.DS, 0.5, 0.5);
        return t;
    }

    private static ScreenCaptureRequest request(String description, boolean patientText, double[] spacing,
                                                String sopClass, String sop, Integer frame) {
        return new ScreenCaptureRequest("1.2.3", "1.2.3.4", description, null, patientText, spacing, sopClass, sop, frame);
    }

    private static ScreenCaptureRequest plain() {
        return request(null, false, null, null, null, null);
    }

    /** 3×3。左右・上下が非対称で、半透明の画素を含む。画素数が奇数＝画素データの長さの偶数化も通る。 */
    private static BufferedImage pattern() {
        BufferedImage img = new BufferedImage(3, 3, BufferedImage.TYPE_INT_ARGB);
        int[] argb = {
                0xffff0000, 0xff00ff00, 0xff0000ff,
                0xff102030, 0x80ffffff, 0x00ffffff,
                0xff000000, 0xffffffff, 0xff7f7f7f};
        img.setRGB(0, 0, 3, 3, argb, 0, 3);
        return img;
    }

    private static byte[] png(BufferedImage img) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        return out.toByteArray();
    }

    private static Attributes build(Attributes tmpl, ScreenCaptureRequest r, BufferedImage img) {
        return CharsetFixtures.roundTrip(SERVICE.build(tmpl, r, img, "1.2.9", 1001, new Date()));
    }

    @Test
    void 画素はPNGと一致し_透明な所は黒に重ねた色になる() throws IOException {
        Attributes out = build(template(), plain(), SERVICE.decodePng(png(pattern())));
        com.vis.graphynext.dicom.EquipmentIdentityAssert.assertOwn(out);
        assertEquals("Visionary Imaging Services, Inc.", out.getString(Tag.SecondaryCaptureDeviceManufacturer));
        assertEquals(UID.SecondaryCaptureImageStorage, out.getString(Tag.SOPClassUID));
        assertEquals("RGB", out.getString(Tag.PhotometricInterpretation));
        assertEquals(3, out.getInt(Tag.SamplesPerPixel, 0));
        assertEquals(0, out.getInt(Tag.PlanarConfiguration, -1));
        assertEquals(8, out.getInt(Tag.BitsAllocated, 0));
        assertEquals(3, out.getInt(Tag.Rows, 0));
        assertEquals(3, out.getInt(Tag.Columns, 0));
        int[] expected = {
                255, 0, 0, 0, 255, 0, 0, 0, 255,
                16, 32, 48, 128, 128, 128, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 127, 127, 127};
        byte[] px = out.getBytes(Tag.PixelData);
        assertEquals(28, px.length); // 27 バイト＋偶数化の 1
        byte[] want = new byte[28];
        for (int i = 0; i < expected.length; i++) {
            want[i] = (byte) expected[i];
        }
        assertArrayEquals(want, px);
    }

    @Test
    void 表示条件と患者座標の属性は持ち込まない() {
        Attributes out = build(template(), plain(), pattern());
        for (int tag : new int[] {Tag.WindowCenter, Tag.WindowWidth, Tag.RescaleSlope, Tag.RescaleIntercept,
                Tag.ImageOrientationPatient, Tag.ImagePositionPatient, Tag.FrameOfReferenceUID,
                Tag.PixelSpacing, Tag.SliceThickness, Tag.SourceImageSequence, Tag.BurnedInAnnotation}) {
            assertFalse(out.contains(tag), Integer.toHexString(tag));
        }
        assertEquals("CT", out.getString(Tag.Modality));
        assertEquals("1.2.3", out.getString(Tag.StudyInstanceUID));
        assertEquals("P1", out.getString(Tag.PatientID));
        assertEquals("1.2.9", out.getString(Tag.SeriesInstanceUID));
        assertEquals(1001, out.getInt(Tag.SeriesNumber, 0));
        assertEquals("GRAPHY SC", out.getString(Tag.SeriesDescription));
        assertEquals("WSD", out.getString(Tag.ConversionType));
        assertArrayEquals(new String[] {"DERIVED", "SECONDARY"}, out.getStrings(Tag.ImageType));
        assertEquals("9.9.9", out.getString(Tag.SecondaryCaptureDeviceSoftwareVersions));
    }

    @Test
    void 参照と画素間隔は渡したときだけ書く() {
        Attributes out = build(template(),
                request("計測", false, new double[] {0.25, 0.25}, UID.CTImageStorage, "1.2.3.4.7", 3), pattern());
        assertArrayEquals(new double[] {0.25, 0.25}, out.getDoubles(Tag.PixelSpacing));
        Attributes ref = out.getNestedDataset(Tag.SourceImageSequence);
        assertEquals("1.2.3.4.7", ref.getString(Tag.ReferencedSOPInstanceUID));
        assertEquals(3, ref.getInt(Tag.ReferencedFrameNumber, 0));
    }

    @Test
    void 焼き込みの申告は_患者の文字を含めばYES_含まなければ元の値() {
        assertEquals("YES", build(template(), request(null, true, null, null, null, null), pattern())
                .getString(Tag.BurnedInAnnotation));
        Attributes no = template();
        no.setString(Tag.BurnedInAnnotation, VR.CS, "NO");
        assertEquals("NO", build(no, plain(), pattern()).getString(Tag.BurnedInAnnotation));
        assertEquals("YES", build(no, request(null, true, null, null, null, null), pattern())
                .getString(Tag.BurnedInAnnotation));
        assertNull(build(template(), plain(), pattern()).getString(Tag.BurnedInAnnotation));
    }

    @Test
    void 非可逆圧縮を経た印は引き継ぐ() {
        Attributes t = template();
        t.setString(Tag.LossyImageCompression, VR.CS, "01");
        t.setString(Tag.LossyImageCompressionMethod, VR.CS, "ISO_10918_1");
        Attributes out = build(t, plain(), pattern());
        assertEquals("01", out.getString(Tag.LossyImageCompression));
        assertEquals("ISO_10918_1", out.getString(Tag.LossyImageCompressionMethod));
    }

    @ParameterizedTest
    @MethodSource("sources")
    void 書き出しても患者名と日本語の説明が残る(Source s) {
        Attributes out = build(CharsetFixtures.asSource(template(), s),
                request(NEW_TEXT, false, null, null, null, null), pattern());
        assertEquals("ISO_IR 192", out.getString(Tag.SpecificCharacterSet));
        assertEquals(s.patientName(), out.getString(Tag.PatientName));
        assertEquals(NEW_TEXT, out.getString(Tag.SeriesDescription));
    }

    @Test
    void PNGでない入力_壊れたPNG_大きすぎる画像は拒否する() throws IOException {
        byte[] ok = png(pattern());
        assertThrows(IllegalArgumentException.class, () -> SERVICE.decodePng(new byte[0]));
        assertThrows(IllegalArgumentException.class, () -> SERVICE.decodePng("GIF89a....".getBytes()));
        assertThrows(IllegalArgumentException.class, () -> SERVICE.decodePng(Arrays.copyOf(ok, 12)));
        assertThrows(IllegalArgumentException.class, () -> SERVICE.decodePng(Arrays.copyOf(ok, ok.length - 20)));
        // 上限は 3×3×4 = 36 バイト。35 なら拒否、36 なら通る。
        assertThrows(IllegalArgumentException.class,
                () -> new ScreenCaptureService(null, null, null, "x", 35).decodePng(ok));
        assertEquals(3, new ScreenCaptureService(null, null, null, "x", 36).decodePng(ok).getWidth());
        // ヘッダの幅だけが巨大な PNG（展開する前に断る）。
        byte[] wide = ok.clone();
        wide[17] = 0x7f; // IHDR の幅の上位バイト
        assertThrows(IllegalArgumentException.class, () -> SERVICE.decodePng(wide));
    }

    @Test
    void 不正な指定は拒否する() {
        for (double[] bad : new double[][] {{0, 1}, {1}, {-1, 1}, {Double.NaN, 1}}) {
            ScreenCaptureRequest r = request(null, false, bad, null, null, null);
            assertThrows(IllegalArgumentException.class, () -> SERVICE.create(r, new byte[0]));
        }
        ScreenCaptureRequest noSeries = new ScreenCaptureRequest("1.2.3", " ", null, null, false, null, null, null, null);
        assertThrows(IllegalArgumentException.class, () -> SERVICE.create(noSeries, new byte[0]));
    }
}
