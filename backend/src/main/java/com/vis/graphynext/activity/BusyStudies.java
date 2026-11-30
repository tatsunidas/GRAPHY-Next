/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.activity;

import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * いま実行中・待ちの処理（書き出し・抽出・解析・匿名化・送信）が読んでいる検査（メモリのみ）。
 * 一括の削除・移動と自動削除は、ここにある検査を消さない。
 *
 * <p>処理の側は {@link #hold} で登録し、終了・失敗・中止のどれでも必ず閉じる（try-with-resources か finally）。
 * 同じ検査を複数の処理が読めるので数える。
 */
@Component
public class BusyStudies {

    private final Map<String, Integer> counts = new ConcurrentHashMap<>();

    /** 登録の持ち主。閉じるのは 1 回だけ効く。 */
    public interface Hold extends AutoCloseable {
        @Override
        void close();
    }

    public Hold hold(Collection<String> studyUids) {
        List<String> held = studyUids == null ? List.of()
                : studyUids.stream().filter(Objects::nonNull).filter(s -> !s.isBlank()).distinct().toList();
        held.forEach(s -> counts.merge(s, 1, Integer::sum));
        AtomicBoolean closed = new AtomicBoolean();
        return () -> {
            if (closed.compareAndSet(false, true)) {
                held.forEach(s -> counts.computeIfPresent(s, (k, v) -> v <= 1 ? null : v - 1));
            }
        };
    }

    public boolean isBusy(String studyUid) {
        return counts.containsKey(studyUid);
    }

    public Set<String> snapshot() {
        return new HashSet<>(counts.keySet());
    }
}
