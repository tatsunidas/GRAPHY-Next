/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import com.vis.graphynext.anonymize.PixelCodec;
import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.store.CompressedFixtures;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Date;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 画像の書き出し（DICOM）: 表示のタグだけを変えたコピーを返す。画素・転送構文・UID・患者は不変。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:viewdicom;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false"
})
@AutoConfigureMockMvc
class ViewDicomTest {

    static final String STUDY = "1.2.826.0.1.3680043.10.1338.7001";
    static final String SERIES = "1.2.826.0.1.3680043.10.1338.7002";

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("dicom").toString());
        r.add("graphy.plugins.dir", () -> tmp.resolve("plugins").toString());
    }

    @Autowired
    MockMvc mvc;
    @Autowired
    DicomStorageService storage;
    @Autowired
    DicomInstanceRepository repo;
    @Autowired
    StorageLayout layout;

    /** 窓・VOI LUT・文字コード・日本語の患者名（架空）を持つ CT。 */
    private static Attributes ct(String sop) {
        Attributes ds = CompressedFixtures.ct(sop, "VIEWDCM");
        ds.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 192");
        ds.setString(Tag.PatientName, VR.PN, "テスト^太郎");
        ds.setString(Tag.WindowCenter, VR.DS, "40");
        ds.setString(Tag.WindowWidth, VR.DS, "400");
        Sequence lut = ds.newSequence(Tag.VOILUTSequence, 1);
        Attributes item = new Attributes();
        item.setInt(Tag.LUTDescriptor, VR.US, 4, 0, 16);
        item.setInt(Tag.LUTData, VR.US, 0, 100, 200, 300);
        lut.add(item);
        return ds;
    }

    private Path ingest(Attributes ds, String ts, String name) throws Exception {
        if (!UID.ExplicitVRLittleEndian.equals(ts)) {
            Assumptions.assumeTrue(new PixelCodec(new DicomProperties()).available(), "OpenCV ネイティブが無い環境");
        }
        Path src = tmp.resolve(name + ".dcm");
        if (UID.ExplicitVRLittleEndian.equals(ts)) {
            CompressedFixtures.write(src, ds, ts);
        } else {
            CompressedFixtures.compressed(src, ds, ts);
        }
        storage.ingest(src);
        DicomInstance row = repo.findById(ds.getString(Tag.SOPInstanceUID)).orElseThrow();
        return layout.resolveForRead(row);
    }

    private static String body(String sop, String display) {
        return "{\"studyUid\":\"" + STUDY + "\",\"seriesUid\":\"" + SERIES + "\",\"sopUid\":\"" + sop
                + "\",\"display\":" + display + "}";
    }

    private MvcResult call(String json) throws Exception {
        return mvc.perform(post("/api/export/view-dicom").contentType(MediaType.APPLICATION_JSON).content(json))
                .andReturn();
    }

    private static Attributes read(byte[] b) throws IOException {
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(b))) {
            in.readFileMetaInformation();
            return in.readDataset();
        }
    }

    private static String ts(byte[] b) throws IOException {
        try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(b))) {
            return in.readFileMetaInformation().getString(Tag.TransferSyntaxUID);
        }
    }

    private static List<byte[]> fragments(byte[] b, Path scratch) throws IOException {
        Files.write(scratch, b);
        return CompressedFixtures.fragments(scratch);
    }

    private void assertPreserved(Path stored, byte[] out, String tsuid, String sop) throws Exception {
        assertEquals(tsuid, ts(out), "転送構文");
        Attributes a = read(out);
        Attributes o = read(Files.readAllBytes(stored));
        for (int t : new int[] {Tag.SOPInstanceUID, Tag.SOPClassUID, Tag.StudyInstanceUID, Tag.SeriesInstanceUID,
                Tag.PatientID, Tag.PatientName, Tag.SpecificCharacterSet, Tag.Rows, Tag.Columns}) {
            assertArrayEquals(o.getStrings(t), a.getStrings(t), "不変: " + Integer.toHexString(t));
        }
        assertEquals(sop, a.getString(Tag.SOPInstanceUID));
        assertEquals("テスト^太郎", a.getString(Tag.PatientName), "文字コードを保つ");
    }

    @Test
    void 圧縮JPEGLS_表示を記録しても画素フラグメントと転送構文と識別子は不変() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7101";
        Path stored = ingest(ct(sop), UID.JPEGLSLossless, "rle");
        MvcResult res = call(body(sop, "{\"windowCenter\":50.5,\"windowWidth\":350,\"invert\":true}"));
        assertEquals(200, res.getResponse().getStatus());
        assertTrue(res.getResponse().getContentType().startsWith("application/dicom"));
        byte[] out = res.getResponse().getContentAsByteArray();
        assertEquals(out.length, Integer.parseInt(res.getResponse().getHeader("Content-Length")));

        assertPreserved(stored, out, UID.JPEGLSLossless, sop);
        List<byte[]> before = CompressedFixtures.fragments(stored);
        List<byte[]> after = fragments(out, tmp.resolve("jls-main-out.dcm"));
        assertEquals(before.size(), after.size());
        for (int i = 0; i < before.size(); i++) {
            assertArrayEquals(before.get(i), after.get(i), "画素フラグメント " + i);
        }

        Attributes a = read(out);
        assertEquals(50.5, a.getDouble(Tag.WindowCenter, 0), 1e-9);
        assertEquals(350, a.getDouble(Tag.WindowWidth, 0), 1e-9);
        assertEquals("LINEAR_EXACT", a.getString(Tag.VOILUTFunction));
        assertNull(a.getSequence(Tag.VOILUTSequence), "VOILUTSequence は除去");
        assertFalse(a.contains(Tag.VOILUTSequence));
        assertEquals("INVERSE", a.getString(Tag.PresentationLUTShape));

        Sequence oas = a.getSequence(Tag.OriginalAttributesSequence);
        assertNotNull(oas);
        Attributes mod = oas.get(0).getSequence(Tag.ModifiedAttributesSequence).get(0);
        assertEquals(40, mod.getDouble(Tag.WindowCenter, 0), 1e-9, "元の WC を残す");
        assertEquals(400, mod.getDouble(Tag.WindowWidth, 0), 1e-9);
        assertNotNull(mod.getSequence(Tag.VOILUTSequence), "元の VOI LUT を残す");
        assertEquals("GRAPHY-Next", oas.get(0).getString(Tag.ModifyingSystem));
    }

    @Test
    void 圧縮JPEGLS_別の窓でも画素フラグメントが不変() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7102";
        Path stored = ingest(ct(sop), UID.JPEGLSLossless, "jls");
        byte[] out = call(body(sop, "{\"windowCenter\":10,\"windowWidth\":20,\"invert\":false}"))
                .getResponse().getContentAsByteArray();
        assertPreserved(stored, out, UID.JPEGLSLossless, sop);
        List<byte[]> before = CompressedFixtures.fragments(stored);
        List<byte[]> after = fragments(out, tmp.resolve("jls-out.dcm"));
        assertEquals(before.size(), after.size());
        for (int i = 0; i < before.size(); i++) {
            assertArrayEquals(before.get(i), after.get(i));
        }
    }

    @Test
    void 非圧縮_画素が一致し_反転なしは既存のPresentationLUTShapeに触らない() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7103";
        Attributes ds = ct(sop);
        ds.setString(Tag.PresentationLUTShape, VR.CS, "IDENTITY");
        Path stored = ingest(ds, UID.ExplicitVRLittleEndian, "raw");
        byte[] out = call(body(sop, "{\"windowCenter\":-600,\"windowWidth\":1500,\"invert\":false}"))
                .getResponse().getContentAsByteArray();
        assertPreserved(stored, out, UID.ExplicitVRLittleEndian, sop);
        Attributes a = read(out);
        Attributes o = read(Files.readAllBytes(stored));
        assertArrayEquals(o.getSafeBytes(Tag.PixelData), a.getSafeBytes(Tag.PixelData), "画素");
        assertEquals("IDENTITY", a.getString(Tag.PresentationLUTShape), "反転なしでは触らない");
        assertEquals(-600, a.getDouble(Tag.WindowCenter, 0), 1e-9);
        Attributes mod = a.getSequence(Tag.OriginalAttributesSequence).get(0)
                .getSequence(Tag.ModifiedAttributesSequence).get(0);
        assertFalse(mod.contains(Tag.PresentationLUTShape), "触っていないタグは記録しない");
    }

    @Test
    void 窓が無かった画像でも書け_元の値は空で記録される() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7104";
        Attributes ds = CompressedFixtures.ct(sop, "VIEWDCM");
        ingest(ds, UID.ExplicitVRLittleEndian, "nowin");
        byte[] out = call(body(sop, "{\"windowCenter\":1,\"windowWidth\":2,\"invert\":true}"))
                .getResponse().getContentAsByteArray();
        Attributes a = read(out);
        assertEquals(1, a.getDouble(Tag.WindowCenter, 0), 1e-9);
        Attributes mod = a.getSequence(Tag.OriginalAttributesSequence).get(0)
                .getSequence(Tag.ModifiedAttributesSequence).get(0);
        assertTrue(mod.contains(Tag.WindowCenter));
        assertNull(mod.getString(Tag.WindowCenter), "元は無かった");
    }

    @Test
    void displayがnullなら元のファイルとバイト一致() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7105";
        Path stored = ingest(ct(sop), UID.JPEGLSLossless, "keep");
        MvcResult res = call(body(sop, "null"));
        assertEquals(200, res.getResponse().getStatus());
        assertArrayEquals(Files.readAllBytes(stored), res.getResponse().getContentAsByteArray());
        // display を省いた本文も同じ
        MvcResult res2 = call("{\"studyUid\":\"" + STUDY + "\",\"seriesUid\":\"" + SERIES + "\",\"sopUid\":\"" + sop + "\"}");
        assertArrayEquals(Files.readAllBytes(stored), res2.getResponse().getContentAsByteArray());
    }

    @Test
    void 複数フレームは全フレームを含む1ファイルで返る() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7106";
        Attributes ds = ct(sop);
        byte[] one = ds.getSafeBytes(Tag.PixelData);
        ByteBuffer bb = ByteBuffer.allocate(one.length * 3).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 3; i++) {
            bb.put(one);
        }
        ds.setBytes(Tag.PixelData, VR.OW, bb.array());
        ds.setInt(Tag.NumberOfFrames, VR.IS, 3);
        ingest(ds, UID.ExplicitVRLittleEndian, "multi");
        byte[] out = call(body(sop, "{\"windowCenter\":1,\"windowWidth\":2,\"invert\":false}"))
                .getResponse().getContentAsByteArray();
        Attributes a = read(out);
        assertEquals(3, a.getInt(Tag.NumberOfFrames, 1));
        assertArrayEquals(bb.array(), a.getSafeBytes(Tag.PixelData));
    }

    @Test
    void 幅が0以下_欠けた値は400_bad_display() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7107";
        ingest(ct(sop), UID.ExplicitVRLittleEndian, "bad");
        for (String d : List.of("{\"windowCenter\":1,\"windowWidth\":0,\"invert\":false}",
                "{\"windowCenter\":1,\"windowWidth\":-5,\"invert\":false}",
                "{\"windowCenter\":1,\"invert\":false}",
                "{\"windowWidth\":5,\"invert\":false}")) {
            mvc.perform(post("/api/export/view-dicom").contentType(MediaType.APPLICATION_JSON).content(body(sop, d)))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.error").value("bad-display"));
        }
        // 有限でない値
        assertFalse(ViewDicomService.validDisplay(new ViewDicomService.Display(Double.NaN, 1, false)));
        assertFalse(ViewDicomService.validDisplay(new ViewDicomService.Display(0, Double.POSITIVE_INFINITY, false)));
        assertFalse(ViewDicomService.validDisplay(new ViewDicomService.Display(0, Double.NaN, false)));
        assertTrue(ViewDicomService.validDisplay(new ViewDicomService.Display(0, 1, false)));
    }

    @Test
    void 未知のSOPと取り違えた検査_シリーズは404_not_found() throws Exception {
        String sop = "1.2.826.0.1.3680043.10.1338.7108";
        ingest(ct(sop), UID.ExplicitVRLittleEndian, "nf");
        mvc.perform(post("/api/export/view-dicom").contentType(MediaType.APPLICATION_JSON)
                        .content(body("9.9.9.no.such", "null")))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.error").value("not-found"));
        mvc.perform(post("/api/export/view-dicom").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"studyUid\":\"9.9\",\"seriesUid\":\"" + SERIES + "\",\"sopUid\":\"" + sop + "\",\"display\":null}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void DICOMでないファイルは読めず例外() throws Exception {
        Path junk = tmp.resolve("junk.dcm");
        Files.writeString(junk, "this is not a dicom file");
        assertThrows(IOException.class,
                () -> ViewDicomService.rewrite(junk, new ViewDicomService.Display(1, 2, false), new Date()));
    }
}
