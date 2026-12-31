/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/**
 * 試験で起動した外部プロセスを、下のプロセスごと止める。
 *
 * <p>Windows の dcm4che ツールは {@code .bat} で、{@code cmd.exe} の下で java が動く。
 * 親だけを止めると java が残る。
 */
public final class TestProcesses {

    private static final Set<Process> TRACKED = ConcurrentHashMap.newKeySet();

    static {
        // close を通らずに試験の JVM が終わる場合の備え（強制終了では呼ばれない）。
        Runtime.getRuntime().addShutdownHook(new Thread(() -> TRACKED.forEach(TestProcesses::destroyTree)));
    }

    private TestProcesses() {
    }

    public static Process track(Process process) {
        TRACKED.add(process);
        return process;
    }

    public static void destroyTree(Process process) {
        // 親が先に消えると子をたどれなくなるので、止める前に控える。
        List<ProcessHandle> tree = new ArrayList<>(process.descendants().toList());
        tree.add(process.toHandle());
        tree.forEach(ProcessHandle::destroyForcibly);
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        for (ProcessHandle h : tree) {
            try {
                h.onExit().get(Math.max(0, end - System.nanoTime()), TimeUnit.NANOSECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                // 時間内に終わらなければ諦める（試験の後始末なので失敗にしない）
            }
        }
        TRACKED.remove(process);
    }
}
