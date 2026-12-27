/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Collectors;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.web.WebStudySearch;

/** 患者の性別・生年月日での絞り込み（ローカル索引）と、web で相手が無視した条件の本体側の再確認。 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:sexbirth;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false"
})
class PatientSexBirthSearchTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("dicom").toString());
        r.add("graphy.plugins.dir", () -> tmp.resolve("plugins").toString());
    }

    @Autowired
    DicomStorageService storage;

    private static boolean loaded;

    private void load() throws Exception {
        if (loaded) {
            return;
        }
        String[][] p = {{"S1", "M", "19700101"}, {"S2", "F", "19800615"}, {"S3", "F", "19950301"}, {"S4", "O", "20010101"}};
        for (int i = 0; i < p.length; i++) {
            String study = "SB." + i;
            Attributes ds = DicomPhantomFactory.scImage(p[i][0], study, study + ".se", study + ".sop");
            ds.setString(Tag.PatientSex, VR.CS, p[i][1]);
            ds.setString(Tag.PatientBirthDate, VR.DA, p[i][2]);
            storage.ingest(DicomPhantomFactory.writeFile(Files.createTempFile("sb", ".dcm"), ds, UID.ExplicitVRLittleEndian));
        }
        loaded = true;
    }

    private List<String> ids(String sex, String birth) throws Exception {
        load();
        return storage.listStudies(new StudySearch(null, null, null, null, null, null, false, false, null, null, sex, birth))
                .stream().map(StudyDto::patientId).sorted().collect(Collectors.toList());
    }

    @Test
    void 性別で絞る() throws Exception {
        assertEquals(List.of("S2", "S3"), ids("F", null));
        assertEquals(List.of("S1"), ids("M", null));
        assertEquals(List.of("S1", "S2", "S3", "S4"), ids(null, null), "条件なしは従来どおり全件");
    }

    @Test
    void 生年月日の一致と範囲() throws Exception {
        assertEquals(List.of("S2"), ids(null, "19800615"));
        assertEquals(List.of("S2", "S3"), ids(null, "19800101-19991231"));
        assertEquals(List.of("S3", "S4"), ids(null, "19900101-"));
        assertEquals(List.of("S1", "S2"), ids(null, "-19891231"));
    }

    @Test
    void 性別と生年月日は両方に合うものだけ() throws Exception {
        assertEquals(List.of("S3"), ids("F", "19900101-"));
        assertEquals(List.of(), ids("M", "19800101-"));
    }

    @Test
    void 不正な指定は拒否する() {
        assertThrows(IllegalArgumentException.class, () -> new StudySearch(null, null, null, null, null, null, false, false, null, null, "X", null));
        assertThrows(IllegalArgumentException.class, () -> new StudySearch(null, null, null, null, null, null, false, false, null, null, null, "1980"));
    }

    private static Attributes row(String sex, String birth) {
        Attributes a = new Attributes();
        if (sex != null) {
            a.setString(Tag.PatientSex, VR.CS, sex);
        }
        if (birth != null) {
            a.setString(Tag.PatientBirthDate, VR.DA, birth);
        }
        return a;
    }

    @Test
    void 相手が条件を無視して全件返しても本体側で絞る() {
        StudySearch s = new StudySearch(null, null, null, null, null, null, false, false, null, null, "F", "19800101-19991231").normalized();
        List<Attributes> returned = List.of(
                row("F", "19800615"),  // 合う
                row("M", "19800615"),  // 性別が違う
                row("F", "20010101"),  // 生年月日が範囲外
                row(null, null));      // 属性が載っていない行は確かめようがないので残す
        List<Attributes> kept = WebStudySearch.recheckPatientKeys(returned, s);
        assertEquals(2, kept.size());
        assertEquals("19800615", kept.get(0).getString(Tag.PatientBirthDate));
        // 条件なしなら何も外さない
        assertEquals(4, WebStudySearch.recheckPatientKeys(returned, new StudySearch(null, null, null, null, null, null).normalized()).size());
    }

    @Test
    void qidoのキーに性別と生年月日が入る() {
        StudySearch s = new StudySearch(null, null, null, null, null, null, false, false, null, null, "F", "19800101-").normalized();
        var q = WebStudySearch.toQido(s, false);
        assertEquals("F", q.get("PatientSex"));
        assertEquals("19800101-", q.get("PatientBirthDate"));
    }
}
