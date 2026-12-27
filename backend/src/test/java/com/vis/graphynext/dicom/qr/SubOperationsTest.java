/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;

/**
 * 取得・移動の最終の応答の件数と、失敗した UID。入力は、dcm4che 5.34.3 の movescu を、件数と失敗 UID を返す偽の
 * SCP に向けて実際に走らせて採った出力（{@code src/test/resources/findscu-output/move-counts-b000.txt}）。
 */
class SubOperationsTest {

    private static String fixture(String name) throws IOException {
        String txt = Files.readString(Path.of("src/test/resources/findscu-output/" + name + ".txt"));
        return txt.substring(txt.indexOf('\n') + 1);
    }

    @Test
    void 最終の応答の件数と失敗_UID_を読む() throws IOException {
        SubOperations s = SubOperations.parse(fixture("move-counts-b000"));
        assertEquals(0, s.remaining());
        assertEquals(3, s.completed());
        assertEquals(1, s.failed());
        assertEquals(2, s.warning());
        assertEquals(List.of("1.2.3.4.5", "1.2.3.4.6"), s.failedSopUids());
        assertTrue(s.hasFailures());
        assertTrue(s.hasWarnings());
    }

    @Test
    void 途中経過ではなく最後の応答を採る() throws IOException {
        // 採取した出力の最初の応答は remaining=5, completed=1（途中経過）。最後は remaining=0, completed=3。
        SubOperations s = SubOperations.parse(fixture("move-counts-b000"));
        assertEquals(3, s.completed());
        assertEquals(0, s.remaining());
    }

    @Test
    void 件数を返さない相手では_null_で_0_にしない() throws IOException {
        assertNull(SubOperations.parse(fixture("move-ok")), "件数の無い応答は不明（0 件成功と読まない）");
        assertNull(SubOperations.parse(fixture("get-ok")));
        assertNull(SubOperations.parse(""));
        assertNull(SubOperations.parse(null));
    }

    @Test
    void 警告だけで失敗が0なら_失敗とは言わない() {
        String out = "11:00 INFO  - GN->PEER(1) >> 1:C-MOVE-RSP[pcid=1, remaining=0, completed=4, failed=0, warning=2, status=b000H\n";
        SubOperations s = SubOperations.parse(out);
        assertFalse(s.hasFailures(), "b000H でも failed=0 なら失敗の件数は 0");
        assertTrue(s.hasWarnings());
        assertTrue(s.failedSopUids().isEmpty());
    }

    @Test
    void 失敗した_UID_は上限で切り_前の応答のものは含めない() {
        StringBuilder uids = new StringBuilder();
        for (int i = 0; i < SubOperations.MAX_UIDS + 50; i++) {
            uids.append(i == 0 ? "" : "\\").append("1.2.").append(i);
        }
        String out = "C-MOVE-RSP[pcid=1, remaining=1, completed=0, failed=1, warning=0, status=ff00H\n"
                + "(0008,0058) UI [9.9.9] FailedSOPInstanceUIDList\n"
                + "C-MOVE-RSP[pcid=1, remaining=0, completed=0, failed=" + (SubOperations.MAX_UIDS + 50) + ", warning=0, status=b000H\n"
                + "(0008,0058) UI [" + uids + "] FailedSOPInstanceUIDList\n";
        SubOperations s = SubOperations.parse(out);
        assertEquals(SubOperations.MAX_UIDS, s.failedSopUids().size());
        assertFalse(s.failedSopUids().contains("9.9.9"), "最終の応答より前の UID は含めない");
        assertEquals(SubOperations.MAX_UIDS + 50, s.failed(), "件数は切り捨てない");
    }
}
