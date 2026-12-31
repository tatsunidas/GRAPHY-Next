/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TestProcessesTest {

    @Test
    void destroyTreeAlsoStopsTheChildren() throws Exception {
        boolean windows = System.getProperty("os.name", "").toLowerCase().contains("win");
        List<String> cmd = windows
                ? List.of("cmd", "/c", "ping -n 60 127.0.0.1 > nul")
                : List.of("sh", "-c", "sleep 60 & wait");
        Process parent = TestProcesses.track(new ProcessBuilder(cmd).start());
        try {
            List<ProcessHandle> children = List.of();
            for (int i = 0; i < 100 && children.isEmpty(); i++) {
                Thread.sleep(100);
                children = parent.descendants().toList();
            }
            assertFalse(children.isEmpty(), "子プロセスが無いと、この試験は何も確かめない");

            TestProcesses.destroyTree(parent);

            assertTrue(parent.waitFor(1, TimeUnit.SECONDS));
            children.forEach(c -> assertFalse(c.isAlive(), "子プロセスが残った: " + c.pid()));
        } finally {
            TestProcesses.destroyTree(parent);
        }
    }
}
