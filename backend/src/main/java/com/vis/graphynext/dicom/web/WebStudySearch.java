package com.vis.graphynext.dicom.web;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;

/**
 * Web モード（QIDO-RS）のスタディ検索で、モダリティの複数選択を「どれかを含む」（OR）で扱う。
 *
 * <p>QIDO-RS は 1 回の問い合わせに 1 つの値しか置けないので、選ばれた値ごとに問い合わせを分け、
 * StudyInstanceUID で重複を除いて合併する。ローカル索引（{@code IN} 句）と同じ意味になる。
 * 値の数に上限を置き、超える選択は黙って切らずに拒否する。
 */
public final class WebStudySearch {

    /** QIDO の結果と、応答の {@code Warning} ヘッダの文面（相手が条件を緩めた・断ったときに出る）。 */
    public record Result(List<Attributes> items, List<String> warnings) {
    }

    /** 1 回の検索で分けて問い合わせるモダリティの最大数。PACS への問い合わせ回数の上限でもある。 */
    public static final int MAX_MODALITIES = 8;

    private WebStudySearch() {
    }

    /** カンマ区切りの選択を値の列へ。空要素・重複・大文字小文字の違いを除く。 */
    public static List<String> splitModalities(String modality) {
        Set<String> out = new LinkedHashSet<>();
        if (modality != null) {
            for (String m : modality.split(",")) {
                String t = m.trim().toUpperCase(java.util.Locale.ROOT);
                if (!t.isEmpty()) {
                    out.add(t);
                }
            }
        }
        return new ArrayList<>(out);
    }

    /**
     * スタディ検索条件を QIDO-RS のクエリへ。患者 ID・患者名は、ローカル索引（大文字小文字を無視した部分一致）と
     * 同じ見え方になるよう、一致の方式（contains・prefix・exact）に応じて {@code *} を足す。
     * あいまい一致（{@code fuzzymatching=true}）は {@code fuzzy} が真で患者名があるときだけ付け、人名以外のキーには付けない。
     */
    public static Map<String, String> toQido(com.vis.graphynext.dicom.StudySearch s, boolean fuzzy) {
        Map<String, String> q = new LinkedHashMap<>();
        if (s.patientId() != null) {
            q.put("PatientID", wrap(s.patientId(), s.patientIdMatch()));
        }
        if (s.patientName() != null) {
            q.put("PatientName", wrap(s.patientName(), s.patientNameMatch()));
            if (fuzzy) {
                q.put("fuzzymatching", "true");
            }
        }
        String from = s.studyDateFrom();
        String to = s.studyDateTo();
        if (from != null || to != null) {
            q.put("StudyDate", from != null && from.equals(to) ? from : (from == null ? "" : from) + "-" + (to == null ? "" : to));
        }
        if (s.modality() != null) {
            q.put("ModalitiesInStudy", s.modality());
        }
        if (s.accessionNumber() != null) {
            q.put("AccessionNumber", s.accessionNumber());
        }
        if (s.patientSex() != null) {
            q.put("PatientSex", s.patientSex());
        }
        if (s.patientBirthDate() != null) {
            q.put("PatientBirthDate", s.patientBirthDate());
        }
        return q;
    }

    /**
     * 性別・生年月日は任意の照合キーで、相手が黙って無視して全件を返すことがある。返った結果のうち、
     * 属性が<b>載っていて条件に合わない</b>ものを本体側で外す。属性が載っていない行は確かめようがないので残す。
     */
    public static List<Attributes> recheckPatientKeys(List<Attributes> items, com.vis.graphynext.dicom.StudySearch s) {
        if (s.patientSex() == null && s.patientBirthDate() == null) {
            return items;
        }
        String from = s.birthFrom();
        String to = s.birthTo();
        return items.stream().filter(a -> {
            String sex = a.getString(Tag.PatientSex);
            if (s.patientSex() != null && sex != null && !sex.isBlank() && !sex.equals(s.patientSex())) {
                return false;
            }
            String bd = a.getString(Tag.PatientBirthDate);
            if (bd != null && !bd.isBlank()) {
                if (from != null && bd.compareTo(from) < 0) {
                    return false;
                }
                if (to != null && bd.compareTo(to) > 0) {
                    return false;
                }
            }
            return true;
        }).toList();
    }

    private static String wrap(String v, String match) {
        if ("exact".equals(match)) {
            return v;
        }
        return "prefix".equals(match) ? v + "*" : "*" + v + "*";
    }

    /**
     * {@code query} の {@code ModalitiesInStudy} をカンマで分け、値ごとに {@code qido} を呼んで合併する。
     * モダリティが 0 または 1 つなら問い合わせは 1 回。
     *
     * @throws IllegalArgumentException 値の数が {@link #MAX_MODALITIES} を超えるとき
     */
    public static List<Attributes> search(Map<String, String> query, Function<Map<String, String>, List<Attributes>> qido) {
        return searchWithWarnings(query, q -> new Result(qido.apply(q), List.of())).items();
    }

    /** {@link #search} と同じ合併をしつつ、各問い合わせの {@code Warning} を重複なしで集める。 */
    public static Result searchWithWarnings(Map<String, String> query, Function<Map<String, String>, Result> qido) {
        Set<String> warnings = new LinkedHashSet<>();
        List<String> mods = splitModalities(query.get("ModalitiesInStudy"));
        if (mods.size() > MAX_MODALITIES) {
            throw new IllegalArgumentException("モダリティは " + MAX_MODALITIES + " 個までしか同時に指定できません（"
                    + mods.size() + " 個指定されました）。");
        }
        if (mods.size() <= 1) {
            Map<String, String> q = new LinkedHashMap<>(query);
            if (mods.isEmpty()) {
                q.remove("ModalitiesInStudy");
            } else {
                q.put("ModalitiesInStudy", mods.get(0));
            }
            Result r = qido.apply(q);
            return new Result(r.items(), r.warnings());
        }
        Map<String, Attributes> merged = new LinkedHashMap<>();
        for (String m : mods) {
            Map<String, String> q = new LinkedHashMap<>(query);
            q.put("ModalitiesInStudy", m);
            Result r = qido.apply(q);
            warnings.addAll(r.warnings());
            for (Attributes a : r.items()) {
                String uid = a.getString(Tag.StudyInstanceUID);
                merged.putIfAbsent(uid != null ? uid : "\0" + merged.size(), a);
            }
        }
        return new Result(new ArrayList<>(merged.values()), new ArrayList<>(warnings));
    }
}
