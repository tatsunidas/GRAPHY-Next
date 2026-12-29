/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aireview;

import org.springframework.stereotype.Component;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * AI の分割で［確定］した時点のマスク（画面が作った圧縮済みのバイト列）を、アプリが動いている間だけ持つ。
 * 保存先へは書かない。窓をまたいで（MPR で確定して 2D で保存する）使えるように backend に置く。
 * 合計が上限を超えたら古いものから捨てる（捨てた分の修正量は記録されない）。
 */
@Component
public class AiMaskBaselineStore {

    static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final long MAX_TOTAL = 128L * 1024 * 1024;

    private final Map<String, byte[]> held = new LinkedHashMap<>();
    private long total;

    public synchronized void put(String id, byte[] data) {
        if (data == null || data.length == 0 || data.length > MAX_BYTES) {
            throw new IllegalArgumentException("確定した時点のマスクが大きすぎるか空です");
        }
        byte[] prev = held.remove(id);
        if (prev != null) {
            total -= prev.length;
        }
        held.put(id, data);
        total += data.length;
        for (Iterator<byte[]> it = held.values().iterator(); total > MAX_TOTAL && it.hasNext(); ) {
            total -= it.next().length;
            it.remove();
        }
    }

    public synchronized Optional<byte[]> get(String id) {
        return Optional.ofNullable(held.get(id));
    }
}
