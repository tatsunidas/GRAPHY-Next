/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/** 試験用の起動先。2 番目以降の引数を、1 行に 1 つ（Base64）で 1 番目のファイルへ書く。 */
public final class EchoArgsMain {

    private EchoArgsMain() {
    }

    public static void main(String[] args) throws IOException {
        List<String> lines = new ArrayList<>();
        for (int i = 1; i < args.length; i++) {
            lines.add(Base64.getEncoder().encodeToString(args[i].getBytes(StandardCharsets.UTF_8)));
        }
        Files.write(Path.of(args[0]), lines);
    }
}
