/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin;

import com.vis.graphynext.dbadmin.hidden.StudyHiddenService;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.StudyDto;
import com.vis.graphynext.dicom.StudySearch;
import com.vis.graphynext.dicom.store.DicomStorageService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** 検査の非表示: 指定した検索だけから外れ、画像は消えない。削除されたら記録も消える。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:studyhidden;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false"
})
@AutoConfigureMockMvc
class StudyHiddenTest {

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
    DbAdminService dbAdmin;
    @Autowired
    DicomStorageService storage;
    @Autowired
    StudyHiddenService hidden;

    private void ingest(String study, String sop) throws Exception {
        Attributes ds = DicomPhantomFactory.scImage("HID-" + study, study, study + ".se", sop);
        Path f = DicomPhantomFactory.writeFile(Files.createTempFile("ph", ".dcm"), ds, UID.ExplicitVRLittleEndian);
        storage.ingest(f);
    }

    private String listBody(String... params) throws Exception {
        var req = get("/api/studies");
        for (int i = 0; i < params.length; i += 2) {
            req.param(params[i], params[i + 1]);
        }
        return mvc.perform(req).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
    }

    private String setHidden(String uidsJson, boolean hide, int expected) throws Exception {
        return mvc.perform(post("/api/dbadmin/hidden").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"studyUids\":" + uidsJson + ",\"hidden\":" + hide + "}"))
                .andExpect(status().is(expected)).andReturn().getResponse().getContentAsString();
    }

    private static boolean has(List<StudyDto> l, String uid) {
        return l.stream().anyMatch(s -> uid.equals(s.studyInstanceUid()));
    }

    @Test
    void hiddenStudy_leavesOnlyTheListThatAsksToExcludeIt() throws Exception {
        ingest("H1.a", "H1.sop.a");
        ingest("H1.b", "H1.sop.b");

        assertTrue(listBody("excludeHidden", "true").contains("\"H1.a\""), "前提: 非表示にする前は出る");
        setHidden("[\"H1.a\"]", true, 200);

        String excluded = listBody("excludeHidden", "true");
        assertFalse(excluded.contains("\"H1.a\""), "非表示の検査は外れる");
        assertTrue(excluded.contains("\"H1.b\""), "負例: ほかの検査は残る");
        assertTrue(listBody().contains("\"H1.a\""), "引数なしの一覧（ほかの経路）には残る");
        assertTrue(listBody("studyInstanceUid", "H1.a", "excludeHidden", "true").contains("\"H1.a\""),
                "UID の名指し（アルバム・取り込み直後）には残る");
        assertTrue(has(storage.listStudies(), "H1.a"));
        assertFalse(has(storage.listStudies(
                new StudySearch(null, null, null, null, null, null, false, true)), "H1.a"));

        setHidden("[\"H1.a\"]", true, 200); // 重ねても無害
        assertEquals(1, hidden.list().stream().filter("H1.a"::equals).count());

        setHidden("[\"H1.a\"]", false, 200);
        assertTrue(listBody("excludeHidden", "true").contains("\"H1.a\""), "表示に戻すと出る");
    }

    @Test
    void unknownStudy_isRejected_andNothingChanges() throws Exception {
        ingest("H2.a", "H2.sop.a");
        setHidden("[\"H2.a\",\"H2.none\"]", true, 400);
        assertFalse(hidden.list().contains("H2.a"), "1 件でも不明なら何も変えない");
        setHidden("[]", true, 400);
    }

    @Test
    void deletingTheStudy_forgetsTheFlag_soReimportIsVisible() throws Exception {
        ingest("H3.a", "H3.sop.a");
        setHidden("[\"H3.a\"]", true, 200);
        mvc.perform(delete("/api/studies/H3.a")).andExpect(status().isOk());
        assertFalse(hidden.list().contains("H3.a"));
        ingest("H3.a", "H3.sop.a");
        assertTrue(listBody("excludeHidden", "true").contains("\"H3.a\""));
    }

    @Test
    void deletingOnlyOneImage_keepsTheFlag() throws Exception {
        ingest("H4.a", "H4.sop.1");
        ingest("H4.a", "H4.sop.2");
        setHidden("[\"H4.a\"]", true, 200);
        dbAdmin.deleteInstance("H4.a", "H4.a.se", "H4.sop.1");
        assertTrue(hidden.list().contains("H4.a"), "検査が残っていれば非表示のまま");
        dbAdmin.deleteInstance("H4.a", "H4.a.se", "H4.sop.2");
        assertFalse(hidden.list().contains("H4.a"));
    }

    @Test
    void retentionDelete_alsoForgetsTheFlag() throws Exception {
        ingest("H5.a", "H5.sop.a");
        setHidden("[\"H5.a\"]", true, 200);
        dbAdmin.deleteStudyForRetention("H5.a");
        assertFalse(hidden.list().contains("H5.a"));
    }
}
