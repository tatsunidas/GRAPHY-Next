/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 本文の「所見」の見出しの節の終わりに文を足す。今の文章は置き換えない。見出しが無ければ本文の末尾。 */
final class FindingsSection {

    private static final Pattern FINDINGS = Pattern.compile("^(#{1,6})\\s*(所見|Findings)\\b.*$|^(#{1,6})\\s*所見.*$",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern HEADING = Pattern.compile("^(#{1,6})\\s.*$");

    private FindingsSection() {
    }

    static String insert(String body, List<String> sentences) {
        // 行末の 2 つの空白は Markdown の改行。1 文ずつ別の行に出す。
        String block = String.join("  \n", sentences);
        String src = body == null ? "" : body.replace("\r\n", "\n");
        List<String> lines = new ArrayList<>(List.of(src.split("\n", -1)));
        int head = -1;
        int level = 0;
        for (int i = 0; i < lines.size() && head < 0; i++) {
            Matcher m = FINDINGS.matcher(lines.get(i));
            if (m.matches()) {
                head = i;
                level = (m.group(1) != null ? m.group(1) : m.group(3)).length();
            }
        }
        if (head < 0) {
            String trimmed = src.stripTrailing();
            return (trimmed.isEmpty() ? "" : trimmed + "\n\n") + block + "\n";
        }
        int end = head + 1;
        while (end < lines.size()) {
            Matcher m = HEADING.matcher(lines.get(end));
            if (m.matches() && m.group(1).length() <= level) {
                break;
            }
            end++;
        }
        int last = end - 1;
        while (last > head && lines.get(last).isBlank()) {
            last--;
        }
        List<String> out = new ArrayList<>(lines.subList(0, last + 1));
        if (last > head) {
            out.add("");
        }
        out.add(block);
        if (end < lines.size()) {
            out.add("");
            out.addAll(lines.subList(end, lines.size()));
        } else {
            out.add("");
        }
        return String.join("\n", out);
    }
}
