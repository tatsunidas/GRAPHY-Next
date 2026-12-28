/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

/**
 * スタディ検索の絞り込み条件。各項目は null/空で無条件。
 *
 * @param studyDateFrom 検査日 開始(YYYYMMDD, 含む)
 * @param studyDateTo   検査日 終了(YYYYMMDD, 含む)
 * @param modality      モダリティ（カンマ区切りで複数可。例 "CT,MR"）
 * @param onlyMissingPatientInfo true で、患者 ID か氏名が空（null・空文字）のものだけ。匿名化などで空になった検査を
 *                      見つけるための条件で、部分一致の検索（空には何も一致しない）では拾えない
 * @param excludeHidden true で、利用者が非表示にした検査を外す。メイン画面の検索の一覧だけが指定する
 * @param patientIdMatch 患者 ID の一致の方式（{@code contains} / {@code prefix} / {@code exact}。null は contains）。
 *                      どれも大文字・小文字を区別しない
 * @param patientNameMatch 患者氏名の一致の方式（同上）
 * @param patientSex    患者の性別（M・F・O。null は絞らない）
 * @param patientBirthDate 患者の生年月日（YYYYMMDD の 1 日、または {@code from-to}・{@code from-}・{@code -to} の範囲。null は絞らない）
 */
public record StudySearch(String patientId, String patientName, String studyDateFrom, String studyDateTo,
                          String modality, String accessionNumber, boolean onlyMissingPatientInfo,
                          boolean excludeHidden, String patientIdMatch, String patientNameMatch,
                          String patientSex, String patientBirthDate) {

    private static final java.util.List<String> MATCHES = java.util.List.of("contains", "prefix", "exact");

    public StudySearch {
        requireMatch(patientIdMatch);
        requireMatch(patientNameMatch);
        if (patientSex != null && !patientSex.isBlank() && !java.util.List.of("M", "F", "O").contains(patientSex)) {
            throw new IllegalArgumentException("性別は M・F・O のどれかです: " + patientSex);
        }
        if (patientBirthDate != null && !patientBirthDate.isBlank()
                && !patientBirthDate.matches("\\d{8}|\\d{8}-\\d{8}|\\d{8}-|-\\d{8}")) {
            throw new IllegalArgumentException("生年月日は YYYYMMDD か、from-to・from-・-to の範囲で指定してください: " + patientBirthDate);
        }
    }

    public StudySearch(String patientId, String patientName, String studyDateFrom, String studyDateTo,
                       String modality, String accessionNumber, boolean onlyMissingPatientInfo,
                       boolean excludeHidden, String patientIdMatch, String patientNameMatch) {
        this(patientId, patientName, studyDateFrom, studyDateTo, modality, accessionNumber, onlyMissingPatientInfo,
                excludeHidden, patientIdMatch, patientNameMatch, null, null);
    }

    /** 生年月日の条件の開始（含む）。無ければ null。 */
    public String birthFrom() {
        if (patientBirthDate == null) {
            return null;
        }
        int i = patientBirthDate.indexOf('-');
        String v = i < 0 ? patientBirthDate : patientBirthDate.substring(0, i);
        return v.isEmpty() ? null : v;
    }

    /** 生年月日の条件の終了（含む）。無ければ null。 */
    public String birthTo() {
        if (patientBirthDate == null) {
            return null;
        }
        int i = patientBirthDate.indexOf('-');
        String v = i < 0 ? patientBirthDate : patientBirthDate.substring(i + 1);
        return v.isEmpty() ? null : v;
    }

    private static void requireMatch(String match) {
        if (match != null && !match.isBlank() && !MATCHES.contains(match)) {
            throw new IllegalArgumentException("一致の方式は contains・prefix・exact のどれかです: " + match);
        }
    }

    public StudySearch(String patientId, String patientName, String studyDateFrom, String studyDateTo,
                       String modality, String accessionNumber, boolean onlyMissingPatientInfo, boolean excludeHidden) {
        this(patientId, patientName, studyDateFrom, studyDateTo, modality, accessionNumber, onlyMissingPatientInfo,
                excludeHidden, null, null);
    }

    /** 患者 ID の検索の、SQL の LIKE のパターン（条件が無ければ null）。 */
    public String patientIdPattern() {
        return likePattern(patientId, patientIdMatch);
    }

    /** 患者氏名の検索の、SQL の LIKE のパターン（条件が無ければ null）。 */
    public String patientNamePattern() {
        return likePattern(patientName, patientNameMatch);
    }

    /**
     * 利用者の入力を LIKE のパターンにする。入力の {@code %}・{@code _}・{@code \} は<b>文字として</b>扱う
     * （エスケープ文字は {@code \}）。完全一致は、ワイルドカードを付けない LIKE。
     */
    static String likePattern(String value, String match) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String literal = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        if ("exact".equals(match)) {
            return literal;
        }
        return "prefix".equals(match) ? literal + "%" : "%" + literal + "%";
    }

    public StudySearch(String patientId, String patientName, String studyDateFrom, String studyDateTo,
                       String modality, String accessionNumber, boolean onlyMissingPatientInfo) {
        this(patientId, patientName, studyDateFrom, studyDateTo, modality, accessionNumber, onlyMissingPatientInfo,
                false);
    }

    public StudySearch(String patientId, String patientName, String studyDateFrom, String studyDateTo,
                       String modality, String accessionNumber) {
        this(patientId, patientName, studyDateFrom, studyDateTo, modality, accessionNumber, false);
    }

    /** null/空文字を null に正規化したコピー。 */
    public StudySearch normalized() {
        return new StudySearch(blankToNull(patientId), blankToNull(patientName), blankToNull(studyDateFrom),
                blankToNull(studyDateTo), blankToNull(modality), blankToNull(accessionNumber), onlyMissingPatientInfo,
                excludeHidden, blankToNull(patientIdMatch), blankToNull(patientNameMatch),
                blankToNull(patientSex), blankToNull(patientBirthDate));
    }

    private static String blankToNull(String s) {
        return (s == null || s.isBlank()) ? null : s;
    }
}
