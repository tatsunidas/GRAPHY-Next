/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 患者 ID・氏名の一致の方式（部分・前方・完全）。入力の % や _ は文字として扱う。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:patientmatch;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false"
})
@AutoConfigureMockMvc
class PatientMatchSearchTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("dicom").toString());
        r.add("graphy.plugins.dir", () -> tmp.resolve("plugins").toString());
    }

    @Autowired
    DicomStorageService storage;
    @Autowired
    MockMvc mvc;

    private static boolean loaded;

    private void load() throws Exception {
        if (loaded) {
            return;
        }
        String[][] patients = {
                {"P1", "Yamada^Taro"}, {"P10", "Yamada^Taroemon"}, {"p1", "yamada^taro"}, {"XP1", "Oyamada^Taro"},
                {"A%B", "Percent^One"}, {"AZZB", "Percent^Two"}, {"A_C", "Under^One"}, {"AXC", "Under^Two"}};
        for (int i = 0; i < patients.length; i++) {
            String study = "PM." + i;
            Attributes ds = DicomPhantomFactory.scImage(patients[i][0], study, study + ".se", study + ".sop");
            ds.setString(Tag.PatientName, VR.PN, patients[i][1]);
            storage.ingest(DicomPhantomFactory.writeFile(Files.createTempFile("ph", ".dcm"), ds, UID.ExplicitVRLittleEndian));
        }
        loaded = true;
    }

    private List<String> ids(String id, String idMatch, String name, String nameMatch) throws Exception {
        load();
        return storage.listStudies(new StudySearch(id, name, null, null, null, null, false, false, idMatch, nameMatch))
                .stream().map(StudyDto::patientId).sorted().collect(Collectors.toList());
    }

    @Test
    void 患者IDの部分_前方_完全() throws Exception {
        assertEquals(List.of("P1", "P10", "XP1", "p1"), ids("p1", null, null, null), "未指定は部分一致");
        assertEquals(List.of("P1", "P10", "XP1", "p1"), ids("P1", "contains", null, null));
        assertEquals(List.of("P1", "P10", "p1"), ids("P1", "prefix", null, null));
        assertEquals(List.of("P1", "p1"), ids("P1", "exact", null, null), "大文字・小文字は区別しない");
    }

    @Test
    void 氏名の方式は_IDと別に選べる() throws Exception {
        assertEquals(List.of("P1", "p1"), ids(null, null, "Yamada^Taro", "exact"));
        assertEquals(List.of("P1", "P10", "p1"), ids(null, null, "yamada^taro", "prefix"));
        assertEquals(List.of("P1", "P10", "XP1", "p1"), ids(null, null, "yamada^taro", "contains"));
        assertEquals(List.of("P10"), ids("P1", "contains", "Yamada^Taroemon", "exact"));
    }

    @Test
    void 入力のワイルドカード文字は_文字として扱う() throws Exception {
        assertEquals(List.of("A%B"), ids("A%B", null, null, null), "% は何にでも一致しない");
        assertEquals(List.of("A%B"), ids("%", null, null, null));
        assertEquals(List.of("A_C"), ids("A_C", "exact", null, null), "_ は 1 文字に一致しない");
        // \ は DICOM の値の区切りで ID には入らない。打ってもエラーにせず、何にも一致しない
        assertEquals(List.of(), ids("P\\1", null, null, null));
        assertEquals(List.of(), ids("\\", "exact", null, null));
    }

    @Test
    void 画面の検索の引数でも効き_知らない方式は400() throws Exception {
        load();
        String body = mvc.perform(get("/api/studies").param("patientId", "P1").param("patientIdMatch", "exact"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        assertEquals(2, body.split("\"studyInstanceUid\"", -1).length - 1, body);
        mvc.perform(get("/api/studies").param("patientId", "P1").param("patientIdMatch", "regex"))
                .andExpect(status().isBadRequest());
        assertThrows(IllegalArgumentException.class,
                () -> new StudySearch("a", null, null, null, null, null, false, false, null, "x"));
    }
}
