/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vis.graphynext.plugin.net.PluginNetPolicy.Refused;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** 通信の代行で出てよい相手か（SSRF の守り）。名前の解決は偽物に差し替える。 */
class PluginNetPolicyTest {

    private final Map<String, String[]> dns = new HashMap<>();

    private PluginNetPolicy policy(boolean testLoopback) {
        return new PluginNetPolicy(host -> {
            String[] ips = dns.get(host);
            if (ips == null) {
                throw new UnknownHostException(host);
            }
            InetAddress[] out = new InetAddress[ips.length];
            for (int i = 0; i < ips.length; i++) {
                out[i] = InetAddress.getByName(ips[i]); // 数値の表記だけを渡す（問い合わせは起きない）
            }
            return out;
        }, testLoopback);
    }

    private static final List<String> HOSTS = List.of("data.example.org", "inner.example.org", "localhost", "127.0.0.1");

    @Test
    void 宣言した公開のホストへの_https_は通す() throws Exception {
        dns.put("data.example.org", new String[] { "93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946" });
        assertThat(policy(false).check("https://data.example.org/api/records?q=ct", HOSTS).getHost())
                .isEqualTo("data.example.org");
        assertThat(policy(false).check("https://DATA.example.org:443/x", HOSTS)).isNotNull();
    }

    @Test
    void 形とスキームとポートで断る() {
        dns.put("data.example.org", new String[] { "93.184.216.34" });
        PluginNetPolicy p = policy(false);
        for (String url : List.of("http://data.example.org/x", "ftp://data.example.org/x", "file:///etc/passwd",
                "https://user:pw@data.example.org/x", "https://data.example.org:8443/x", "data.example.org/x", "",
                "https://[::1]/x", "https://exa mple.org/")) {
            assertThatThrownBy(() -> p.check(url, HOSTS)).as(url).isInstanceOf(Refused.class);
        }
        assertThatThrownBy(() -> p.check(null, HOSTS)).isInstanceOf(Refused.class);
    }

    @Test
    void 宣言に無いホストは断る_部分一致も通さない() {
        dns.put("other.example.org", new String[] { "93.184.216.34" });
        dns.put("evil-data.example.org", new String[] { "93.184.216.34" });
        dns.put("data.example.org.evil.net", new String[] { "93.184.216.34" });
        PluginNetPolicy p = policy(false);
        for (String url : List.of("https://other.example.org/x", "https://evil-data.example.org/x",
                "https://data.example.org.evil.net/x", "https://sub.data.example.org/x")) {
            assertThatThrownBy(() -> p.check(url, HOSTS)).as(url).isInstanceOf(Refused.class)
                    .hasMessageContaining("宣言していない");
        }
        assertThatThrownBy(() -> p.check("https://data.example.org/x", List.of())).isInstanceOf(Refused.class);
        assertThatThrownBy(() -> p.check("https://data.example.org/x", null)).isInstanceOf(Refused.class);
    }

    @Test
    void 解決先が内側のアドレスなら断る() {
        PluginNetPolicy p = policy(false);
        for (String ip : List.of("127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.25", "169.254.169.254", "0.0.0.0",
                "100.64.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1", "fd12::1",
                "::ffff:10.0.0.1", "::ffff:127.0.0.1")) {
            dns.put("inner.example.org", new String[] { ip });
            assertThatThrownBy(() -> p.check("https://inner.example.org/x", HOSTS)).as(ip).isInstanceOf(Refused.class)
                    .hasMessageContaining("公開のアドレスではない");
        }
    }

    @Test
    void 解決先に内側のアドレスが_1_つでも混ざれば断る() {
        dns.put("inner.example.org", new String[] { "93.184.216.34", "192.168.1.25" });
        assertThatThrownBy(() -> policy(false).check("https://inner.example.org/x", HOSTS)).isInstanceOf(Refused.class);
    }

    @Test
    void 解決できないホストは断る() {
        assertThatThrownBy(() -> policy(false).check("https://data.example.org/x", HOSTS)).isInstanceOf(Refused.class)
                .hasMessageContaining("解決できません");
    }

    @Test
    void この端末への通信は_宣言していても製品では断る() {
        PluginNetPolicy p = policy(false);
        for (String url : List.of("http://127.0.0.1:8080/x", "https://127.0.0.1/x", "http://localhost:28750/x")) {
            assertThatThrownBy(() -> p.check(url, HOSTS)).as(url).isInstanceOf(Refused.class)
                    .hasMessageContaining("この端末");
        }
    }

    @Test
    void 検査用の設定のときだけ_宣言したループバックへ出る() throws Exception {
        PluginNetPolicy p = policy(true);
        assertThat(p.check("http://127.0.0.1:8080/x", HOSTS)).isNotNull();
        assertThat(p.check("http://localhost:8080/x", HOSTS)).isNotNull();
        // 検査用の設定でも、宣言に無いループバック・ほかの内側のアドレスは通さない
        assertThatThrownBy(() -> p.check("http://127.0.0.1:8080/x", List.of("data.example.org"))).isInstanceOf(Refused.class);
        dns.put("inner.example.org", new String[] { "192.168.1.25" });
        assertThatThrownBy(() -> p.check("https://inner.example.org/x", HOSTS)).isInstanceOf(Refused.class);
    }
}
