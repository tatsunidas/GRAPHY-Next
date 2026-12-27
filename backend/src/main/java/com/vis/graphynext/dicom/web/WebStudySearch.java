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
     * {@code query} の {@code ModalitiesInStudy} をカンマで分け、値ごとに {@code qido} を呼んで合併する。
     * モダリティが 0 または 1 つなら問い合わせは 1 回。
     *
     * @throws IllegalArgumentException 値の数が {@link #MAX_MODALITIES} を超えるとき
     */
    public static List<Attributes> search(Map<String, String> query, Function<Map<String, String>, List<Attributes>> qido) {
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
            return qido.apply(q);
        }
        Map<String, Attributes> merged = new LinkedHashMap<>();
        for (String m : mods) {
            Map<String, String> q = new LinkedHashMap<>(query);
            q.put("ModalitiesInStudy", m);
            for (Attributes a : qido.apply(q)) {
                String uid = a.getString(Tag.StudyInstanceUID);
                merged.putIfAbsent(uid != null ? uid : "\0" + merged.size(), a);
            }
        }
        return new ArrayList<>(merged.values());
    }
}
