/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.settings;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 以前の版が作った設定の表は、値の列が 4000 文字しかない。{@code ddl-auto: update} は列を広げないので、
 * 起動時に広げる（値は変わらない）。
 */
@Component
class SettingSchemaUpgrade implements ApplicationRunner {

    private final JdbcTemplate jdbc;

    SettingSchemaUpgrade(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void run(ApplicationArguments args) {
        List<Integer> length = jdbc.queryForList(
                "SELECT character_maximum_length FROM information_schema.columns"
                        + " WHERE lower(table_name) = 'app_setting' AND lower(column_name) = 'setting_value'",
                Integer.class);
        if (length.stream().anyMatch(n -> n != null && n < Setting.VALUE_LENGTH)) {
            jdbc.execute("ALTER TABLE app_setting ALTER COLUMN setting_value SET DATA TYPE VARCHAR("
                    + Setting.VALUE_LENGTH + ")");
        }
    }
}
