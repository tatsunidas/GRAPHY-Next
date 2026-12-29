/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * 利用者が登録した院内の推論サーバー（トークン込み・メモリだけ）。入れられるのは Electron main だけ
 * （{@link InferenceController} の内部経路）。設計: fw/inference-server-design.md
 */
@Service
@Profile("standalone")
public class InferenceServerRegistry {

    public static final String NNINTERACTIVE = "nninteractive";
    public static final String MONAILABEL = "monailabel";
    private static final Set<String> KINDS = Set.of(NNINTERACTIVE, MONAILABEL);
    private static final int MAX = 16;

    public record Incoming(String id, String label, String kind, String url, String token) {
    }

    /** {@code base} は末尾 {@code /} つき。 */
    public record Entry(String id, String label, String kind, URI base, String token) {
        @Override
        public String toString() { // トークンをログに出さない
            return id + "=" + kind + "@" + base.getHost();
        }
    }

    private volatile Map<String, Entry> entries = Map.of();

    /** 丸ごと入れ替える。問題があれば何も変えずに返す。宛先の URL は計算機と同じ規則で検査し直す。 */
    public List<String> replaceAll(List<Incoming> list) {
        List<String> problems = new ArrayList<>();
        Map<String, Entry> next = new LinkedHashMap<>();
        if (list != null && list.size() > MAX) {
            return List.of("too-many");
        }
        for (Incoming in : list == null ? List.<Incoming>of() : list) {
            if (in == null || in.id() == null || !in.id().matches("[a-z0-9-]{1,32}") || next.containsKey(in.id())) {
                problems.add("bad-id");
                continue;
            }
            if (!KINDS.contains(in.kind() == null ? "" : in.kind())) {
                problems.add(in.id() + ":bad-kind");
                continue;
            }
            try {
                URI base = JupyterEndpoint.of(in.url(), null).base();
                String s = base.toString();
                next.put(in.id(), new Entry(in.id(), in.label() == null || in.label().isBlank() ? in.id() : in.label(),
                        in.kind(), URI.create(s.endsWith("/") ? s : s + "/"),
                        in.token() == null || in.token().isBlank() ? null : in.token()));
            } catch (IllegalArgumentException | NullPointerException e) {
                problems.add(in.id() + ":bad-url");
            }
        }
        if (problems.isEmpty()) {
            entries = next;
        }
        return problems;
    }

    public Optional<Entry> get(String id) {
        return Optional.ofNullable(id == null ? null : entries.get(id));
    }

    public List<Entry> all() {
        return List.copyOf(entries.values());
    }
}
