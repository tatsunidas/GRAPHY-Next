/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.importer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.settings.SettingsService;

/** 取り込みの並列化: 並列数が 1 でも N でも、取り込む・飛ばす・失敗の数と索引の内容が同じ。設定は次の取り込みから効く。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:importpar;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
class ImportParallelismTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    DicomStorageService storage;
    @Autowired
    DicomInstanceRepository repo;
    @Autowired
    SettingsService settings;

    /** 30 枚の DICOM（2 検査）＋同じ SOP の複製 2 つ＋ DICM の印だけある壊れたファイル＋ DICOM でないファイル。 */
    private Path mixedFolder(String name, String studyPrefix) throws IOException {
        Path dir = Files.createDirectories(tmp.resolve(name));
        for (int i = 0; i < 30; i++) {
            String study = studyPrefix + (i % 2);
            Attributes ds = DicomPhantomFactory.scImage("PAR", study, study + ".ser", study + "." + i);
            DicomPhantomFactory.writeFile(dir.resolve("f" + i + ".dcm"), ds, UID.ExplicitVRLittleEndian);
        }
        Files.copy(dir.resolve("f0.dcm"), dir.resolve("dup1.dcm"));
        Files.copy(dir.resolve("f0.dcm"), dir.resolve("dup2.dcm"));
        byte[] broken = new byte[200];
        broken[128] = 'D';
        broken[129] = 'I';
        broken[130] = 'C';
        broken[131] = 'M';
        Files.write(dir.resolve("broken.dcm"), broken);
        Files.writeString(dir.resolve("note.txt"), "x");
        return dir;
    }

    private long tempFiles() throws IOException {
        Path d = storage.importTempDir();
        if (!Files.isDirectory(d)) {
            return 0;
        }
        try (Stream<Path> s = Files.list(d)) {
            return s.count();
        }
    }

    private ImportService.ImportResult run(String parallelism, Path dir) {
        settings.putAll(Map.of("import.parallelism", parallelism));
        return importService.importPaths(List.of(dir.toString()));
    }

    @Test
    void sameOutcomeForOneAndManyThreads() throws Exception {
        Path a = mixedFolder("a", "1.7.100.");
        Path b = mixedFolder("b", "1.7.200.");
        ImportService.ImportResult one = run("1", a);
        long afterOne = repo.count();
        ImportService.ImportResult many = run("6", b);
        long afterMany = repo.count();
        // 同じ構成の別フォルダ。数は同じ（取り込む 32 = 30 + 重複 2、飛ばす 1 = txt、失敗 1 = 壊れたファイル）
        assertEquals(32, one.imported());
        assertEquals(one.imported(), many.imported());
        assertEquals(one.skipped(), many.skipped());
        assertEquals(one.failed(), many.failed());
        assertEquals(1, many.failed());
        assertEquals(1, many.skipped());
        assertEquals(new java.util.TreeSet<>(one.studyInstanceUids().stream().map(u -> u.substring(u.lastIndexOf('.') + 1)).toList()),
                new java.util.TreeSet<>(many.studyInstanceUids().stream().map(u -> u.substring(u.lastIndexOf('.') + 1)).toList()));
        // 索引に載った SOP の数も同じ（重複は 1 つにまとまる = 30）
        assertEquals(30, afterOne);
        assertEquals(30, afterMany - afterOne);
        assertEquals(0, tempFiles(), "一時ファイルが残っていない");
    }

    @Test
    void parallelismSetting_autoByDefault_clamped() {
        assertEquals(4, ImportService.parseParallelism(null, 4));
        assertEquals(8, ImportService.parseParallelism("auto", 64), "自動は上限 8");
        assertEquals(1, ImportService.parseParallelism("", 1));
        assertEquals(4, ImportService.parseParallelism("0", 4), "0 や負は自動");
        assertEquals(4, ImportService.parseParallelism("x", 4), "数でなければ自動");
        assertEquals(3, ImportService.parseParallelism("3", 64));
        assertEquals(16, ImportService.parseParallelism("99", 4), "上限 16");
    }

    @Test
    void settingChangeTakesEffectAtNextImportWithoutRestart() {
        settings.putAll(Map.of("import.parallelism", "2"));
        assertEquals(2, importService.resolveParallelism());
        settings.putAll(Map.of("import.parallelism", "5"));
        assertEquals(5, importService.resolveParallelism());
        settings.putAll(Map.of("import.parallelism", "auto"));
        assertTrue(importService.resolveParallelism() >= 1);
    }
}
