/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import com.vis.graphynext.dicom.Dcm4cheToolsGate;
import com.vis.graphynext.dicom.DicomProperties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.jar.JarEntry;
import java.util.jar.JarOutputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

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
    void argumentsReachTheToolAsTheyAre() throws IOException {
        Path bat = launcher();
        Dcm4cheTools tools = new Dcm4cheTools(new DicomProperties());
        Path marker = home.resolve("marker.txt");
        String run = "echo INJECTED>" + marker;
        List<String> payloads = new ArrayList<>(List.of(
                "plain",
                "a&" + run,
                "PatientID=a&" + run,
                "AET@host|" + run,
                "PatientID=%OS%",
                "x^y<z>w",
                "PatientName=*DOE^JOHN*",
                "two words & more",
                "a,b;c=d e",
                "C:\\dir with space\\"));
        if (Charset.forName(System.getProperty("sun.jnu.encoding", "UTF-8")).newEncoder().canEncode("山田")) {
            payloads.add("PatientName=山田^太郎");
        }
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

    @Test
    void refusesAnArgumentWithADoubleQuote() throws IOException {
        Path bat = launcher();
        Path seen = home.resolve("seen.txt");
        Path marker = home.resolve("marker.txt");
        String payload = "PatientID=a\"&echo INJECTED>" + marker + "&rem ";
        Dcm4cheTools tools = new Dcm4cheTools(new DicomProperties());
        assertThrows(IOException.class, () -> tools.run(List.of(bat.toString(), seen.toString(), payload), 30_000));
        assertTrue(Files.notExists(seen) && Files.notExists(marker));
    }

    @Test
    void readsTheClassAndClassPathOfEachBundledLauncher() throws IOException {
        for (String tool : List.of("findscu", "movescu", "getscu")) {
            Path bat = sample(tool);
            List<String> command = Dcm4cheTools.directJavaIfBatch(List.of(bat.toString(), "-b", "A"));
            int cp = command.indexOf("-cp");
            assertEquals(List.of("org.example." + tool, "-b", "A"), command.subList(cp + 2, command.size()));
            assertEquals(List.of(
                            home.resolve("etc/" + tool),
                            home.resolve("etc/certs"),
                            home.resolve("lib/" + tool + ".jar"),
                            home.resolve("lib/common.jar")).stream().map(Path::toString).toList(),
                    List.of(command.get(cp + 1).split(java.io.File.pathSeparator)));
        }
    }

    @Test
    void refusesALauncherItCannotRead() throws IOException {
        Path bat = sample("findscu");
        String good = Files.readString(bat);
        for (String broken : List.of(
                good.replace("%MAIN_CLASS% %ARGS%", "-Dx=1 %MAIN_CLASS% %ARGS%"),
                good.replace("set MAIN_CLASS=", "set OTHER="),
                good.replace("%DCM4CHE_HOME%\\lib\\common.jar", "%ELSEWHERE%\\common.jar"),
                good.replace("common.jar", "missing.jar"))) {
            Files.writeString(bat, broken);
            assertThrows(IOException.class, () -> Dcm4cheTools.directJavaIfBatch(List.of(bat.toString())));
        }
    }

    /** 本物の起動ファイルを読んで起動できること（版を上げて作りが変わったら落ちる）。ツールがある環境だけ。 */
    @Test
    void readsTheRealLaunchers() throws IOException {
        Dcm4cheTools tools = new Dcm4cheTools(new DicomProperties());
        for (String name : List.of("findscu", "movescu", "getscu")) {
            Path bat = tools.tool(name).map(p -> p.resolveSibling(name + ".bat")).filter(Files::isRegularFile).orElse(null);
            Dcm4cheToolsGate.require(bat != null, name + ".bat");
            Dcm4cheTools.Result r = tools.run(List.of(bat.toString(), "--version"), 30_000);
            assertTrue(r.ok() && r.output().strip().startsWith(name + ": 5."), name + ": exit=" + r.exitCode() + " " + r.output());
        }
    }

    /** dcm4che の起動ファイルのうち、読み取る行だけを持つ見本。 */
    private Path sample(String tool) throws IOException {
        Path bat = home.resolve("bin").resolve(tool + ".bat");
        Files.createDirectories(bat.getParent());
        Files.createDirectories(home.resolve("lib"));
        Files.writeString(home.resolve("lib/" + tool + ".jar"), "");
        Files.writeString(home.resolve("lib/common.jar"), "");
        Files.writeString(bat, String.join("\r\n",
                "set MAIN_CLASS=org.example." + tool,
                "set MAIN_JAR=" + tool + ".jar",
                "set CP=%DCM4CHE_HOME%\\etc\\" + tool + "\\",
                "set CP=%CP%;%DCM4CHE_HOME%\\etc\\certs\\",
                "set CP=%CP%;%DCM4CHE_HOME%\\lib\\%MAIN_JAR%",
                "set CP=%CP%;%DCM4CHE_HOME%\\lib\\common.jar",
                "\"%JAVA%\" %JAVA_OPTS% -cp \"%CP%\" %MAIN_CLASS% %ARGS%"));
        return bat;
    }
}
