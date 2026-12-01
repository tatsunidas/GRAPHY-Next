/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.retention;

import org.springframework.stereotype.Component;

import java.util.Collection;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * ビューアで開いている検査（メモリのみ）。検査を開いた画面が自分の ID を添えて登録し、閉じるときに解除する。
 * 画面は backend の再起動に備えて一定間隔で登録を出し直すので、回数ではなく「開いている画面の ID の集合」で持つ
 * （回数で数えると、出し直しの分だけ増え、閉じても使用中のまま残る）。ウィンドウが落ちて解除し損ねた分は、
 * backend の再起動まで守られたまま残る（安全側。時間切れの数字は置かない）。
 */
@Component
public class InUseRegistry {

    private final Map<String, Set<String>> holders = new ConcurrentHashMap<>();

    public void register(Collection<String> studyUids, String holder) {
        for (String s : studyUids) {
            if (s != null && !s.isBlank()) {
                holders.compute(s, (k, v) -> {
                    Set<String> set = v == null ? ConcurrentHashMap.newKeySet() : v;
                    set.add(key(holder));
                    return set;
                });
            }
        }
    }

    public void release(Collection<String> studyUids, String holder) {
        for (String s : studyUids) {
            if (s != null) {
                holders.computeIfPresent(s, (k, v) -> {
                    v.remove(key(holder));
                    return v.isEmpty() ? null : v;
                });
            }
        }
    }

    public Set<String> snapshot() {
        return new HashSet<>(holders.keySet());
    }

    public boolean isInUse(String studyUid) {
        return holders.containsKey(studyUid);
    }

    private static String key(String holder) {
        return holder == null ? "" : holder;
    }
}
