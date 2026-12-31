/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import com.vis.graphynext.dicom.SegFrameDeflate;
import com.vis.graphynext.dicom.SegFrameExpander;
import com.vis.graphynext.dicom.SeriesLayout;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Fragments;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import static com.vis.graphynext.dicom.export.SegTestData.*;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Label Map Segmentation とフレーム単位の Deflate の読み書き。画素数は 8 の倍数でない 206×206。 */
class SegLabelMapTest {

    @TempDir
    Path dir;

    /** 区域 a は 2 枚、区域 b は 2 枚目だけ。塗りは重ならない。 */
    private static byte[] mask(int segment, int z) {
        byte[] p = new byte[FRAME];
        for (int y = 10 + 40 * segment; y < 30 + 40 * segment; y++) {
            for (int x = 5 + 9 * z; x < 40 + 9 * z; x++) p[y * SIDE + x] = 1;
        }
        p[segment] = 1;
        p[FRAME - 1 - segment] = 1;
        return p;
    }

    private static List<SegExportRequest.Segment> twoSegments(int first, int second) {
        List<SegExportRequest.Frame> a = new ArrayList<>();
        List<SegExportRequest.Frame> b = new ArrayList<>();
        for (int z = 0; z < 2; z++) {
            a.add(frame(z, mask(0, z)));
            b.add(frame(z, z == 1 ? mask(1, z) : null));
        }
        return List.of(new SegExportRequest.Segment(first, "liver", new int[] {200, 40, 40}, null, a),
                new SegExportRequest.Segment(second, "tumor", new int[] {40, 200, 40}, null, b));
    }

    private static SegExportRequest.Frame frame(int z, byte[] plane) {
        return new SegExportRequest.Frame("1.2.3.4." + z, new double[] {0, 0, 2.0 * z},
                plane == null ? "" : Base64.getEncoder().encodeToString(plane));
    }

    private Path export(List<SegExportRequest.Segment> segments, String format, boolean deflate) throws Exception {
        Attributes src = new Attributes();
        src.setString(Tag.SOPClassUID, VR.UI, UID.CTImageStorage);
        src.setString(Tag.SOPInstanceUID, VR.UI, "1.2.3.9");
        src.setString(Tag.StudyInstanceUID, VR.UI, "1.2.3");
        Path header = dir.resolve("src.dcm");
        try (DicomOutputStream out = new DicomOutputStream(header.toFile())) {
            out.writeDataset(src.createFileMetaInformation(UID.ExplicitVRLittleEndian), src);
        }
        DicomStorageService storage = mock(DicomStorageService.class);
        when(storage.resolveFiles(anyString(), anyList())).thenReturn(List.of(header));
        Path stored = dir.resolve("seg-" + format + deflate + segments.get(0).number() + ".dcm");
        doAnswer(inv -> {
            Files.copy((Path) inv.getArgument(0), stored, StandardCopyOption.REPLACE_EXISTING);
            return null;
        }).when(storage).ingest(any(Path.class), anyBoolean());
        @SuppressWarnings("unchecked")
        ObjectProvider<WebDicomDataService> web = mock(ObjectProvider.class);
        new SegExportService(storage, web).export(new SegExportRequest("1.2.3", "1.2.3.4", SIDE, SIDE,
                new double[] {1, 0, 0, 0, 1, 0}, new double[] {1, 1}, 2, null, "m", segments, null, null, 2,
                format, deflate));
        return stored;
    }

    private record Loaded(Attributes ds, String ts) {}

    private static Loaded load(Path p) throws Exception {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            in.setIncludeBulkData(DicomInputStream.IncludeBulkData.YES);
            Attributes ds = in.readDataset();
            return new Loaded(ds, in.getTransferSyntax());
        }
    }

    /** 区域番号と面の位置ごとの塗り。 */
    private Map<String, String> read(Path p) throws Exception {
        Map<String, String> out = new TreeMap<>();
        for (var s : service(p).read("1.2.3", "1.2.3.5").segments()) {
            for (var f : s.frames()) {
                out.put(s.number() + "/" + f.referencedSopInstanceUid() + "/" + f.imagePositionPatient()[2], f.mask());
            }
        }
        return out;
    }

    /** シリーズ表示の経路（区域=C・スライス=Z の 0/255 の面）。 */
    private static Map<String, String> shown(Attributes ds) throws Exception {
        SeriesLayout layout = SegFrameExpander.layout(List.of(ds));
        Map<String, String> out = new TreeMap<>();
        for (var cell : layout.cells()) {
            byte[] dcm = SegFrameExpander.extractFrame(ds, cell.frame());
            try (var in = new DicomInputStream(new ByteArrayInputStream(dcm))) {
                byte[] px = in.readDataset().getBytes(Tag.PixelData);
                for (int i = 0; i < FRAME; i++) px[i] = (byte) (px[i] != 0 ? 1 : 0);
                out.put(cell.c() + "/" + cell.z(), Base64.getEncoder().encodeToString(java.util.Arrays.copyOf(px, FRAME)));
            }
        }
        return out;
    }

    @Test
    void bothFormatsWithAndWithoutDeflateCarryTheSamePixels() throws Exception {
        var segments = twoSegments(1, 2);
        Path binary = export(segments, null, false);
        Map<String, String> expected = read(binary);
        assertEquals(3, expected.size());
        Map<String, String> expectedShown = shown(load(binary).ds());
        for (String format : new String[] {"BINARY", "LABELMAP"}) {
            for (boolean deflate : new boolean[] {false, true}) {
                Path p = export(segments, format, deflate);
                Loaded l = load(p);
                assertEquals(deflate ? UID.DeflatedImageFrameCompression : UID.ExplicitVRLittleEndian, l.ts());
                assertEquals(deflate, SegFrameDeflate.isEncapsulated(l.ds()));
                assertEquals(expected, read(p), format + deflate);
                assertEquals(expectedShown, shown(l.ds()), format + deflate);
                if (deflate) {
                    int frames = l.ds().getInt(Tag.NumberOfFrames, 0);
                    Fragments f = (Fragments) l.ds().getValue(Tag.PixelData);
                    assertEquals(frames + 1, f.size());
                    for (int i = 1; i <= frames; i++) assertEquals(0, ((byte[]) f.get(i)).length % 2);
                }
            }
        }
    }

    @Test
    void labelMapAttributes() throws Exception {
        Attributes ds = load(export(twoSegments(1, 2), "LABELMAP", false)).ds();
        assertEquals("1.2.840.10008.5.1.4.1.1.66.7", ds.getString(Tag.SOPClassUID));
        assertEquals("LABELMAP", ds.getString(Tag.SegmentationType));
        assertEquals(8, ds.getInt(Tag.BitsAllocated, 0));
        assertEquals(8, ds.getInt(Tag.BitsStored, 0));
        assertEquals(7, ds.getInt(Tag.HighBit, 0));
        assertEquals("MONOCHROME2", ds.getString(Tag.PhotometricInterpretation));
        assertEquals(0, ds.getInt(Tag.PixelPaddingValue, -1));
        assertEquals("NO", ds.getString(Tag.SegmentsOverlap));
        assertEquals(2, ds.getInt(Tag.NumberOfFrames, 0));
        assertEquals(1, ds.getSequence(Tag.DimensionIndexSequence).size());
        Sequence segs = ds.getSequence(Tag.SegmentSequence);
        assertEquals(List.of(0, 1, 2), segs.stream().map(i -> i.getInt(Tag.SegmentNumber, -1)).toList());
        Attributes frame = ds.getSequence(Tag.PerFrameFunctionalGroupsSequence).get(1);
        assertNull(frame.getNestedDataset(Tag.SegmentIdentificationSequence));
        assertArrayEquals(new int[] {2}, frame.getNestedDataset(Tag.FrameContentSequence)
                .getInts(Tag.DimensionIndexValues));
        byte[] px = ds.getBytes(Tag.PixelData);
        for (int i = 0; i < FRAME; i++) {
            int expected = mask(0, 1)[i] != 0 ? 1 : mask(1, 1)[i] != 0 ? 2 : 0;
            assertEquals(expected, px[FRAME + i] & 0xff);
        }
    }

    @Test
    void numbersAbove255Use16Bits() throws Exception {
        for (boolean deflate : new boolean[] {false, true}) {
            Path p = export(twoSegments(300, 513), "LABELMAP", deflate);
            assertEquals(16, load(p).ds().getInt(Tag.BitsAllocated, 0));
            assertEquals(List.of(300, 513), service(p).read("1.2.3", "1.2.3.5").segments().stream()
                    .map(SegImportResult.Segment::number).toList());
            assertEquals(List.of("liver", "tumor"), service(p).readSegments("1.2.3", "1.2.3.5").segments().stream()
                    .map(SegImportResult.Segment::label).toList());
            assertEquals(2, service(p).instances("1.2.3", "1.2.3.5").get(0).segmentCount());
            assertEquals(shown(load(export(twoSegments(1, 2), "LABELMAP", false)).ds()), shown(load(p).ds()));
        }
    }

    @Test
    void overlapIsRefusedForLabelMapOnly() throws Exception {
        byte[] a = new byte[FRAME];
        byte[] b = new byte[FRAME];
        for (int i = 0; i < 1500; i++) a[i] = 1;
        for (int i = 296; i < 2000; i++) b[i] = 1;
        var segments = List.of(new SegExportRequest.Segment(1, "liver", null, null, List.of(frame(0, a))),
                new SegExportRequest.Segment(2, "tumor", null, null, List.of(frame(0, b))));
        SegOverlapException e = assertThrows(SegOverlapException.class, () -> export(segments, "LABELMAP", false));
        assertEquals("liver", e.first());
        assertEquals("tumor", e.second());
        assertEquals(1204, e.pixels());
        export(segments, "BINARY", true);
        assertThrows(IllegalArgumentException.class, () -> export(segments, "labelmap", false));
    }

    private Path rewrite(Attributes ds, String ts) throws Exception {
        Path f = dir.resolve("rewritten-" + System.nanoTime() + ".dcm");
        try (DicomOutputStream out = new DicomOutputStream(f.toFile())) {
            out.writeDataset(ds.createFileMetaInformation(ts), ds);
        }
        return f;
    }

    private String rejectionOf(Path p) {
        SegRejectedException e = assertThrows(SegRejectedException.class,
                () -> service(p).read("1.2.3", "1.2.3.5"));
        return e.code();
    }

    @Test
    void refusesWhatItCannotTrust() throws Exception {
        Path ok = export(twoSegments(1, 2), "LABELMAP", false);
        Attributes undeclared = load(ok).ds();
        byte[] px = undeclared.getBytes(Tag.PixelData).clone();
        px[100] = 7;
        undeclared.setBytes(Tag.PixelData, VR.OB, px);
        assertEquals("LABEL_VALUE", rejectionOf(rewrite(undeclared, UID.ExplicitVRLittleEndian)));
        assertNull(SegFrameExpander.extractFrame(undeclared, 0));

        Attributes shortData = load(ok).ds();
        shortData.setBytes(Tag.PixelData, VR.OB, new byte[FRAME]);
        assertEquals("PIXEL_LENGTH", rejectionOf(rewrite(shortData, UID.ExplicitVRLittleEndian)));

        // 番号 0 が背景でない区域（PixelPaddingValue も背景の分類も無い）
        Attributes zero = load(ok).ds();
        zero.remove(Tag.PixelPaddingValue);
        Attributes background = zero.getSequence(Tag.SegmentSequence).get(0);
        background.getNestedDataset(Tag.SegmentedPropertyTypeCodeSequence).setString(Tag.CodeValue, VR.SH, "T");
        assertEquals("LABEL_VALUE", rejectionOf(rewrite(zero, UID.ExplicitVRLittleEndian)));

        Path compressed = export(twoSegments(1, 2), "LABELMAP", true);
        Attributes broken = load(compressed).ds();
        Fragments f = (Fragments) broken.getValue(Tag.PixelData);
        byte[] second = (byte[]) f.get(2);
        f.set(2, java.util.Arrays.copyOf(second, second.length / 2 * 2 - 6));
        assertEquals("DEFLATE", rejectionOf(rewrite(broken, UID.DeflatedImageFrameCompression)));
        assertNull(SegFrameExpander.extractFrame(broken, 1));

        Attributes missing = load(compressed).ds();
        ((Fragments) missing.getValue(Tag.PixelData)).remove(2);
        assertEquals("DEFLATE", rejectionOf(rewrite(missing, UID.DeflatedImageFrameCompression)));

        assertTrue(read(ok).size() == 3);
    }

    /** 背景が 0 以外の Label Map（PixelPaddingValue で宣言する）。 */
    @Test
    void backgroundFollowsPixelPaddingValue() throws Exception {
        Attributes ds = load(export(twoSegments(1, 2), "LABELMAP", false)).ds();
        byte[] px = ds.getBytes(Tag.PixelData).clone();
        for (int i = 0; i < px.length; i++) if (px[i] == 0) px[i] = 9;
        ds.setBytes(Tag.PixelData, VR.OB, px);
        ds.setInt(Tag.PixelPaddingValue, VR.US, 9);
        ds.getSequence(Tag.SegmentSequence).get(0).setInt(Tag.SegmentNumber, VR.US, 9);
        Path p = rewrite(ds, UID.ExplicitVRLittleEndian);
        assertEquals(read(export(twoSegments(1, 2), null, false)), read(p));
    }
}
