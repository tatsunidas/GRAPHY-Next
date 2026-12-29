/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.settings;

import java.util.Map;

/**
 * この PC の利用者（操作者）。認証はせず、利用者が自分で入れた値（自己申告）。保存は設定の KV で、
 * 画面は {@code PUT /api/settings} に {@link #NAME_KEY} などを送る。
 */
public record OperatorProfile(String name, String affiliation, String role) {

    public static final String NAME_KEY = "operator.name";
    public static final String AFFILIATION_KEY = "operator.affiliation";
    /** 値の一覧は画面が持つ（本体は文字列として扱う）。 */
    public static final String ROLE_KEY = "operator.role";

    public static OperatorProfile from(Map<String, String> settings) {
        return new OperatorProfile(clean(settings.get(NAME_KEY)), clean(settings.get(AFFILIATION_KEY)),
                clean(settings.get(ROLE_KEY)));
    }

    private static String clean(String s) {
        // 全角空白や改行だけの名前を「入力あり」にしない
        return s == null ? "" : s.replaceAll("\\p{Cntrl}", " ").strip();
    }
}
