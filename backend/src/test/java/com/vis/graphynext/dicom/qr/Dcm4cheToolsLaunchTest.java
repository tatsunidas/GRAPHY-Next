/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import com.vis.graphynext.dicom.DicomProperties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * ツールの引数が、そのまま起動先の Java に届くこと（途中でコマンドとして解釈されないこと）。
 * 起動ファイルは dcm4che の {@code bin/findscu.bat} と同じ作りの見本を使う。
 */
class Dcm4cheToolsLaunchTest {

    @TempDir
    Path home;

    private Path launcher() throws IOException {
        Path bat = home.resolve("bin").resolve("echoargs.bat");
        Files.createDirectories(bat.getParent());
        try (InputStream in = getClass().getResourceAsStream("/dcm4che-launchers/echoargs.bat")) {
            Files.copy(in, bat);
        }
        Path jar = home.resolve("lib").resolve("echo-args.jar");
        Files.createDirectories(jar.getParent());
        String entry = EchoArgsMain.class.getName().replace('.', '/') + ".class";
        try (JarOutputStream out = new JarOutputStream(Files.newOutputStream(jar));
             InputStream in = EchoArgsMain.class.getResourceAsStream("EchoArgsMain.class")) {
            out.putNextEntry(new JarEntry(entry));
            in.transferTo(out);
        }
        return bat;
    }

    @Test
    @EnabledOnOs(OS.WINDOWS)
    void argumentsReachTheToolAsTheyAre() throws IOException {
        Path bat = launcher();
        Dcm4cheTools tools = new Dcm4cheTools(new DicomProperties());
        Path marker = home.resolve("marker.txt");
        String run = "echo INJECTED>" + marker;
        List<String> payloads = List.of(
                "plain",
                "a&" + run,
                "PatientID=a&" + run,
                "PatientID=a\"&" + run + "&rem ",
                "AET@host|" + run,
                "PatientID=%OS%",
                "x^y<z>w",
                "PatientName=*DOE^JOHN*",
                "two words & more");
        List<String> problems = new ArrayList<>();
        for (int i = 0; i < payloads.size(); i++) {
            String payload = payloads.get(i);
            Path seen = home.resolve("seen" + i + ".txt");
            Files.deleteIfExists(marker);
            String outcome;
            try {
                Dcm4cheTools.Result r = tools.run(List.of(bat.toString(), seen.toString(), payload, "-last"), 30_000);
                List<String> got = Files.exists(seen)
                        ? Files.readAllLines(seen).stream()
                                .map(l -> new String(Base64.getDecoder().decode(l), StandardCharsets.UTF_8)).toList()
                        : List.of();
                outcome = got.equals(List.of(payload, "-last")) ? "" : "exit=" + r.exitCode() + " received=" + got;
            } catch (IOException | IllegalArgumentException e) {
                outcome = "threw " + e.getClass().getSimpleName();
            }
            if (Files.exists(marker)) {
                outcome += " COMMAND-RAN";
            }
            if (!outcome.isEmpty()) {
                String line = "payload[" + i + "] " + payload.replace(marker.toString(), "<marker>") + " -> " + outcome;
                System.out.println("[launch] " + line);
                problems.add(line);
            }
        }
        assertEquals(List.of(), problems);
    }
}
