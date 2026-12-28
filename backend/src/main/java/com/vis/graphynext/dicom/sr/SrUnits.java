/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * 計測 SR（NUM）の単位を、UCUM の式として書くための部品。
 *
 * <p>NUM の単位は MeasurementUnitsCodeSequence の 1 項目で、コーディングスキームは UCUM、
 * CodeValue は <b>UCUM の式</b>、CodeMeaning は人が読む名前にする（PS3.16 の UCUM の使い方）。
 * 以前は呼び出し側の文字列を、CodeValue にも CodeMeaning にもそのまま入れていた。
 *
 * <p>規則（{@link #of}）:
 * <ol>
 *   <li>PS3.16 CID 85（SUV Unit）にある式は、標準の CodeMeaning で書く。
 *       SUV の単位で {@code g/ml{SUVlbm(Janma)}} のように 16 文字を超える式は、
 *       CodeValue の代わりに LongCodeValue（0008,0119）に入れる（CodeValue は SH で 16 文字まで）。</li>
 *   <li>UCUM の式として読めるもの（ここで扱う単位の範囲）は、そのまま CodeValue に書く。</li>
 *   <li>{@code HU} は {@code [hnsf'U]}（Hounsfield unit）に直す。DICOM の RescaleType の綴りで、UCUM の式ではない。</li>
 *   <li>どれでもないもの（{@code px} など）は断らず、UCUM の注釈 {@code {px}} として書く
 *       （注釈は単位を持たない UCUM の式として正しい。人が読む名前は CodeMeaning に元の綴りで残す）。
 *       注釈にできない文字（空白・非 ASCII・括弧・バックスラッシュ）を含むものは断る。</li>
 * </ol>
 *
 * <p><b>数値は換算しない。</b>単位の書き方を直すだけで、値は変えない。
 */
final class SrUnits {

    /** CodeValue（SH）の最大長。 */
    static final int SH_MAX = 16;
    /** CodeMeaning（LO）の最大長。 */
    static final int LO_MAX = 64;

    /**
     * 単位 1 つ。{@code codeValue} と {@code longCodeValue} は、どちらか一方だけが入る
     * （16 文字以内なら codeValue、超えるなら longCodeValue）。スキームは常に UCUM。
     */
    record UnitCode(String codeValue, String longCodeValue, String meaning) {
        /** 式そのもの。 */
        String expression() {
            return codeValue != null ? codeValue : longCodeValue;
        }
    }

    /** PS3.16 2026e CID 85（SUV Unit）。コード値 → CodeMeaning。 */
    static final Map<String, String> CID_85 = new LinkedHashMap<>();

    static {
        CID_85.put("g/ml{SUVbw}", "Standardized Uptake Value body weight");
        CID_85.put("g/ml{SUVlbm}", "Standardized Uptake Value lean body mass (James)");
        CID_85.put("g/ml{SUVlbm(James128)}", "Standardized Uptake Value lean body mass (James 128 multiplier)");
        CID_85.put("g/ml{SUVlbm(Janma)}", "Standardized Uptake Value lean body mass (Janma)");
        CID_85.put("cm2/ml{SUVbsa}", "Standardized Uptake Value body surface area");
        CID_85.put("g/ml{SUVibw}", "Standardized Uptake Value ideal body weight");
    }

    /** 人が読む名前。無いものは式そのものを名前にする。 */
    private static final Map<String, String> MEANING = Map.ofEntries(
            Map.entry("mm", "millimeter"), Map.entry("cm", "centimeter"), Map.entry("m", "meter"),
            Map.entry("mm2", "square millimeter"), Map.entry("cm2", "square centimeter"),
            Map.entry("mm3", "cubic millimeter"), Map.entry("cm3", "cubic centimeter"),
            Map.entry("mL", "milliliter"), Map.entry("ml", "milliliter"), Map.entry("L", "liter"),
            Map.entry("g", "gram"), Map.entry("kg", "kilogram"), Map.entry("mg", "milligram"),
            Map.entry("Gy", "gray"), Map.entry("Bq", "becquerel"), Map.entry("Bq.s", "becquerel second"),
            Map.entry("MBq", "megabecquerel"), Map.entry("h", "hour"), Map.entry("min", "minute"),
            Map.entry("s", "second"), Map.entry("d", "day"), Map.entry("%", "percent"),
            Map.entry("1", "no units"), Map.entry("deg", "degree"),
            Map.entry("[hnsf'U]", "Hounsfield unit"), Map.entry("{score}", "score"));

    /** 綴りの別名 → UCUM の式。 */
    private static final Map<String, String> ALIAS = Map.of("HU", "[hnsf'U]");

    private SrUnits() {
    }

    /** 単位の文字列から、NUM の単位コードを作る。書けない文字列は {@link IllegalArgumentException}。 */
    static UnitCode of(String unit) {
        if (unit == null || unit.isBlank()) {
            throw new IllegalArgumentException("単位が空です");
        }
        String u = unit.trim();
        u = ALIAS.getOrDefault(u, u);
        String standardMeaning = CID_85.get(u);
        if (standardMeaning != null) {
            return code(u, standardMeaning);
        }
        if (isUcum(u)) {
            return code(u, MEANING.getOrDefault(u, clipMeaning(u)));
        }
        // UCUM として読めない。注釈にできる文字だけなら注釈 {…} にして、元の綴りを意味に残す。
        if (isAnnotationBody(u)) {
            return code("{" + u + "}", clipMeaning(u));
        }
        throw new IllegalArgumentException("単位を UCUM の式として書けません（空白・非 ASCII・括弧・バックスラッシュは使えません）: " + unit);
    }

    private static UnitCode code(String expr, String meaning) {
        if (meaning.length() > LO_MAX) {
            throw new IllegalArgumentException("単位の名前が 64 文字を超えます: " + meaning);
        }
        return expr.length() <= SH_MAX ? new UnitCode(expr, null, meaning) : new UnitCode(null, expr, meaning);
    }

    private static String clipMeaning(String s) {
        if (s.length() > LO_MAX) {
            throw new IllegalArgumentException("単位が長すぎます（64 文字まで）: " + s);
        }
        return s;
    }

    // ------------------------------------------------------------------
    // UCUM の式の判定（このアプリが扱う範囲）
    // ------------------------------------------------------------------

    /** 接頭辞（SI。ほかと紛れる h・d・da は含めない）。 */
    private static final Set<String> PREFIX = Set.of("T", "G", "M", "k", "c", "m", "u", "n", "p", "f");
    /** 接頭辞を付けられる基本の単位。 */
    private static final Set<String> ATOM = Set.of("m", "g", "s", "l", "L", "mol", "Gy", "Bq", "Sv", "Hz", "N", "Pa", "J", "W",
            "K", "rad", "deg", "min", "h", "d", "wk", "a");
    /** 角括弧の単位（任意の接頭辞は付けない）。 */
    private static final Set<String> BRACKET = Set.of("[hnsf'U]", "[IU]", "[ppth]", "[ppm]", "[pi]");
    /** 接頭辞を付けない単位（時間などは min・h・d・wk・a に接頭辞を付けると別の単位に見えるので除く）。 */
    private static final Set<String> NO_PREFIX = Set.of("min", "h", "d", "wk", "a", "deg");

    /** UCUM の式として読めるか。範囲: 上の単位・接頭辞、{@code . /} の積と商、整数の冪、注釈 {@code {…}}、{@code %}、整数。 */
    static boolean isUcum(String s) {
        if (s == null || s.isEmpty() || s.length() > 80) {
            return false;
        }
        int[] pos = {0};
        if (s.charAt(0) == '/') {
            pos[0]++;
        }
        if (!term(s, pos)) {
            return false;
        }
        return pos[0] == s.length();
    }

    private static boolean term(String s, int[] p) {
        if (!factor(s, p)) {
            return false;
        }
        while (p[0] < s.length() && (s.charAt(p[0]) == '.' || s.charAt(p[0]) == '/')) {
            p[0]++;
            if (!factor(s, p)) {
                return false;
            }
        }
        return true;
    }

    private static boolean factor(String s, int[] p) {
        int start = p[0];
        if (start >= s.length()) {
            return false;
        }
        char c = s.charAt(start);
        boolean any = false;
        if (c == '{') {
            return annotation(s, p); // 注釈だけ（{score} など）
        }
        if (Character.isDigit(c)) {
            while (p[0] < s.length() && Character.isDigit(s.charAt(p[0]))) {
                p[0]++;
            }
            any = true;
        } else if (c == '%') {
            p[0]++;
            any = true;
        } else if (c == '[') {
            int end = s.indexOf(']', start);
            if (end < 0 || !BRACKET.contains(s.substring(start, end + 1))) {
                return false;
            }
            p[0] = end + 1;
            any = true;
        } else {
            int end = start;
            while (end < s.length() && Character.isLetter(s.charAt(end))) {
                end++;
            }
            // 長い綴りを先に試す（"min" を m と in に割らない）。
            String letters = s.substring(start, end);
            int used = matchAtom(letters);
            if (used <= 0) {
                return false;
            }
            p[0] = start + used;
            any = true;
        }
        if (any && p[0] < s.length()) {
            char n = s.charAt(p[0]);
            if (Character.isDigit(n) || ((n == '+' || n == '-') && p[0] + 1 < s.length()
                    && Character.isDigit(s.charAt(p[0] + 1)) && Character.isLetter(s.charAt(start)))) {
                // 冪（m2・cm2・s-1）。数字だけの因子（"1"）の直後の数字は冪ではなく桁なので、上で読み切っている。
                if (n == '+' || n == '-') {
                    p[0]++;
                }
                while (p[0] < s.length() && Character.isDigit(s.charAt(p[0]))) {
                    p[0]++;
                }
            }
            if (p[0] < s.length() && s.charAt(p[0]) == '{') {
                return annotation(s, p);
            }
        }
        return any;
    }

    /** 文字列の先頭から読める単位（接頭辞つきを含む）の長さ。読めなければ 0。 */
    private static int matchAtom(String letters) {
        // 接頭辞なしで全体が単位
        if (ATOM.contains(letters)) {
            return letters.length();
        }
        // 先頭が単位の綴りで、その後ろが冪や演算子に続く場合は、letters の前方一致で最長を探す
        for (int len = letters.length(); len >= 1; len--) {
            String head = letters.substring(0, len);
            if (ATOM.contains(head)) {
                return len;
            }
            if (len >= 2 && PREFIX.contains(head.substring(0, 1)) && ATOM.contains(head.substring(1))
                    && !NO_PREFIX.contains(head.substring(1))) {
                return len;
            }
        }
        return 0;
    }

    private static boolean annotation(String s, int[] p) {
        int end = p[0] + 1;
        while (end < s.length() && s.charAt(end) != '}') {
            if (!annotationChar(s.charAt(end))) {
                return false;
            }
            end++;
        }
        if (end >= s.length() || end == p[0] + 1) {
            return false; // 閉じていない・空
        }
        p[0] = end + 1;
        return true;
    }

    /** 注釈に使える文字: ASCII の印字可能文字（空白を除く）から、括弧とバックスラッシュを除いたもの。 */
    private static boolean annotationChar(char c) {
        return c >= 0x21 && c <= 0x7E && c != '{' && c != '}' && c != '\\';
    }

    private static boolean isAnnotationBody(String s) {
        if (s.isEmpty()) {
            return false;
        }
        for (int i = 0; i < s.length(); i++) {
            if (!annotationChar(s.charAt(i))) {
                return false;
            }
        }
        return true;
    }
}
