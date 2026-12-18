/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.net;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Collection;
import java.util.Locale;

/**
 * プラグインの通信の代行で、出てよい相手かを決める（OWASP A10 SSRF）。
 *
 * <ul>
 *   <li>https だけ。認証情報を含む URL・既定以外のポートは断る。</li>
 *   <li>ホスト名は、プラグインの宣言（{@code network.hosts}）と完全一致。</li>
 *   <li>名前の解決先が 1 つでもループバック・プライベート・リンクローカルなどなら断る
 *       （公開のホスト名を内側のアドレスへ向けて、端末や施設内の機器を読ませない）。</li>
 * </ul>
 *
 * <p>解決先の検査と実際の接続の間に、名前の解決先を内側へ差し替える手口（DNS rebinding）は、https に限ることで
 * 防ぐ（内側の機器は、その公開のホスト名の証明書を持たないので、接続が成立しない）。https の限定を外さないこと。
 *
 * <p>リダイレクト先も 1 回ずつ同じ検査を通す（呼ぶ側が辿る）。{@code testLoopback} は検査専用で、宣言された
 * {@code 127.0.0.1}・{@code localhost} への http だけを追加で通す。
 */
final class PluginNetPolicy {

    /** 利用者に見せてよい理由で止める。 */
    static final class Refused extends IOException {
        Refused(String message) {
            super(message);
        }
    }

    interface Resolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    private final Resolver resolver;
    private final boolean testLoopback;

    PluginNetPolicy(boolean testLoopback) {
        this(InetAddress::getAllByName, testLoopback);
    }

    PluginNetPolicy(Resolver resolver, boolean testLoopback) {
        this.resolver = resolver;
        this.testLoopback = testLoopback;
    }

    URI check(String url, Collection<String> allowedHosts) throws Refused {
        URI uri;
        try {
            uri = URI.create(url == null ? "" : url.trim());
        } catch (IllegalArgumentException e) {
            throw new Refused("URL の形が正しくありません");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (host.isBlank()) {
            throw new Refused("URL にホストがありません");
        }
        if (uri.getRawUserInfo() != null) {
            throw new Refused("認証情報を含む URL は扱いません");
        }
        if (allowedHosts == null || !allowedHosts.contains(host)) {
            throw new Refused("このプラグインが宣言していない通信先です: " + host);
        }
        boolean loopbackName = host.equals("localhost") || host.equals("127.0.0.1");
        if (loopbackName) {
            if (!testLoopback || !(scheme.equals("http") || scheme.equals("https"))) {
                throw new Refused("この端末への通信は代行しません: " + host);
            }
            return uri;
        }
        if (!scheme.equals("https")) {
            throw new Refused("https の URL だけを扱います");
        }
        if (uri.getPort() != -1 && uri.getPort() != 443) {
            throw new Refused("既定以外のポートへは通信しません");
        }
        InetAddress[] addrs;
        try {
            addrs = resolver.resolve(host);
        } catch (UnknownHostException e) {
            throw new Refused("ホスト名を解決できません: " + host);
        }
        if (addrs == null || addrs.length == 0) {
            throw new Refused("ホスト名を解決できません: " + host);
        }
        for (InetAddress a : addrs) {
            if (!isPublic(a)) {
                throw new Refused("公開のアドレスではない通信先です: " + host);
            }
        }
        return uri;
    }

    /** インターネット上の相手か。内側（端末・LAN・リンクローカル・予約済み）のアドレスは false。 */
    static boolean isPublic(InetAddress a) {
        if (a.isAnyLocalAddress() || a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isSiteLocalAddress()
                || a.isMulticastAddress()) {
            return false;
        }
        byte[] b = a.getAddress();
        if (a instanceof Inet4Address) {
            int b0 = b[0] & 0xff;
            int b1 = b[1] & 0xff;
            if (b0 == 0) return false;                             // 0.0.0.0/8
            if (b0 == 100 && (b1 & 0xc0) == 64) return false;      // 100.64.0.0/10（事業者の共有アドレス）
            if (b0 == 192 && b1 == 0 && (b[2] & 0xff) == 0) return false; // 192.0.0.0/24
            if (b0 == 198 && (b1 == 18 || b1 == 19)) return false; // 198.18.0.0/15
            if (b0 >= 240) return false;                           // 予約済み・ブロードキャスト
            return true;
        }
        if (a instanceof Inet6Address) {
            if ((b[0] & 0xfe) == 0xfc) return false;               // fc00::/7（ユニークローカル）
            boolean mapped = true;                                 // ::ffff:a.b.c.d は中の IPv4 で判定する
            for (int i = 0; i < 10; i++) mapped &= b[i] == 0;
            mapped &= (b[10] & 0xff) == 0xff && (b[11] & 0xff) == 0xff;
            if (mapped) {
                try {
                    return isPublic(InetAddress.getByAddress(new byte[] { b[12], b[13], b[14], b[15] }));
                } catch (UnknownHostException e) {
                    return false;
                }
            }
            return true;
        }
        return false;
    }
}
