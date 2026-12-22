/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.derived;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 表示画像の保存 API: 同じ検査に 1 本 1 枚が増え、拒否した要求では何も増えない。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:screencapture;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false"
})
@AutoConfigureMockMvc
class ScreenCaptureApiTest {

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

    private final ObjectMapper om = new ObjectMapper();

    private void ingestSource(String study) throws Exception {
        Attributes ds = DicomPhantomFactory.scImage("SC-" + study, study, study + ".1", study + ".1.1");
        ds.setInt(Tag.SeriesNumber, VR.IS, 3);
        Path f = DicomPhantomFactory.writeFile(Files.createTempFile("sc", ".dcm"), ds, UID.ExplicitVRLittleEndian);
        storage.ingest(f);
    }

    private static byte[] png() throws Exception {
        BufferedImage img = new BufferedImage(2, 1, BufferedImage.TYPE_INT_RGB);
        img.setRGB(0, 0, 0x112233);
        img.setRGB(1, 0, 0xaabbcc);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        return out.toByteArray();
    }

    private MvcResult post(String metaJson, byte[] image, int expected) throws Exception {
        return mvc.perform(multipart("/api/series/secondary-capture")
                        .file(new MockMultipartFile("meta", "meta.json", "application/json",
                                metaJson.getBytes(StandardCharsets.UTF_8)))
                        .file(new MockMultipartFile("image", "view.png", "image/png", image)))
                .andExpect(status().is(expected)).andReturn();
    }

    private static String meta(String study) {
        return "{\"studyInstanceUid\":\"" + study + "\",\"seriesInstanceUid\":\"" + study
                + ".1\",\"seriesDescription\":\"計測の記録\",\"containsPatientText\":true}";
    }

    private int instanceCount(String study) {
        return storage.findMatches(null, study, null, null).size();
    }

    @Test
    void 保存すると同じ検査に1枚増え_読み戻した画素と日本語が一致する() throws Exception {
        ingestSource("1.7.1");
        assertEquals(1, instanceCount("1.7.1"));
        JsonNode r = om.readTree(post(meta("1.7.1"), png(), 200).getResponse().getContentAsByteArray());
        assertEquals(2, instanceCount("1.7.1"));
        assertEquals(1003, r.get("seriesNumber").asInt());

        List<Path> files = storage.resolveFiles("1.7.1", List.of(r.get("seriesInstanceUid").asText()));
        assertEquals(1, files.size());
        try (DicomInputStream in = new DicomInputStream(files.get(0).toFile())) {
            Attributes a = in.readDataset();
            assertEquals(r.get("sopInstanceUid").asText(), a.getString(Tag.SOPInstanceUID));
            assertEquals("計測の記録", a.getString(Tag.SeriesDescription));
            assertEquals("YES", a.getString(Tag.BurnedInAnnotation));
            assertEquals("SC-1.7.1", a.getString(Tag.PatientID));
            assertArrayEquals(new byte[] {0x11, 0x22, 0x33, (byte) 0xaa, (byte) 0xbb, (byte) 0xcc},
                    a.getBytes(Tag.PixelData));
        }
        // もう 1 回保存すると、番号は次の空きになる。
        JsonNode again = om.readTree(post(meta("1.7.1"), png(), 200).getResponse().getContentAsByteArray());
        assertEquals(1004, again.get("seriesNumber").asInt());
    }

    @Test
    void 拒否した要求では何も増えない() throws Exception {
        ingestSource("1.7.2");
        post(meta("1.7.2"), "not a png".getBytes(), 400);
        post("{broken", png(), 400);
        post(meta("9.9.9"), png(), 400);
        assertEquals(1, instanceCount("1.7.2"));
    }
}
