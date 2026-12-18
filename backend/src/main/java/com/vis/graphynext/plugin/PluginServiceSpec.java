/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * プラグインが {@code plugin.json} の {@code services[]} で宣言する、<b>他のプラグインから呼ばれる</b>サービス 1 件（H80）。
 *
 * <p>AI アシスタント向けの {@link AiToolSpec} とは別物（呼び手が人でなくプラグイン）。引数の型は同じ閉じた集合を使う。
 * 宣言は信頼できない入力なので、{@link #sanitize} が作り直した値だけを配信する。
 *
 * <ul>
 *   <li>{@code capability}: 能力名（例 {@code segmentation.lung-lobes}）。呼ぶ側は能力名で頼み、答える提供側は問わない。</li>
 *   <li>{@code contract}: その能力の契約の版 {@code MAJOR.MINOR}。<b>同じ MAJOR の中は追加のみ</b>
 *       （必須引数・結果の項目の削除や意味の変更は MAJOR を上げる）。必須（書き忘れると互換が守られない）。</li>
 *   <li>呼ばれる側は {@code callableBy}（呼んでよいプラグイン id）を必ず宣言する。許可は呼ばれる側が決める。</li>
 * </ul>
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record PluginServiceSpec(String name, String capability, String contract, String description, String effect,
                                Map<String, Object> parameters, Integer timeoutSec) {

    /** 他のプラグインを呼ぶ側が持つ権限（plugin.json の permissions）。 */
    public static final String CALL_PERMISSION = "plugin-call";
    public static final int MAX_SERVICES_PER_PLUGIN = 8;
    public static final int MAX_CALLABLE_BY = 8;
    public static final int MAX_REQUIRES = 8;
    private static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9_]{0,39}$");
    private static final Pattern CAPABILITY = Pattern.compile("^[a-z][a-z0-9-]{0,29}(\\.[a-z][a-z0-9-]{0,29}){1,3}$");
    private static final Pattern CONTRACT = Pattern.compile("^\\d{1,3}\\.\\d{1,3}$");
    private static final Pattern PLUGIN_ID = Pattern.compile("^[a-z][a-z0-9-]{0,59}$");
    private static final String CMP = "(?:>=|<=|>|<|=)?\\d{1,3}(?:\\.\\d{1,3}){0,2}";
    private static final Pattern RANGE = Pattern.compile("^" + CMP + "(?: " + CMP + "){0,3}$");
    private static final List<String> EFFECTS = List.of("read", "display", "write");

    /** 契約の範囲（{@code >=1.0 <2.0} のように比較子を空白で並べる）の形が正しいか。 */
    public static boolean validRange(String r) {
        return r != null && RANGE.matcher(r).matches();
    }

    /** 能力名の形が正しいか。 */
    public static boolean validCapability(String c) {
        return c != null && CAPABILITY.matcher(c).matches();
    }

    /** プラグイン id の形が正しいか（{@code callableBy}・{@code engines.plugins} のキー）。 */
    public static boolean validPluginId(String id) {
        return id != null && PLUGIN_ID.matcher(id).matches();
    }

    /**
     * 宣言を検査して配信形に作り直す。通ったものだけを返し、通らないものは理由を {@code reject} に渡す（ログ用）。
     * {@code callableBy} が無い・不正なら、サービスは 1 件も配信しない（誰にも呼ばれないサービスは宣言として意味が無く、
     * 許可を書き忘れたまま公開されるのを防ぐ）。
     */
    static List<PluginServiceSpec> sanitize(List<Map<String, Object>> raw, List<String> callableBy,
                                            java.util.function.Consumer<String> reject) {
        if (raw == null || raw.isEmpty()) return List.of();
        if (!validCallableBy(callableBy)) {
            reject.accept("services declared without a valid callableBy (1.." + MAX_CALLABLE_BY + " plugin ids)");
            return List.of();
        }
        List<PluginServiceSpec> out = new ArrayList<>();
        for (Map<String, Object> t : raw) {
            if (out.size() >= MAX_SERVICES_PER_PLUGIN) {
                reject.accept("more than " + MAX_SERVICES_PER_PLUGIN + " services (extra ones dropped)");
                break;
            }
            try {
                out.add(one(t, out));
            } catch (IllegalArgumentException e) {
                reject.accept("service dropped: " + e.getMessage());
            }
        }
        return List.copyOf(out);
    }

    /** {@code callableBy} が 1〜{@value #MAX_CALLABLE_BY} 件の正しいプラグイン id か。 */
    public static boolean validCallableBy(List<String> callableBy) {
        return callableBy != null && !callableBy.isEmpty() && callableBy.size() <= MAX_CALLABLE_BY
                && callableBy.stream().allMatch(PluginServiceSpec::validPluginId);
    }

    /**
     * 呼ぶ側の宣言（{@code requires}）を検査して作り直す。能力名と範囲の形が正しいものだけ。
     * 範囲が壊れていれば捨てず {@link IllegalArgumentException}（呼べると思って導入したのに実行時に全部拒否される事故を避ける）。
     */
    public static Map<String, String> sanitizeRequires(Map<String, String> raw) {
        if (raw == null || raw.isEmpty()) return null;
        if (raw.size() > MAX_REQUIRES) throw new IllegalArgumentException("requires has more than " + MAX_REQUIRES + " entries");
        Map<String, String> out = new LinkedHashMap<>();
        for (Map.Entry<String, String> e : raw.entrySet()) {
            if (!validCapability(e.getKey())) throw new IllegalArgumentException("requires: bad capability '" + e.getKey() + "'");
            if (!validRange(e.getValue())) throw new IllegalArgumentException("requires." + e.getKey() + ": bad range '" + e.getValue() + "'");
            out.put(e.getKey(), e.getValue());
        }
        return out;
    }

    private static PluginServiceSpec one(Map<String, Object> t, List<PluginServiceSpec> already) {
        if (t == null) throw new IllegalArgumentException("null entry");
        for (String k : t.keySet()) {
            if (!List.of("name", "capability", "contract", "description", "effect", "parameters", "timeoutSec").contains(k)) {
                throw new IllegalArgumentException("unknown key '" + k + "'");
            }
        }
        String name = str(t.get("name"));
        if (name == null || !NAME.matcher(name).matches()) throw new IllegalArgumentException("bad name");
        if (already.stream().anyMatch(a -> a.name().equals(name))) throw new IllegalArgumentException("duplicate name " + name);
        String capability = str(t.get("capability"));
        if (!validCapability(capability)) throw new IllegalArgumentException(name + ": bad capability");
        String contract = str(t.get("contract"));
        if (contract == null || !CONTRACT.matcher(contract).matches()) {
            throw new IllegalArgumentException(name + ": contract (MAJOR.MINOR) is required");
        }
        String effect = str(t.get("effect"));
        if (effect == null || !EFFECTS.contains(effect)) {
            throw new IllegalArgumentException(name + ": effect must be read, display or write (got " + effect + ")");
        }
        String desc = str(t.get("description"));
        if (desc == null || desc.isBlank() || desc.length() > AiToolSpec.MAX_DESCRIPTION) {
            throw new IllegalArgumentException(name + ": description must be 1.." + AiToolSpec.MAX_DESCRIPTION + " chars");
        }
        Integer timeoutSec = null;
        if (t.containsKey("timeoutSec")) {
            if (!(t.get("timeoutSec") instanceof Integer n) || n < AiToolSpec.MIN_TIMEOUT_SEC || n > 3600) {
                throw new IllegalArgumentException(name + ": timeoutSec must be an integer " + AiToolSpec.MIN_TIMEOUT_SEC + "..3600");
            }
            timeoutSec = n;
        }
        return new PluginServiceSpec(name, capability, contract, desc.strip(), effect, AiToolSpec.params(name, t.get("parameters")), timeoutSec);
    }

    private static String str(Object o) {
        return o instanceof String s ? s : null;
    }
}
