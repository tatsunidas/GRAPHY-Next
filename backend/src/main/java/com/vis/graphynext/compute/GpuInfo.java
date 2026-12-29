/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * サーバーが返した GPU の状態。{@code nvidia-smi} の表（MONAI Label の {@code GET /logs/gpu}）の 1 台目を読む。
 * 読めない形なら null（推測で埋めない）。
 */
public record GpuInfo(String name, long memoryUsedMiB, long memoryTotalMiB, Integer utilizationPercent, int count) {

    private static final Pattern NAME = Pattern.compile(
            "(?m)^\\|\\s+(\\d+)\\s+(.+?)\\s+(?:On|Off|WDDM|TCC|N/A)\\s+\\|\\s*[0-9A-Fa-f]{8}:");
    private static final Pattern USAGE = Pattern.compile(
            "\\|\\s*(\\d+)MiB\\s*/\\s*(\\d+)MiB\\s*\\|\\s*(?:(\\d+)%|N/A)");

    static GpuInfo parseNvidiaSmi(String text) {
        if (text == null) {
            return null;
        }
        Matcher n = NAME.matcher(text);
        Matcher u = USAGE.matcher(text);
        if (!n.find()) {
            return null;
        }
        String name = n.group(2).strip();
        int count = 1;
        while (n.find()) {
            count++;
        }
        if (!u.find() || name.length() > 64) {
            return null;
        }
        long used = Long.parseLong(u.group(1));
        long total = Long.parseLong(u.group(2));
        Integer util = u.group(3) == null ? null : Integer.valueOf(u.group(3));
        if (total <= 0 || used > total || (util != null && util > 100)) {
            return null;
        }
        return new GpuInfo(name, used, total, util, count);
    }
}
