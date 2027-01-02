/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.extract;

import java.util.regex.Pattern;

/** CSV のセルが、表計算ソフトで数式として動かないようにする。画面側の {@code neutralizeFormula} と同じ規則。 */
public final class CsvFormula {

    private static final Pattern NUMBER =
            Pattern.compile("[+-]?((\\d+(\\.\\d*)?|\\.\\d+)([eE][+-]?\\d+)?|Infinity)");

    private CsvFormula() {
    }

    /** 数式と読まれる文字で始まる文字列は、先頭に {@code '} を付ける。数値に読める文字列は変えない。 */
    public static String neutralize(String s) {
        if (s == null || s.isEmpty() || "=+-@\t\r".indexOf(s.charAt(0)) < 0 || NUMBER.matcher(s).matches()) {
            return s;
        }
        return "'" + s;
    }
}
