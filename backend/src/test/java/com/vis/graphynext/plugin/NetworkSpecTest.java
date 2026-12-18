/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** plugin.json の network の宣言: 通るもの・捨てるもの。 */
class NetworkSpecTest {

    private final List<String> rejected = new ArrayList<>();

    private NetworkSpec sanitize(Map<String, Object> raw, List<String> permissions) {
        return NetworkSpec.sanitize(raw, permissions, rejected::add);
    }

    @Test
    void 権限が無ければ宣言ごと捨てる() {
        assertThat(sanitize(Map.of("hosts", List.of("zenodo.org")), List.of("ai-tools"))).isNull();
        assertThat(rejected).hasSize(1);
        assertThat(sanitize(null, List.of("network"))).isNull();
    }

    @Test
    void ホスト名は小文字にそろえ_形が正しいものだけ通す() {
        NetworkSpec s = sanitize(Map.of("hosts", List.of("Zenodo.org", "services.cancerimagingarchive.net",
                "10.0.0.1", "192.168.1.5", "*.example.com", "example.com/path", "https://example.com", "example",
                "[::1]", "a..b.com", 42)), List.of("network"));
        assertThat(s.hosts()).containsExactly("zenodo.org", "services.cancerimagingarchive.net");
        assertThat(rejected).hasSize(9);
        assertThat(s.secrets()).isNull();
    }

    @Test
    void 通るホストが無ければ宣言ごと捨てる() {
        assertThat(sanitize(Map.of("hosts", List.of("10.0.0.1")), List.of("network"))).isNull();
        assertThat(sanitize(Map.of(), List.of("network"))).isNull();
    }

    @Test
    void 秘密は宣言したホスト宛てで_形が正しいものだけ通す() {
        NetworkSpec s = sanitize(Map.of(
                "hosts", List.of("www.kaggle.com", "zenodo.org"),
                "secrets", List.of(
                        Map.of("name", "kaggle", "host", "www.kaggle.com", "scheme", "basic"),
                        Map.of("name", "kaggle", "host", "zenodo.org", "scheme", "bearer"),      // 名前の重複
                        Map.of("name", "other", "host", "evil.example.com", "scheme", "bearer"), // 宣言外のホスト
                        Map.of("name", "weird", "host", "zenodo.org", "scheme", "cookie"),       // 知らない方式
                        Map.of("name", "Bad Name", "host", "zenodo.org", "scheme", "bearer"),
                        "not-an-object")),
                List.of("network"));
        assertThat(s.secrets()).containsExactly(new NetworkSpec.Secret("kaggle", "www.kaggle.com", "basic"));
        assertThat(s.secret("kaggle").scheme()).isEqualTo("basic");
        assertThat(s.secret("other")).isNull();
        assertThat(rejected).hasSize(5);
    }
}
