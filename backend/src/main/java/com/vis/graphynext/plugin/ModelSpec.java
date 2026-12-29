/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * プラグインが {@code plugin.json} の {@code models} で申告するモデル。{@code id} と版の組がプラグイン内で一意。
 * 名前と版は、保存する結果の来歴（{@code dicom.AiAlgorithm}）と同じ値にする。{@code capabilities} は、そのモデルを
 * 使うサービスの能力名（{@code services[].capability}）。すべて申告であり、本体は重みもライセンスの条文も確かめていない。
 * 申告で「商用可」にはできない（非商用の申告だけを受ける。確認済みにするのは利用者）。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record ModelSpec(String id, String name, String version, List<String> capabilities, String weightsSha256,
                        String weightsLicense, String codeLicense, List<String> modalities, String inputs, String gpu, List<String> outputs, String trainingData,
                        boolean nonCommercial) {

    public static final int MAX_MODELS = 64;
    private static final int MAX_TEXT = 512;
    private static final int MAX_LIST = 16;
    /** 確認の記録の鍵で区切りに使う "/" を含めない。 */
    private static final Pattern MODEL_ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");

    static List<ModelSpec> sanitize(List<Map<String, Object>> raw, Consumer<String> reject) {
        List<ModelSpec> out = new ArrayList<>();
        Set<String> keys = new LinkedHashSet<>();
        for (Map<String, Object> m : raw == null ? List.<Map<String, Object>>of() : raw) {
            if (out.size() >= MAX_MODELS) {
                reject.accept("more than " + MAX_MODELS + " models (extra ones dropped)");
                break;
            }
            String modelId = m != null && m.get("id") instanceof String s && MODEL_ID.matcher(s).matches() ? s : null;
            String name = m == null ? null : label(m.get("name"));
            String version = m == null ? null : label(m.get("version"));
            Object rawSha = m == null ? null : m.get("weightsSha256");
            String sha = rawSha instanceof String s && s.matches("[0-9a-fA-F]{64}") ? s.toLowerCase(Locale.ROOT) : null;
            // 壊れたハッシュを落として受けると、重みの差し替えに気付けなくなる
            if (modelId == null || name == null || version == null || (rawSha != null && sha == null)
                    || !keys.add(modelId + "/" + version)) {
                reject.accept("model rejected: " + (m == null ? null : m.get("id")));
                continue;
            }
            out.add(new ModelSpec(modelId, name, version, capabilities(m.get("capabilities"), reject), sha, text(m.get("weightsLicense")), text(m.get("codeLicense")),
                    list(m.get("modalities")), text(m.get("inputs")), text(m.get("gpu")), list(m.get("outputs")),
                    text(m.get("trainingData")), Boolean.TRUE.equals(m.get("nonCommercial"))));
        }
        return out;
    }

    private static List<String> capabilities(Object o, Consumer<String> reject) {
        List<String> out = new ArrayList<>();
        for (Object c : o instanceof List<?> l ? l : List.of()) {
            if (c instanceof String s && PluginServiceSpec.validCapability(s) && out.size() < MAX_LIST) {
                if (!out.contains(s)) {
                    out.add(s);
                }
            } else {
                reject.accept("model capability rejected: " + c);
            }
        }
        return List.copyOf(out);
    }

    private static String label(Object o) {
        String s = o instanceof String v ? v.trim() : "";
        return s.isEmpty() || s.length() > 64 || s.indexOf('\\') >= 0 ? null : s;
    }

    private static String text(Object o) {
        if (!(o instanceof String s) || s.isBlank()) {
            return null;
        }
        String v = s.strip();
        return v.length() <= MAX_TEXT ? v : v.substring(0, MAX_TEXT - 1) + "…";
    }

    private static List<String> list(Object o) {
        if (!(o instanceof List<?> l)) {
            return null;
        }
        List<String> out = l.stream().map(ModelSpec::text).filter(java.util.Objects::nonNull).limit(MAX_LIST).toList();
        return out.isEmpty() ? null : out;
    }
}
