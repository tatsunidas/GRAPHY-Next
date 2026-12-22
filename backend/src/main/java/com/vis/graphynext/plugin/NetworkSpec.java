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
 * プラグインが {@code plugin.json} の {@code network} で宣言する、外部との通信先。
 *
 * <p>プラグインの画面は CSP で外部に出られない。外部の公開データを取りに行くプラグインは、通信先のホストを
 * ここに宣言し、本体（{@code PluginNetService}）に通信を代行させる。<b>宣言に無いホストへは本体が出ない</b>
 * （リダイレクト先も含む）。宣言は信頼できない入力なので、{@link #sanitize} が作り直した値だけを使う。
 *
 * <p>{@code secrets} は、API キーなどを送ってよい相手の宣言。秘密の値は本体（Electron main）が OS の保護領域に
 * 保存し、プラグインには返さない。値は、宣言した {@code host} への要求にだけ {@code scheme} の形で付ける。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record NetworkSpec(List<String> hosts, List<Secret> secrets) {

    /** 利用者に通信先を示して同意を取る権限（plugin.json の permissions）。 */
    public static final String PERMISSION = "network";
    public static final int MAX_HOSTS = 32;
    public static final int MAX_SECRETS = 8;
    public static final List<String> SCHEMES = List.of("basic", "bearer");

    /** 公開のホスト名（ラベルを点でつなぐ。末尾のラベルは英字で始まる＝IP アドレスの形を通さない）。 */
    private static final Pattern HOST = Pattern.compile(
            "^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$");
    /** 検査（手元の偽サーバー）用に、形だけは通す名前。実際に出てよいかは {@code PluginNetPolicy} が決める。 */
    private static final Set<String> LOOPBACK_NAMES = Set.of("localhost", "127.0.0.1");
    private static final Pattern SECRET_NAME = Pattern.compile("^[a-z][a-z0-9_-]{0,31}$");

    /**
     * @param name   秘密の名前（プラグイン内で一意）
     * @param host   送ってよい相手（{@code hosts} のどれか）
     * @param scheme {@code basic}（値は {@code user:key}）か {@code bearer}
     */
    public record Secret(String name, String host, String scheme) {
    }

    /** 宣言を検査して作り直す。{@code permissions} に {@value #PERMISSION} が無い・ホストが 1 つも通らないなら null。 */
    @SuppressWarnings("unchecked")
    static NetworkSpec sanitize(Map<String, Object> raw, List<String> permissions, Consumer<String> reject) {
        if (raw == null) return null;
        if (permissions == null || !permissions.contains(PERMISSION)) {
            reject.accept("network declared without the '" + PERMISSION + "' permission");
            return null;
        }
        Set<String> hosts = new LinkedHashSet<>();
        if (raw.get("hosts") instanceof List<?> list) {
            for (Object o : list) {
                if (hosts.size() >= MAX_HOSTS) {
                    reject.accept("more than " + MAX_HOSTS + " network hosts (extra ones dropped)");
                    break;
                }
                String h = o instanceof String s ? s.trim().toLowerCase(Locale.ROOT) : "";
                if (HOST.matcher(h).matches() || LOOPBACK_NAMES.contains(h)) {
                    hosts.add(h);
                } else {
                    reject.accept("network host rejected: " + String.valueOf(o));
                }
            }
        }
        if (hosts.isEmpty()) {
            reject.accept("network declared without any valid host");
            return null;
        }
        List<Secret> secrets = new ArrayList<>();
        Set<String> names = new LinkedHashSet<>();
        if (raw.get("secrets") instanceof List<?> list) {
            for (Object o : list) {
                if (secrets.size() >= MAX_SECRETS) {
                    reject.accept("more than " + MAX_SECRETS + " network secrets (extra ones dropped)");
                    break;
                }
                if (!(o instanceof Map<?, ?> m)) {
                    reject.accept("network secret rejected: not an object");
                    continue;
                }
                Map<String, Object> s = (Map<String, Object>) m;
                String name = s.get("name") instanceof String v ? v : "";
                String host = s.get("host") instanceof String v ? v.trim().toLowerCase(Locale.ROOT) : "";
                String scheme = s.get("scheme") instanceof String v ? v : "";
                if (!SECRET_NAME.matcher(name).matches() || !hosts.contains(host) || !SCHEMES.contains(scheme)
                        || !names.add(name)) {
                    reject.accept("network secret rejected: " + name);
                    continue;
                }
                secrets.add(new Secret(name, host, scheme));
            }
        }
        return new NetworkSpec(List.copyOf(hosts), secrets.isEmpty() ? null : List.copyOf(secrets));
    }

    public Secret secret(String name) {
        if (secrets == null) return null;
        return secrets.stream().filter(s -> s.name().equals(name)).findFirst().orElse(null);
    }
}
