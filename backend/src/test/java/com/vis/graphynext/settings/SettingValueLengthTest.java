/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.settings;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** DB に置く設定（共通ファイルを使わない構成）は、プラグイン設定の上限まで保存できる。 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:setting-length;DB_CLOSE_DELAY=-1",
        "graphy.settings.global-file=",
        "graphy.dicom.scp.enabled=false",
})
class SettingValueLengthTest {

    /** プラグイン設定の上限（PluginDataController.MAX_SETTINGS_CHARS）。 */
    private static final int LIMIT = 64 * 1024;

    @Autowired
    private SettingsService settings;
    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void keepsAValueAtThePluginLimit() {
        String value = "あ".repeat(LIMIT);
        settings.putAll(Map.of("plugin.settings.probe", value));
        assertEquals(value, settings.getAll().get("plugin.settings.probe"));
    }

    @Test
    void widensTheColumnOfAnExistingDatabase() {
        jdbc.execute("DELETE FROM app_setting");
        jdbc.execute("ALTER TABLE app_setting ALTER COLUMN setting_value SET DATA TYPE VARCHAR(4000)");
        new SettingSchemaUpgrade(jdbc).run(null);
        String value = "x".repeat(LIMIT);
        settings.putAll(Map.of("plugin.settings.old-db", value));
        assertEquals(value, settings.getAll().get("plugin.settings.old-db"));
    }
}
