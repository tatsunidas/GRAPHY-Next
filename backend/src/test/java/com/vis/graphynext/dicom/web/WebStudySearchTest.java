package com.vis.graphynext.dicom.web;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.junit.jupiter.api.Test;

class WebStudySearchTest {

    private static Attributes study(String uid, String... mods) {
        Attributes a = new Attributes();
        a.setString(Tag.StudyInstanceUID, VR.UI, uid);
        a.setString(Tag.ModalitiesInStudy, VR.CS, mods);
        return a;
    }

    /** ModalitiesInStudy を 1 値ずつ受け取る QIDO のスタブ（値を含む検査を返す）。 */
    private static final class Stub implements java.util.function.Function<Map<String, String>, List<Attributes>> {
        final List<Attributes> all = List.of(study("1", "CT"), study("2", "MR"), study("3", "CT", "MR"), study("4", "US"));
        final List<String> sent = new ArrayList<>();

        @Override
        public List<Attributes> apply(Map<String, String> q) {
            String m = q.get("ModalitiesInStudy");
            sent.add(m);
            return all.stream().filter(a -> m == null || java.util.Arrays.asList(a.getStrings(Tag.ModalitiesInStudy)).contains(m))
                    .collect(Collectors.toList());
        }
    }

    private static List<String> uids(List<Attributes> l) {
        return l.stream().map(a -> a.getString(Tag.StudyInstanceUID)).sorted().toList();
    }

    @Test
    void orOfTwoModalitiesSendsOneQueryPerValueAndDeduplicates() {
        Stub s = new Stub();
        Map<String, String> q = new LinkedHashMap<>();
        q.put("ModalitiesInStudy", "CT,MR");
        List<Attributes> r = WebStudySearch.search(q, s);
        assertEquals(List.of("CT", "MR"), s.sent);
        // 3 は CT と MR の両方に当たるが 1 件にまとまる。OR なので 1・2・3（US の 4 は含まない）
        assertEquals(List.of("1", "2", "3"), uids(r));
    }

    @Test
    void orIsNotAnd() {
        // 「両方を含む」だけを返す AND にはならない（1 は CT だけ・2 は MR だけでも出る）
        Stub s = new Stub();
        List<Attributes> r = WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", "CT,MR")), s);
        assertEquals(3, r.size());
    }

    @Test
    void normalizesBlankDuplicateAndCase() {
        Stub s = new Stub();
        WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", " ct, ,CT,mr ")), s);
        assertEquals(List.of("CT", "MR"), s.sent);
    }

    @Test
    void singleAndEmptyAreOneQuery() {
        Stub s = new Stub();
        assertEquals(List.of("1", "3"), uids(WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", "CT")), s)));
        assertEquals(1, s.sent.size());
        Stub e = new Stub();
        assertEquals(4, WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", " , ")), e).size());
        assertEquals(java.util.Collections.singletonList(null), e.sent); // ModalitiesInStudy を送らない
    }

    @Test
    void otherKeysArePassedThroughAndNeverUseSeriesLevelModality() {
        Stub s = new Stub();
        Map<String, String> seen = new LinkedHashMap<>();
        WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", "CT,MR", "PatientID", "*a*")), q -> {
            seen.putAll(q);
            return s.apply(q);
        });
        assertEquals("*a*", seen.get("PatientID"));
        // Study レベルの問い合わせに Modality（0008,0060）を混ぜない
        assertEquals(false, seen.containsKey("Modality"));
    }

    @Test
    void tooManyModalitiesAreRejectedNotTruncated() {
        Stub s = new Stub();
        String nine = "A,B,C,D,E,F,G,H,I";
        assertThrows(IllegalArgumentException.class,
                () -> WebStudySearch.search(new LinkedHashMap<>(Map.of("ModalitiesInStudy", nine)), s));
        assertEquals(0, s.sent.size()); // 1 回も送らない
    }

    private static com.vis.graphynext.dicom.StudySearch search(String id, String name, String idMatch, String nameMatch) {
        return new com.vis.graphynext.dicom.StudySearch(id, name, null, null, null, null, false, false, idMatch, nameMatch)
                .normalized();
    }

    @Test
    void patientKeysLookLikeSubstringMatchLikeTheLocalIndex() {
        Map<String, String> q = WebStudySearch.toQido(search("12", "yama", null, null), false);
        assertEquals("*12*", q.get("PatientID"));
        assertEquals("*yama*", q.get("PatientName"));
        q = WebStudySearch.toQido(search("12", "yama", "prefix", "exact"), false);
        assertEquals("12*", q.get("PatientID"));
        assertEquals("yama", q.get("PatientName"));
    }

    @Test
    void fuzzyIsOffByDefaultAndOnlyForPersonNames() {
        assertEquals(false, WebStudySearch.toQido(search("12", "yama", null, null), false).containsKey("fuzzymatching"));
        assertEquals("true", WebStudySearch.toQido(search("12", "yama", null, null), true).get("fuzzymatching"));
        // 人名の条件が無ければ、要求されても付けない（人名以外のキーにはあいまい一致を要求しない）
        assertEquals(false, WebStudySearch.toQido(search("12", null, null, null), true).containsKey("fuzzymatching"));
    }

    @Test
    void warningsFromEveryQueryAreCollectedWithoutDuplicates() {
        Map<String, String> q = new LinkedHashMap<>();
        q.put("ModalitiesInStudy", "CT,MR");
        var r = WebStudySearch.searchWithWarnings(q, m -> new WebStudySearch.Result(List.of(),
                List.of("299 pacs \"fuzzy matching not supported; literal used\"")));
        assertEquals(1, r.warnings().size());
        assertEquals(0, WebStudySearch.searchWithWarnings(q, m -> new WebStudySearch.Result(List.of(), List.of())).warnings().size());
    }
}
